package main

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func preferenceRequest(h *handler, method, route, body, id string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, "http://127.0.0.1"+worldDataPrefix+route, strings.NewReader(body))
	req.Header.Set(storageHeader, id)
	req.Header.Set("Sec-Fetch-Site", "same-origin")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	return w
}

func TestDesktopPreferencesScript(t *testing.T) {
	base, cfg := isolatedDesktop(t)
	cfg, err := prepareDesktopStorage(cfg, "", false, selectFolder(filepath.Join(base, "A"), ""))
	if err != nil {
		t.Fatal(err)
	}
	h := &handler{dataRoot: cfg.dataRoot, dataDir: cfg.dataDir}
	id := storageID(cfg.dataRoot, cfg.dataDir)
	head := string(desktopEntry([]byte("<head><script src=\"app.js\"></script></head>")))
	if !strings.Contains(head, `<script src="/__planet_data__/preferences.js"></script><script src="/app/desktop-preferences.js?build=1711r97"></script><script src="app.js">`) {
		t.Fatalf("偏好必须在其他脚本之前初始化：%s", head)
	}
	read := func() preferenceSeed {
		t.Helper()
		w := preferenceRequest(h, "GET", "preferences.js", "", "")
		if w.Code != 200 || w.Header().Get("Cross-Origin-Resource-Policy") != "same-origin" ||
			w.Header().Get("Cache-Control") != "no-store" || w.Header().Get("X-Content-Type-Options") != "nosniff" {
			t.Fatalf("偏好脚本应限同源且不被缓存：%d %v", w.Code, w.Header())
		}
		script := w.Body.String()
		if !strings.HasPrefix(script, "window.PlanetPreferenceSeed=") || strings.Contains(script, "</script>") {
			t.Fatalf("脚本未安全编码：%.120s", script)
		}
		body := strings.TrimSuffix(strings.TrimPrefix(script, "window.PlanetPreferenceSeed="), ";\n")
		var seed preferenceSeed
		if err := json.Unmarshal([]byte(body), &seed); err != nil || seed.Values == nil || seed.StorageID != id {
			t.Fatalf("种子解析失败：%v %.120s", err, body)
		}
		return seed
	}
	if seed := read(); seed.Unavailable || seed.SkipBrowser || len(seed.Values) != 0 {
		t.Fatalf("尚无偏好时应允许导入旧值：%+v", seed)
	}
	value := "深色</script><script>🌕\n\u2028\u2029\\\""
	if w := preferenceRequest(h, "PUT", "kv/preferences/theme", value, id); w.Code != 201 {
		t.Fatal(w.Body.String())
	}
	if seed := read(); seed.Unavailable || seed.Values["theme"] != value {
		t.Fatalf("应逐字还原：%+v", seed)
	}
	if w := preferenceRequest(h, "PUT", "kv/preferences/oversized", strings.Repeat("x", maxPreferenceBytes+1), id); w.Code != 413 {
		t.Fatal("应拒绝超限偏好")
	}
	if w := preferenceRequest(h, "PUT", "kv/preferences/__proto__", "x", id); w.Code != 400 {
		t.Fatal("不得使用 JS 对象原型键")
	}
	if err := writeFileAtomic(filepath.Join(cfg.dataDir, "preferences"), kvFileName("corrupt"), []byte("invalid")); err != nil {
		t.Fatal(err)
	}
	if seed := read(); !seed.Unavailable || seed.Values["theme"] != value || len(seed.Values) != 1 {
		t.Fatalf("损坏项不应阻断其余偏好：%+v", seed)
	}
	if err := os.Rename(cfg.dataRoot, filepath.Join(base, "移走")); err != nil {
		t.Fatal(err)
	}
	if seed := read(); !seed.Unavailable || len(seed.Values) != 0 {
		t.Fatalf("离线时仍应返回故障种子：%+v", seed)
	}
	for key, val := range map[string]string{"Sec-Fetch-Site": "cross-site", "Origin": "http://127.0.0.1:22222"} {
		req := httptest.NewRequest("GET", "http://127.0.0.1"+worldDataPrefix+"preferences.js", nil)
		req.Header.Set(key, val)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != 403 {
			t.Fatalf("应拒绝跨站偏好脚本：%s=%s", key, val)
		}
	}
}

type delayedStorageBody struct {
	*strings.Reader
	duringRead func()
}

func (body *delayedStorageBody) Read(p []byte) (int, error) {
	if body.duringRead != nil {
		body.duringRead()
		body.duringRead = nil
	}
	return body.Reader.Read(p)
}

func TestStorageHeaderCheckedAfterBody(t *testing.T) {
	base, cfg := isolatedDesktop(t)
	cfg, err := prepareDesktopStorage(cfg, "", false, selectFolder(filepath.Join(base, "start"), ""))
	if err != nil {
		t.Fatal(err)
	}
	h := &handler{dataRoot: cfg.dataRoot, dataDir: cfg.dataDir, configPath: cfg.configPath}
	stale := storageID(cfg.dataRoot, cfg.dataDir)
	payload := "queued"
	blob := fmt.Sprintf("blob/%x", sha256.Sum256([]byte(payload)))
	for i, route := range []string{"kv/world-store/worlds", "kv/preferences/theme", blob} {
		oldID := h.storageIDLocked()
		body := &delayedStorageBody{Reader: strings.NewReader(payload), duringRead: func() {
			root := filepath.Join(base, fmt.Sprintf("new-%d", i))
			data, _ := json.Marshal(storageSetRequest{Mode: "switch", Path: root})
			if w := preferenceRequest(h, "POST", "location/set", string(data), oldID); w.Code != 200 {
				t.Fatalf("切换失败：%d %s", w.Code, w.Body.String())
			}
		}}
		req := httptest.NewRequest("PUT", "http://127.0.0.1"+worldDataPrefix+route, body)
		req.Header.Set(storageHeader, oldID)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != 409 || h.storageIDLocked() == oldID {
			t.Fatalf("切换后的未完成写入应被拒绝：%s %d", route, w.Code)
		}
	}
	for _, tc := range []struct{ method, route string }{
		{"GET", "ping"}, {"GET", "location"}, {"POST", "location/set"},
		{"GET", "preferences.js"}, {"DELETE", "kv/preferences/theme"}, {"PUT", "cache/any/key"},
		{"GET", "kv/world-store"}, {"GET", "blob"}, {"DELETE", blob},
	} {
		if w := preferenceRequest(h, tc.method, tc.route, "{}", stale); w.Code != 409 {
			t.Errorf("应拒绝陈旧请求 %s %s，实际 %d", tc.method, tc.route, w.Code)
		}
	}
	if _, stats := listManagedFiles(h.dataDir); stats.Files != 0 {
		t.Fatal("旧请求污染了新库")
	}
	if seed := preferenceRequest(h, "GET", "preferences.js", "", h.storageIDLocked()); !strings.Contains(seed.Body.String(), `"skipBrowser":true`) {
		t.Fatal("新库不应回灌旧浏览器偏好")
	}
}
