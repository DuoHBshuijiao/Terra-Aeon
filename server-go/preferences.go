package main

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"
)

const (
	maxPreferenceBytes = 1 << 20
	maxPreferenceTotal = 8 << 20
	maxPreferenceCount = 4096
)

type preferenceSeed struct {
	Values      map[string]string `json:"values"`
	SkipBrowser bool              `json:"skipBrowser"`
	StorageID   string            `json:"storageID"`
	Unavailable bool              `json:"unavailable"`
}

func validPreferenceKey(key string) bool {
	// JSON 直接作为 JS 对象字面量加载，__proto__ 在此语法中有特殊含义。
	return key != "" && key != "__proto__" && len(key) <= 4096 && utf8.ValidString(key)
}

// 小型同步偏好必须在主题、地图和语言库脚本之前可读。损坏项不阻断其余页面加载，
// unavailable 告知前端本次不是完整快照，不能用旧浏览器值补写。
func (h *handler) preferenceSeedLocked() preferenceSeed {
	seed := preferenceSeed{
		Values:      map[string]string{},
		SkipBrowser: skipBrowserImport(h.dataRoot),
		StorageID:   h.storageIDLocked(),
	}
	if h.dataRoot == "" || cacheDir(h.dataDir, false) != nil {
		seed.Unavailable = true
		return seed
	}
	dir := filepath.Join(h.dataDir, "preferences")
	if err := cacheDir(dir, false); err != nil {
		seed.Unavailable = !errors.Is(err, os.ErrNotExist)
		return seed
	}
	f, err := os.Open(dir)
	if err != nil {
		seed.Unavailable = true
		return seed
	}
	defer f.Close()
	entries, err := f.ReadDir(maxPreferenceCount + 1)
	if err != nil && !errors.Is(err, io.EOF) {
		seed.Unavailable = true
		return seed
	}
	if len(entries) > maxPreferenceCount {
		seed.Unavailable = true
		entries = entries[:maxPreferenceCount]
	}

	// 信封中的值为 base64，键最多 4 KiB，控制字符 JSON 转义后最多占六倍。
	maxFileBytes := int64(base64.StdEncoding.EncodedLen(maxPreferenceBytes) + 6*4096 + 128)
	// 对无法解码的信封也限制累计读取量，避免坏文件反复占用启动时间。
	remainingRead := maxPreferenceTotal * 2
	budget := maxPreferenceTotal
	for _, entry := range entries {
		name := entry.Name()
		if !strings.HasSuffix(name, ".json") || !blobNameRe.MatchString(strings.TrimSuffix(name, ".json")) {
			continue
		}
		raw, err := readRegularFile(filepath.Join(dir, name), maxFileBytes)
		remainingRead -= len(raw)
		if remainingRead < 0 {
			seed.Unavailable = true
			break
		}
		var env kvEnvelope
		if err != nil || json.Unmarshal(raw, &env) != nil || !validPreferenceKey(env.Key) || kvFileName(env.Key) != name {
			seed.Unavailable = true
			continue
		}
		value, err := base64.StdEncoding.DecodeString(env.Value)
		if err != nil || len(value) > maxPreferenceBytes || !utf8.Valid(value) {
			seed.Unavailable = true
			continue
		}
		budget -= len(env.Key) + len(value)
		if budget < 0 {
			seed.Unavailable = true
			break
		}
		seed.Values[env.Key] = string(value)
	}
	return seed
}

func (h *handler) servePreferences(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if r.Method != http.MethodGet {
		http.Error(w, "方法不允许", http.StatusMethodNotAllowed)
		return
	}
	// 经典脚本的请求可能没有 Origin。浏览器另提供 Sec-Fetch-Site 和 CORP。
	if site := r.Header.Get("Sec-Fetch-Site"); site != "" && site != "same-origin" {
		http.Error(w, "拒绝跨源读取偏好设置", http.StatusForbidden)
		return
	}
	h.dataMu.RLock()
	if !h.checkStorageLocked(w, r) {
		h.dataMu.RUnlock()
		return
	}
	seed := h.preferenceSeedLocked()
	h.dataMu.RUnlock()
	// encoding/json 默认转义 <、>、&、U+2028 和 U+2029。禁止直接拼接用户文本。
	raw, _ := json.Marshal(seed)
	w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
	_, _ = io.WriteString(w, "window.PlanetPreferenceSeed=")
	_, _ = w.Write(raw)
	_, _ = io.WriteString(w, ";\n")
}
