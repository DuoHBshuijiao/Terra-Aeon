package main

// 可重建的平面栅格缓存。每个世界的每套绘制参数共用一个 key 文件，
// 目录名只取其摘要。重启时据此恢复键和 LRU 顺序，无需逐块打开或维护数据库。

import (
	"container/list"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

const (
	cacheDefaultLimit int64 = 8 << 30
	cacheMaxLimit     int64 = 64 << 30
	cacheReserve      int64 = 2 << 30
	cacheTileBytes          = 256 * 256 * 4
	cacheLayerMax           = 2048
	cacheLayerSep           = "|relief1|"
	cacheSettings           = "cache-settings.json"
)

var (
	cacheCoordinates = regexp.MustCompile("^[0-9]{1,3}-[0-9]{1,10}-[0-9]{1,10}$")
	errCacheDisabled = errors.New("磁盘缓存已关闭")
	errCacheUnsafe   = errors.New("缓存目录不可用")
)

type diskCache struct {
	mu        sync.Mutex
	root, dir string
	limit     int64
	freeBytes func(string) int64
	ready     bool
	layers    map[string]*cacheLayer
	recent    list.List // 从旧到新，值为 cacheTile
}

type cacheLayer struct {
	key, dir string
	tiles    map[string]*list.Element
}

type cacheTile struct {
	layer *cacheLayer
	pos   string
}

func (t cacheTile) key() string {
	return t.layer.key + cacheLayerSep + strings.ReplaceAll(t.pos, "-", "|")
}

func newDiskCache(root string) *diskCache {
	return &diskCache{root: root, dir: filepath.Join(root, "cache", "map-v1"), limit: cacheDefaultLimit, freeBytes: cacheFreeBytes}
}

func cacheLayerName(key string) string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(key)))
}

func validCacheLayer(key string) bool {
	return len(key) > 65 && len(key) <= cacheLayerMax && utf8.ValidString(key) && key[64] == ',' && blobNameRe.MatchString(key[:64])
}

func parseCacheKey(ns, key string) (string, string, bool) {
	i := strings.LastIndex(key, cacheLayerSep)
	if i < 0 || !validCacheLayer(key[:i]) || !strings.HasPrefix(key, ns) {
		return "", "", false
	}
	raw := key[i+len(cacheLayerSep):]
	pos := strings.ReplaceAll(raw, "|", "-")
	return key[:i], pos, !strings.Contains(raw, "-") && cacheCoordinates.MatchString(pos)
}

// 逐层检查，禁止联接点和符号链接把清理或写入导向存档等其他路径。
func cacheDir(path string, create bool) error {
	info, err := os.Lstat(path)
	if create && errors.Is(err, os.ErrNotExist) {
		if err = os.Mkdir(path, 0755); err != nil && !errors.Is(err, os.ErrExist) {
			return err
		}
		info, err = os.Lstat(path)
	}
	if err != nil {
		return err
	}
	if !info.IsDir() || cacheIsLink(info) {
		return errCacheUnsafe
	}
	return nil
}

func readRegularFile(path string, limit int64) ([]byte, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if cacheIsLink(info) || !info.Mode().IsRegular() || info.Size() > limit {
		return nil, errCacheUnsafe
	}
	return os.ReadFile(path)
}

