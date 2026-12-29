package main

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func hitCache(t *testing.T, c *diskCache, method, suffix, body string, want int) string {
	t.Helper()
	req := httptest.NewRequest(method, "http://127.0.0.1"+worldDataPrefix+"cache"+suffix, strings.NewReader(body))
	w := httptest.NewRecorder()
	c.serveHTTP(w, req)
	if w.Code != want || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("%s %s: status %d, cache policy %q, body %.100q", method, suffix, w.Code, w.Header().Get("Cache-Control"), w.Body.String())
	}
	return w.Body.String()
}

func TestDiskCacheQuotaAndRecovery(t *testing.T) {
	root := t.TempDir()
	c := newDiskCache(root)
	var status cacheStatus
	getStats := func() cacheStatus {
		raw := hitCache(t, c, "GET", "", "", 200)
		if err := json.Unmarshal([]byte(raw), &status); err != nil {
			t.Fatal(err)
		}
		return status
	}
	stats := getStats()
	if stats.Limit != 8<<30 || !stats.Enabled || stats.Used != 0 || stats.Root != filepath.Join(root, "cache", "map-v1") {
		t.Fatalf("unexpected defaults %+v", stats)
	}
	if runtime.GOOS == "windows" && (stats.Total == 0 || stats.Available > stats.Total || stats.Free <= 0) {
		t.Fatalf("invalid system counters %+v", stats)
	}
	// Use a deterministic free-space reading so a nearly full test volume does not alter eviction.
	c.freeBytes = func(string) int64 { return 4 << 30 }
	hitCache(t, c, "POST", "", fmt.Sprintf(`{"limitBytes":%d}`, 2*cacheTileBytes+1), 200)
	nsA, nsB := strings.Repeat("a", 64), strings.Repeat("b", 64)
	styleA, styleB := nsA+`,"高程",false]|relief1|`, nsB+`,"地表",true]|relief1|`
	first := "/" + nsA + "/" + url.PathEscape(styleA+"3|0|1")
	second := "/" + nsB + "/" + url.PathEscape(styleB+"3|1|1")
	third := "/" + nsA + "/" + url.PathEscape(styleA+"3|2|1")
	pixels := strings.Repeat("x", cacheTileBytes)
	hitCache(t, c, "PUT", first, pixels, 201)
	hitCache(t, c, "PUT", second, pixels, 201)
	hitCache(t, c, "PUT", second, pixels, 201)
	if stats = getStats(); stats.Used != 2*cacheTileBytes || stats.Entries != 2 {
		t.Fatalf("duplicate was double counted %+v", stats)
	}
	if hitCache(t, c, "GET", first, "", 200) != pixels {
		t.Fatal("pixel bytes changed")
	}
	hitCache(t, c, "PUT", third, pixels, 201)
	hitCache(t, c, "GET", second, "", 404)
	hitCache(t, c, "GET", first, "", 200)
	// Make the file times distinct even on coarse timestamp volumes.
	oldest := time.Now().Add(-time.Hour)
	dir := filepath.Join(c.dir, cacheLayerName(strings.TrimSuffix(styleA, cacheLayerSep)))
	if err := os.Chtimes(filepath.Join(dir, "3-2-1.rgba"), oldest, oldest); err != nil {
		t.Fatal(err)
	}
	c = newDiskCache(root)
	c.freeBytes = func(string) int64 { return 4 << 30 }
	if stats = getStats(); stats.Limit != 2*cacheTileBytes+1 || stats.Entries != 2 {
		t.Fatalf("restart lost index or limit %+v", stats)
	}
	var list cacheKeyList
	raw := hitCache(t, c, "GET", "/"+nsA, "", 200)
	if err := json.Unmarshal([]byte(raw), &list); err != nil || len(list.Keys) != 2 || list.Keys[0] != styleA+"3|0|1" {
		t.Fatalf("key recovery: %v %+v", err, list)
	}
	hitCache(t, c, "PUT", second, pixels, 201)
	hitCache(t, c, "GET", third, "", 404)
	hitCache(t, c, "GET", first, "", 200)
	hitCache(t, c, "POST", "/clear", fmt.Sprintf(`{"namespace":%q}`, nsB), 200)
	hitCache(t, c, "GET", second, "", 404)
	hitCache(t, c, "GET", first, "", 200)
	hitCache(t, c, "POST", "", `{"limitBytes":0}`, 200)
	if stats = getStats(); stats.Used != 0 || stats.Enabled {
		t.Fatalf("disabled cache %+v", stats)
	}
	hitCache(t, c, "PUT", first, pixels, 409)
	hitCache(t, c, "POST", "", `{"limitBytes":68719476736}`, 200)
	c.freeBytes = func(string) int64 { return cacheReserve }
	hitCache(t, c, "PUT", first, pixels, 507)
	if stats = getStats(); stats.Entries != 0 {
		t.Fatalf("wrote under pressure %+v", stats)
	}
}

