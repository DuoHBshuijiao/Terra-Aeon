package main

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"path/filepath"
	"sort"
	"strings"
)

type cacheMemoryInfo struct {
	Total     uint64 `json:"memoryTotalBytes"`
	Available uint64 `json:"memoryAvailableBytes"`
}

type cacheStatus struct {
	cacheMemoryInfo
	Root    string `json:"root"`
	Limit   int64  `json:"limitBytes"`
	Max     int64  `json:"maxBytes"`
	Used    int64  `json:"usedBytes"`
	Entries int    `json:"entries"`
	Free    int64  `json:"freeBytes"`
	Reserve int64  `json:"reserveBytes"`
	Enabled bool   `json:"enabled"`
}

type cacheSettingsRequest struct {
	LimitBytes *int64 `json:"limitBytes"`
}

func (cfg cacheSettingsRequest) valid() bool {
	return cfg.LimitBytes != nil && *cfg.LimitBytes >= 0 && *cfg.LimitBytes <= cacheMaxLimit
}

func (c *diskCache) configure(cfg cacheSettingsRequest) error {
	dir := filepath.Join(c.root, "state")
	if err := cacheDir(dir, true); err != nil {
		return err
	}
	data, err := json.Marshal(cfg)
	if err != nil {
		return err
	}
	if err := writeFileAtomic(dir, cacheSettings, data); err != nil {
		return err
	}
	c.limit = *cfg.LimitBytes
	return c.trim(c.limit, "")
}

func (c *diskCache) status() cacheStatus {
	return cacheStatus{
		cacheMemoryInfo: cacheMemoryStats(), Root: c.dir,
		Limit: c.limit, Max: cacheMaxLimit, Used: c.used(), Entries: c.recent.Len(),
		Free: c.freeBytes(c.root), Reserve: cacheReserve, Enabled: c.limit >= cacheTileBytes,
	}
}

type cacheKeyList struct {
	Keys    []string `json:"keys"`
	Enabled bool     `json:"enabled"`
}

func (c *diskCache) keys(ns string) cacheKeyList {
	out := cacheKeyList{Keys: []string{}, Enabled: c.limit >= cacheTileBytes}
	for key, l := range c.layers {
		if !strings.HasPrefix(key, ns) {
			continue
		}
		for pos := range l.tiles {
			out.Keys = append(out.Keys, cacheTile{l, pos}.key())
		}
	}
	return out
}

// 外层 serveWorldData 已校验回环 Host、同源 Origin 和数据目录。
// 读写 HTTP 流时不持有索引锁，内存监测也无需等待磁盘索引或清理。
func (c *diskCache) serveHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	path := strings.TrimPrefix(r.URL.EscapedPath(), worldDataPrefix+"cache")
	if path == "/memory" && r.Method == http.MethodGet {
		writeJSON(w, http.StatusOK, cacheMemoryStats())
		return
	}
	if c == nil {
		http.Error(w, "磁盘缓存不可用", http.StatusServiceUnavailable)
		return
	}
	var cfg cacheSettingsRequest
	var clear struct {
		Namespace string `json:"namespace"`
	}
	var key, pos, evicted string
	var data []byte
	ns, raw, tile := strings.Cut(strings.TrimPrefix(path, "/"), "/")
	badMethod := func() { http.Error(w, "方法不允许", http.StatusMethodNotAllowed) }
	switch {
	case ns == "" && !tile:
		if r.Method == http.MethodPost {
			if decodeSmallJSON(w, r, &cfg) != nil || !cfg.valid() {
				http.Error(w, "缓存容量应为 0 至 64 GiB 之间的字节数", http.StatusBadRequest)
				return
			}
		} else if r.Method != http.MethodGet {
			badMethod()
			return
		}
	case ns == "clear" && !tile:
		if r.Method != http.MethodPost {
			badMethod()
			return
		}
		if decodeSmallJSON(w, r, &clear) != nil || clear.Namespace != "" && !blobNameRe.MatchString(clear.Namespace) {
			http.Error(w, "无效的缓存命名空间", http.StatusBadRequest)
			return
		}
	case !blobNameRe.MatchString(ns):
		http.NotFound(w, r)
		return
	case !tile:
		if r.Method != http.MethodGet {
			badMethod()
			return
		}
	default:
		decoded, err := url.PathUnescape(raw)
		var ok bool
		key, pos, ok = parseCacheKey(ns, decoded)
		if err != nil || !ok || strings.Contains(raw, "/") {
			http.Error(w, "无效的瓦片键", http.StatusBadRequest)
			return
		}
		if r.Method == http.MethodPut {
			data, err = io.ReadAll(http.MaxBytesReader(w, r.Body, cacheTileBytes))
			if err != nil || len(data) != cacheTileBytes {
				http.Error(w, "瓦片必须为 256×256 RGBA 像素", http.StatusBadRequest)
				return
			}
		} else if r.Method != http.MethodGet {
			badMethod()
			return
		}
	}

	var status cacheStatus
	var keys cacheKeyList
	c.mu.Lock()
	err := c.initialize()
	if err == nil {
		switch {
		case cfg.valid():
			err = c.configure(cfg)
		case ns == "clear":
			err = c.trim(0, clear.Namespace)
		case !tile && ns != "":
			keys = c.keys(ns)
		case tile && r.Method == http.MethodPut:
			evicted, err = c.write(key, pos, data)
		case tile:
			data = c.read(key, pos)
		}
		if ns == "" || ns == "clear" {
			status = c.status()
		}
	}
	c.mu.Unlock()
	switch {
	case errors.Is(err, errCacheDisabled):
		http.Error(w, err.Error(), http.StatusConflict)
	case err != nil:
		http.Error(w, "缓存操作失败，请检查目录权限及磁盘剩余空间", http.StatusInsufficientStorage)
	case ns == "" || ns == "clear":
		writeJSON(w, http.StatusOK, status)
	case !tile:
		sort.Strings(keys.Keys)
		writeJSON(w, http.StatusOK, keys)
	case r.Method == http.MethodPut:
		if evicted != "" {
			w.Header().Set("X-Evicted-Key", url.PathEscape(evicted))
		}
		w.WriteHeader(http.StatusCreated)
	case len(data) == 0:
		http.NotFound(w, r)
	default:
		w.Header().Set("Content-Type", "application/octet-stream")
		_, _ = w.Write(data)
	}
}