func (c *diskCache) initialize() error {
	if !filepath.IsAbs(c.root) {
		return errCacheUnsafe
	}
	if err := cacheDir(c.root, false); err != nil {
		return err
	}
	for _, dir := range []string{filepath.Dir(c.dir), c.dir} {
		err := cacheDir(dir, !c.ready)
		if errors.Is(err, os.ErrNotExist) && c.ready {
			// 用户刚刚在资源管理器中清理过缓存。只允许在仍存在的数据根下重建。
			c.ready = false
			err = cacheDir(dir, true)
		}
		if err != nil {
			return err
		}
	}
	if c.ready {
		return nil
	}
	state := filepath.Join(c.root, "state")
	if err := cacheDir(state, true); err != nil {
		return err
	}
	data, err := readRegularFile(filepath.Join(state, cacheSettings), 4096)
	if err == nil {
		var cfg cacheSettingsRequest
		if json.Unmarshal(data, &cfg) != nil || !cfg.valid() {
			c.limit = 0 // 配置损坏时暂停回写，等用户重新设置
		} else {
			c.limit = *cfg.LimitBytes
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if err := c.restore(); err != nil {
		return err
	}
	c.ready = true
	return nil
}

func (c *diskCache) restore() error {
	dirs, err := os.ReadDir(c.dir)
	if err != nil {
		return err
	}
	c.layers = make(map[string]*cacheLayer)
	c.recent.Init()
	type savedTile struct {
		tile     cacheTile
		modified int64
	}
	var items []savedTile
	for _, entry := range dirs {
		if !entry.IsDir() || !blobNameRe.MatchString(entry.Name()) {
			continue
		}
		dir := filepath.Join(c.dir, entry.Name())
		if cacheDir(dir, false) != nil {
			continue
		}
		raw, err := readRegularFile(filepath.Join(dir, "key"), cacheLayerMax)
		key := string(raw)
		if err != nil || !validCacheLayer(key) || cacheLayerName(key) != entry.Name() {
			continue
		}
		files, err := os.ReadDir(dir)
		if err != nil {
			return err
		}
		layer := &cacheLayer{key, dir, make(map[string]*list.Element)}
		c.layers[key] = layer
		for _, f := range files {
			pos, ok := strings.CutSuffix(f.Name(), ".rgba")
			if !ok || !cacheCoordinates.MatchString(pos) {
				continue
			}
			info, err := f.Info()
			if err != nil || !info.Mode().IsRegular() || cacheIsLink(info) {
				continue
			}
			if info.Size() != cacheTileBytes {
				_ = os.Remove(filepath.Join(dir, f.Name()))
				continue
			}
			items = append(items, savedTile{cacheTile{layer, pos}, info.ModTime().UnixNano()})
		}
	}
	sort.Slice(items, func(i, j int) bool { return items[i].modified < items[j].modified })
	for _, item := range items {
		t := item.tile
		t.layer.tiles[t.pos] = c.recent.PushBack(t)
	}
	return c.trim(c.limit, "")
}

func (c *diskCache) used() int64 {
	return int64(c.recent.Len()) * cacheTileBytes
}

func removeCacheFile(path string) error {
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil || !info.Mode().IsRegular() || cacheIsLink(info) {
		return errCacheUnsafe
	}
	return os.Remove(path)
}

func (c *diskCache) remove(e *list.Element) error {
	t := e.Value.(cacheTile)
	l := t.layer
	if err := cacheDir(l.dir, false); err == nil {
		path := filepath.Join(l.dir, t.pos+".rgba")
		if err := removeCacheFile(path); err != nil {
			return err
		}
		if len(l.tiles) == 1 {
			_ = removeCacheFile(filepath.Join(l.dir, "key"))
			_ = os.Remove(l.dir) // 只删空目录，绝不递归删除
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if len(l.tiles) == 1 {
		delete(c.layers, l.key)
	}
	delete(l.tiles, t.pos)
	c.recent.Remove(e)
	return nil
}

func (c *diskCache) trim(limit int64, namespace string) error {
	for e := c.recent.Front(); e != nil && c.used() > limit; {
		next := e.Next()
		if namespace == "" || strings.HasPrefix(e.Value.(cacheTile).layer.key, namespace) {
			if err := c.remove(e); err != nil {
				return err
			}
		}
		e = next
	}
	return nil
}

func (c *diskCache) read(key, pos string) []byte {
	l := c.layers[key]
	if c.limit < cacheTileBytes || l == nil || l.tiles[pos] == nil {
		return nil
	}
	if err := cacheDir(l.dir, false); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			c.ready = false
		}
		return nil
	}
	path := filepath.Join(l.dir, pos+".rgba")
	data, err := readRegularFile(path, cacheTileBytes)
	if err != nil || len(data) != cacheTileBytes {
		_ = c.remove(l.tiles[pos])
		return nil
	}
	c.recent.MoveToBack(l.tiles[pos])
	now := time.Now()
	_ = os.Chtimes(path, now, now)
	return data
}

func (c *diskCache) write(key, pos string, pixels []byte) (string, error) {
	if c.limit < cacheTileBytes {
		return "", errCacheDisabled
	}
	free := c.freeBytes(c.root)
	if free >= 0 && free < cacheReserve+cacheTileBytes {
		return "", errors.New("磁盘剩余空间不足，暂停写入缓存")
	}
	l := c.layers[key]
	var evicted string
	if (l == nil || l.tiles[pos] == nil) && c.used()+cacheTileBytes > c.limit {
		// 固定尺寸瓦片每次至多腾出一个位置，通知当前视图同步移除索引。
		oldest := c.recent.Front().Value.(cacheTile)
		if oldest.layer.key[:64] == key[:64] {
			evicted = oldest.key()
		}
		if err := c.trim(c.limit-cacheTileBytes, ""); err != nil {
			return "", err
		}
		l = c.layers[key] // 上次淘汰可能已删除整层
	}
	if l == nil {
		dir := filepath.Join(c.dir, cacheLayerName(key))
		if err := cacheDir(dir, true); err != nil {
			return "", err
		}
		// 对未被识别为本程序图层的同名目录，不能覆盖其中已有的任意 key 文件。
		if _, err := os.Lstat(filepath.Join(dir, "key")); !errors.Is(err, os.ErrNotExist) {
			return "", errCacheUnsafe
		}
		if err := writeFileAtomic(dir, "key", []byte(key)); err != nil {
			return "", err
		}
		l = &cacheLayer{key, dir, make(map[string]*list.Element)}
		c.layers[key] = l
	} else if err := cacheDir(l.dir, false); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			c.ready = false
		}
		return "", err
	}
	if info, err := os.Lstat(filepath.Join(l.dir, pos+".rgba")); err == nil && (l.tiles[pos] == nil || !info.Mode().IsRegular() || cacheIsLink(info)) {
		return "", errCacheUnsafe
	}
	if err := writeFileAtomic(l.dir, pos+".rgba", pixels); err != nil {
		return "", err
	}
	if e := l.tiles[pos]; e != nil {
		c.recent.MoveToBack(e)
	} else {
		l.tiles[pos] = c.recent.PushBack(cacheTile{l, pos})
	}
	return evicted, nil
}