func TestDiskCacheRejectsMalformedAndPreservesUserFiles(t *testing.T) {
	root := t.TempDir()
	c := newDiskCache(root)
	c.freeBytes = func(string) int64 { return 4 << 30 }
	hitCache(t, c, "GET", "/memory", "", 200)
	if c.ready {
		t.Fatal("memory poll scanned cache")
	}
	for _, body := range []string{"{}", `{"limitBytes":null}`, `{"limitBytes":-1}`, `{"limitBytes":2.5}`, `{"limitBytes":68719476737}`} {
		hitCache(t, c, "POST", "", body, 400)
	}
	ns := strings.Repeat("1", 64)
	key := ns + `,"terrain"]|relief1|4|1|0`
	path := "/" + ns + "/" + url.PathEscape(key)
	hitCache(t, c, "GET", "/../world-data", "", 404)
	hitCache(t, c, "GET", "/"+ns+"/..%2fworld-data", "", 400)
	hitCache(t, c, "GET", "/"+strings.Repeat("a", 64)+"/"+url.PathEscape(key), "", 400)
	hitCache(t, c, "GET", path+"%2f..", "", 400)
	hitCache(t, c, "POST", "/clear", `{"namespace":".."}`, 400)
	hitCache(t, c, "PUT", path, "small", 400)
	hitCache(t, c, "PUT", path, strings.Repeat("x", cacheTileBytes+1), 400)
	hitCache(t, c, "PUT", path, strings.Repeat("x", cacheTileBytes), 201)
	dir := filepath.Join(c.dir, cacheLayerName(ns+`,"terrain"]`))
	files := []string{filepath.Join(root, "world-data", "contents", ns), filepath.Join(c.dir, "photo"), filepath.Join(dir, "unrelated.txt")}
	for _, name := range files {
		if err := os.MkdirAll(filepath.Dir(name), 0755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(name, []byte("keep"), 0644); err != nil {
			t.Fatal(err)
		}
	}
	hitCache(t, c, "POST", "/clear", "{}", 200)
	for _, name := range files {
		if data, err := os.ReadFile(name); err != nil || string(data) != "keep" {
			t.Fatalf("clear damaged %s", name)
		}
	}
	hitCache(t, c, "GET", path, "", 404)
}

func TestDiskCacheRejectsLinkedDirectory(t *testing.T) {
	root := t.TempDir()
	other := t.TempDir()
	if err := os.Symlink(other, filepath.Join(root, "cache")); err != nil {
		t.Skipf("cannot create directory link: %v", err)
	}
	hitCache(t, newDiskCache(root), "POST", "/clear", "{}", 507)
	if entries, err := os.ReadDir(other); err != nil || len(entries) > 0 {
		t.Fatalf("unsafe directory used: %v %v", entries, err)
	}
	// A link introduced after the index was loaded must not be followed or removed.
	root = t.TempDir()
	c := newDiskCache(root)
	c.freeBytes = func(string) int64 { return 4 << 30 }
	ns := strings.Repeat("c", 64)
	layer := ns + `,"terrain"]`
	path := "/" + ns + "/" + url.PathEscape(layer+cacheLayerSep+"1|2|3")
	pixels := strings.Repeat("x", cacheTileBytes)
	hitCache(t, c, "PUT", path, pixels, 201)
	target := filepath.Join(other, "save.dat")
	file := filepath.Join(c.dir, cacheLayerName(layer), "1-2-3.rgba")
	if err := os.Rename(file, target); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, file); err != nil {
		t.Fatalf("create file link: %v", err)
	}
	hitCache(t, c, "GET", path, "", 404)
	hitCache(t, c, "PUT", path, pixels, 507)
	hitCache(t, c, "POST", "/clear", "{}", 507)
	if data, err := os.ReadFile(file); err != nil || string(data) != pixels {
		t.Fatal("foreign file or its link was modified")
	}
}

func TestDiskCacheRouteAndEvictionNotification(t *testing.T) {
	root := t.TempDir()
	c := newDiskCache(root)
	c.freeBytes = func(string) int64 { return 4 << 30 }
	h := &handler{dataRoot: root, dataDir: root, cache: c}
	request := func(method, path, body, origin string, code int) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(method, "http://127.0.0.1:18971"+worldDataPrefix+"cache"+path, strings.NewReader(body))
		req.Header.Set("Origin", origin)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != code {
			t.Fatalf("cache route status %d, expected %d", w.Code, code)
		}
		return w
	}
	request("POST", "/clear", "{}", "http://127.0.0.1:18972", 403)
	request("GET", "/memory", "", "https://example.org", 403)
	if c.ready {
		t.Fatal("unexpected initialization from an outside origin")
	}
	const origin = "http://127.0.0.1:18971"
	request("GET", "/memory", "", origin, 200)
	ns := strings.Repeat("f", 64)
	layer := ns + `,"terrain",0,0,null,true,true,true,false,false,true,true,true,false,"自然地表",false,false,null,0,false]|relief1|7|`
	tile := func(x int) string { return "/" + ns + "/" + url.PathEscape(fmt.Sprintf("%s%d|108", layer, x)) }
	pixels := strings.Repeat("a", cacheTileBytes)
	request("PUT", tile(25), pixels, origin, 201)
	request("PUT", tile(26), pixels, origin, 201)
	request("POST", "", fmt.Sprintf(`{"limitBytes":%d}`, 2*cacheTileBytes-1), origin, 200)
	request("GET", tile(25), "", origin, 404)
	request("GET", tile(26), "", origin, 200)
	w := request("PUT", tile(27), pixels, origin, 201)
	if key, err := url.PathUnescape(w.Header().Get("X-Evicted-Key")); err != nil || key != layer+"26|108" {
		t.Fatalf("bad eviction notice %q %v", key, err)
	}
	if c.used() != cacheTileBytes {
		t.Fatalf("used %d", c.used())
	}
	// Short reads must be misses rather than malformed ImageData.
	path := filepath.Join(c.dir, cacheLayerName(strings.Split(layer, cacheLayerSep)[0]), "7-27-108.rgba")
	if err := os.Truncate(path, 1); err != nil {
		t.Fatal(err)
	}
	request("GET", tile(27), "", origin, 404)
	if c.used() != 0 {
		t.Fatal("truncated tile was retained")
	}
}
