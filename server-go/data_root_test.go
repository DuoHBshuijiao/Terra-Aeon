package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// 所有测试只操作临时目录，既不弹出系统窗口也不读取真实用户配置。
func isolatedDesktop(t *testing.T) (string, worldDataResolution) {
	t.Helper()
	base := t.TempDir()
	t.Setenv("LOCALAPPDATA", filepath.Join(base, "Local"))
	t.Setenv("XDG_DATA_HOME", filepath.Join(base, "Local"))
	t.Setenv("HOME", filepath.Join(base, "Home"))
	t.Setenv("PLANET_WORLD_DATA", "")
	cfg, err := resolveWorldDataConfig("")
	if err != nil || !isSubDir(base, cfg.configPath) {
		t.Fatalf("配置应隔离在测试目录内：%+v, %v", cfg, err)
	}
	return base, cfg
}

func selectFolder(root, response string) startupDialogs {
	return startupDialogs{
		pick: func(context.Context, string) (string, bool, bool, error) {
			return root, root == "", true, nil
		},
		ask: func(string, string) (string, error) { return response, nil },
	}
}

func TestDesktopRequiresExplicitPathAndRemembersOnlyIt(t *testing.T) {
	base, cfg := isolatedDesktop(t)
	if _, err := prepareDesktopStorage(cfg, "", true, startupDialogs{}); err == nil {
		t.Fatal("未配置时无头启动不能回退系统盘")
	}
	if _, err := prepareDesktopStorage(cfg, "", false, selectFolder("", "")); !errors.Is(err, errStartupCancelled) {
		t.Fatalf("未处理取消：%v", err)
	}
	appDir := filepath.Dir(filepath.Dir(cfg.configPath))
	if _, err := os.Stat(appDir); !os.IsNotExist(err) {
		t.Fatalf("取消前不应创建任何本机目录：%v", err)
	}
	root := filepath.Join(base, "数据 & 地图")
	first, err := prepareDesktopStorage(cfg, "", false, selectFolder(root, ""))
	if err != nil || first.dataRoot != root || first.dataDir != filepath.Join(root, "world-data") {
		t.Fatalf("首次选择失败：%+v %v", first, err)
	}
	files, err := os.ReadDir(appDir)
	if err != nil || len(files) != 1 || files[0].Name() != "state" {
		t.Fatalf("系统盘不应出现运行资源或旧默认存档：%v %v", files, err)
	}
	files, err = os.ReadDir(filepath.Dir(cfg.configPath))
	if err != nil || len(files) != 1 || files[0].Name() != storageConfigFileName {
		t.Fatalf("系统盘只应有路径配置：%v %v", files, err)
	}
	raw, err := os.ReadFile(cfg.configPath)
	var fields map[string]string
	if err != nil || json.Unmarshal(raw, &fields) != nil || len(fields) != 1 || fields["dataRoot"] != root {
		t.Fatalf("错误的配置内容：%s", raw)
	}
	next, err := resolveWorldDataConfig("")
	if err != nil || next.dataDir != first.dataDir {
		t.Fatalf("重启后不应变更存档位置：%+v %v", next, err)
	}
	if _, err := prepareDesktopStorage(next, "", false, startupDialogs{}); err != nil {
		t.Fatal(err)
	}
	moved := filepath.Join(base, "已移动")
	if err := os.Rename(root, moved); err != nil {
		t.Fatal(err)
	}
	if _, err := prepareDesktopStorage(next, "", true, startupDialogs{}); err == nil {
		t.Fatal("数据盘断开时不能悄悄创建空存档")
	}
	if _, err := os.Stat(root); !os.IsNotExist(err) {
		t.Fatal("失联目录不应自动重建")
	}
	relocated, err := prepareDesktopStorage(next, "", false, selectFolder(moved, "OK"))
	if err != nil || relocated.dataRoot != moved {
		t.Fatalf("重新定位失败：%+v %v", relocated, err)
	}
}

func TestDesktopLegacyMigration(t *testing.T) {
	for _, source := range []string{"default", "custom"} {
		t.Run(source, func(t *testing.T) {
			base, cfg := isolatedDesktop(t)
			if source == "custom" {
				dir := filepath.Join(base, "旧版")
				if err := writeStorageConfig(cfg.configPath, dir, cfg.defaultDir); err != nil {
					t.Fatal(err)
				}
				var err error
				cfg, err = resolveWorldDataConfig("")
				if err != nil || cfg.dataDir != dir || cfg.dataRoot != "" {
					t.Fatalf("旧版配置解析失败：%+v, %v", cfg, err)
				}
			}
			srv := httptest.NewServer(&handler{dataDir: cfg.dataDir})
			payload := []byte("完整的地图数据")
			digest := putTestBlob(t, srv.URL, payload)
			putTestKV(t, srv.URL, "world-store", "worlds", `[{"key":"旧世界"}]`)
			putTestKV(t, srv.URL, "snapshots", "old", `{"parts":3}`)
			srv.Close()
			if err := os.WriteFile(filepath.Join(cfg.dataDir, "备注.txt"), []byte("保留"), 0o600); err != nil {
				t.Fatal(err)
			}
			root := filepath.Join(base, "Planet")
			if _, err := prepareDesktopStorage(cfg, "", false, selectFolder(root, "Cancel")); !errors.Is(err, errStartupCancelled) {
				t.Fatalf("应允许取消迁移：%v", err)
			}
			next, err := prepareDesktopStorage(cfg, "", false, selectFolder(root, "Yes"))
			if err != nil {
				t.Fatal(err)
			}
			for _, dir := range []string{cfg.dataDir, next.dataDir} {
				raw, err := os.ReadFile(filepath.Join(dir, "contents", digest))
				if err != nil || !bytes.Equal(payload, raw) {
					t.Fatalf("内容块应保持一致：%v", err)
				}
				_, stats, err := scanManagedFiles(dir)
				if err != nil || stats.Worlds != 1 || stats.Records != 2 || stats.Blobs != 1 {
					t.Fatalf("迁移漏项：%+v %v", stats, err)
				}
			}
			if _, err := os.Stat(filepath.Join(next.dataDir, "备注.txt")); !os.IsNotExist(err) {
				t.Fatal("用户私有文件不应被复制")
			}
		})
	}
}

func TestDesktopMigrationFailurePreservesLegacy(t *testing.T) {
	base, cfg := isolatedDesktop(t)
	if err := writeStorageConfig(cfg.configPath, filepath.Join(base, "旧存档"), cfg.defaultDir); err != nil {
		t.Fatal(err)
	}
	cfg, err := resolveWorldDataConfig("")
	if err != nil {
		t.Fatal(err)
	}
	bad := strings.Repeat("0", 64)
	if err := writeFileAtomic(filepath.Join(cfg.dataDir, "contents"), bad, []byte("损坏")); err != nil {
		t.Fatal(err)
	}
	root := filepath.Join(base, "新数据")
	if _, err := prepareDesktopStorage(cfg, "", false, selectFolder(root, "Yes")); err == nil {
		t.Fatal("损坏的内容块必须阻断迁移")
	}
	if entries, err := os.ReadDir(root); err != nil || len(entries) != 0 {
		t.Fatalf("失败的迁移不应留下半成品：%v %v", entries, err)
	}
	if saved, ok := readStorageConfig(cfg.configPath); !ok || saved != cfg.dataDir {
		t.Fatal("失败时不能覆盖旧配置")
	}
	stored := filepath.Join(root, "world-data")
	if err := writeFileAtomic(stored, "已有文件", []byte("保留")); err != nil {
		t.Fatal(err)
	}
	if _, err := prepareDesktopStorage(cfg, "", false, selectFolder(root, "Yes")); err == nil {
		t.Fatal("不能覆盖已有文件")
	}
	if _, err := prepareDesktopStorage(cfg, "", false, selectFolder(root, "No")); err != nil {
		t.Fatalf("应允许直接切换：%v", err)
	}
	if !skipBrowserImport(root) {
		t.Fatal("用户明确不迁移时不能从浏览器回灌旧档")
	}
	if raw, err := os.ReadFile(filepath.Join(stored, "已有文件")); err != nil || string(raw) != "保留" {
		t.Fatalf("已有文件被改动：%v", err)
	}
}

func TestDesktopOverrideAndHeadless(t *testing.T) {
	base, cfg := isolatedDesktop(t)
	env, flag := filepath.Join(base, "env"), filepath.Join(base, "flag")
	t.Setenv("PLANET_WORLD_DATA", env)
	for _, arg := range []string{"", flag} {
		override, err := resolveWorldDataConfig(arg)
		if err != nil {
			t.Fatal(err)
		}
		want := env
		if arg != "" {
			want = arg
		}
		override, err = prepareDesktopStorage(override, "", true, startupDialogs{})
		if err != nil || override.lockReason == "" || override.dataRoot != want || override.dataDir != want {
			t.Fatalf("覆盖参数语义变化：%+v %v", override, err)
		}
	}
	if _, err := os.Stat(cfg.configPath); !os.IsNotExist(err) {
		t.Fatal("显式覆盖参数不能写入系统盘配置")
	}
}

func TestStorageCorruptIndexAndRejectedUpload(t *testing.T) {
	base, cfg := isolatedDesktop(t)
	cfg, err := prepareDesktopStorage(cfg, "", false, selectFolder(filepath.Join(base, "data"), ""))
	if err != nil {
		t.Fatal(err)
	}
	h := &handler{dataRoot: cfg.dataRoot, dataDir: cfg.dataDir}
	id := h.storageIDLocked()
	if err := writeFileAtomic(filepath.Join(cfg.dataDir, "world-store"), kvFileName("worlds"), []byte("{")); err != nil {
		t.Fatal(err)
	}
	for _, url := range []string{"kv/world-store/worlds", "kv/world-store?values=1"} {
		if w := preferenceRequest(h, "GET", url, "", id); w.Code != 500 {
			t.Fatalf("损坏的存档索引不能被当成空记录 %s (%d)", url, w.Code)
		}
	}
	if w := preferenceRequest(h, "PUT", "blob/"+strings.Repeat("a", 64), strings.Repeat("x", 1<<20), id); w.Code != 422 {
		t.Fatalf("拒绝未通过校验的块，得到 %d", w.Code)
	}
	if entries, err := os.ReadDir(filepath.Join(cfg.dataDir, "contents")); err != nil || len(entries) != 0 {
		t.Fatalf("拒绝上传后不应遗留暂存数据 %v %v", entries, err)
	}
}

func TestDesktopLocationAndCacheSwitchTogether(t *testing.T) {
	base, cfg := isolatedDesktop(t)
	cfg, err := prepareDesktopStorage(cfg, "", false, selectFolder(filepath.Join(base, "A"), ""))
	if err != nil {
		t.Fatal(err)
	}
	h := &handler{dataRoot: cfg.dataRoot, dataDir: cfg.dataDir, configPath: cfg.configPath,
		cache: newDiskCache(cfg.dataRoot), port: DefaultPort, site: filepath.Join(base, "site")}
	srv := httptest.NewServer(h)
	defer srv.Close()
	putTestKV(t, srv.URL, "world-store", "worlds", `[{"key":"世界1"}]`)
	status, body := postJSON(t, srv.URL+worldDataPrefix+"cache", map[string]int{"limitBytes": 1 << 30}, srv.URL)
	if status != 200 {
		t.Fatalf("设置初始缓存容量失败：%d %s", status, body)
	}
	endpoint := srv.URL + worldDataPrefix + "location"
	for _, invalid := range []string{"", filepath.Join(h.site, "private"), filepath.Join(cfg.dataRoot, "cache")} {
		status, _ := postJSON(t, endpoint+"/set", storageSetRequest{Path: invalid}, srv.URL)
		if status != http.StatusBadRequest {
			t.Fatalf("应拒绝 %q，状态 %d", invalid, status)
		}
	}
	root := filepath.Join(base, "B")
	code, raw := postJSON(t, endpoint+"/set", storageSetRequest{Path: root, Mode: "migrate"}, srv.URL)
	var result storageSetResponse
	if code != 200 || json.Unmarshal(raw, &result) != nil || result.Location.DataRoot != root || result.Location.Stats.Worlds != 1 || !result.KeptBackup {
		t.Fatalf("目录迁移失败：%d %s", code, raw)
	}
	settings, err := os.ReadFile(filepath.Join(root, "state", cacheSettings))
	if err != nil || string(settings) != `{"limitBytes":1073741824}` {
		t.Fatalf("迁移后缓存容量应保留：%s %v", settings, err)
	}
	if _, err := os.Stat(filepath.Join(root, "cache")); !os.IsNotExist(err) {
		t.Fatal("不应将旧瓦片一起复制到新位置")
	}
	code, raw = postJSON(t, srv.URL+worldDataPrefix+"cache", map[string]int{"limitBytes": 0}, srv.URL)
	if code != 200 {
		t.Fatalf("缓存配置失败：%d %s", code, raw)
	}
	if _, err := os.Stat(filepath.Join(root, "state", cacheSettings)); err != nil {
		t.Fatal("缓存设置必须跟随目录变更")
	}
	if before, err := os.ReadFile(filepath.Join(cfg.dataRoot, "state", cacheSettings)); err != nil || !bytes.Equal(settings, before) {
		t.Fatal("新缓存设置不能写入旧目录")
	}
	if err := os.Rename(root, filepath.Join(base, "已移走")); err != nil {
		t.Fatal(err)
	}
	for _, suffix := range []string{"ping", "cache", "kv/world-store"} {
		resp, err := http.Get(srv.URL + worldDataPrefix + suffix)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusServiceUnavailable {
			t.Errorf("离线时 %s 应返回 503，实为 %d", suffix, resp.StatusCode)
		}
	}
}

func TestDesktopExplicitSwitchSkipsBrowserImport(t *testing.T) {
	base, cfg := isolatedDesktop(t)
	cfg, err := prepareDesktopStorage(cfg, "", false, selectFolder(filepath.Join(base, "A"), ""))
	if err != nil {
		t.Fatal(err)
	}
	h := &handler{dataRoot: cfg.dataRoot, dataDir: cfg.dataDir, configPath: cfg.configPath}
	srv := httptest.NewServer(h)
	defer srv.Close()
	expectPolicy := func(want string) {
		t.Helper()
		for _, endpoint := range []string{"ping", "location"} {
			resp, err := http.Get(srv.URL + worldDataPrefix + endpoint)
			if err != nil {
				t.Fatal(err)
			}
			resp.Body.Close()
			if got := resp.Header.Get(importPolicyHeader); got != want {
				t.Fatalf("%s 回灌策略为 %q，预期 %q", endpoint, got, want)
			}
		}
	}
	expectPolicy("")
	for _, mode := range []string{"switch", "migrate"} {
		root := filepath.Join(base, mode)
		code, body := postJSON(t, srv.URL+worldDataPrefix+"location/set", storageSetRequest{Path: root, Mode: mode}, srv.URL)
		if code != 200 {
			t.Fatalf("切换失败：%d %s", code, body)
		}
		expectPolicy("skip")
		if _, stats, err := scanManagedFiles(filepath.Join(root, "world-data")); err != nil || stats.Files != 0 {
			t.Fatalf("不应污染空库：%+v %v", stats, err)
		}
	}
}

func TestWindowsStorageMarkerAndCacheHeaders(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("桌面标记仅用于 Windows 服务")
	}
	site := t.TempDir()
	for _, dir := range []string{site, filepath.Join(site, "engine")} {
		if err := writeFileAtomic(dir, "index.html", []byte("<!doctype html><head></head>")); err != nil {
			t.Fatal(err)
		}
	}
	if err := writeFileAtomic(site, "app.js", []byte("void 0")); err != nil {
		t.Fatal(err)
	}
	h := &handler{site: site, handler: http.FileServer(http.Dir(site)), build: []byte(Build), dataRoot: t.TempDir()}
	h.dataDir = filepath.Join(h.dataRoot, "world-data")
	srv := httptest.NewServer(h)
	defer srv.Close()
	port := srv.Listener.Addr().(*net.TCPAddr).Port
	index, err := os.ReadFile(filepath.Join(site, "index.html"))
	if err != nil || !sameInstance(srv.Client(), port, h.build, index, "", storageID(h.dataRoot, h.dataDir)) {
		t.Fatalf("同一版本和目录的实例应可复用：%v", err)
	}
	if sameInstance(srv.Client(), port, h.build, index, "", storageID(h.dataRoot, site)) {
		t.Fatal("不同存档位置不能复用同一进程")
	}
	for _, url := range []string{"/?v=123", "/engine/", "/engine/index.html", "/app.js", "/app.js?build=test"} {
		resp, err := http.Get(srv.URL + url)
		if err != nil {
			t.Fatal(err)
		}
		data, err := io.ReadAll(resp.Body)
		resp.Body.Close()
		if err != nil || resp.StatusCode != 200 {
			t.Fatalf("服务错误：%d, %v", resp.StatusCode, err)
		}
		if !strings.HasPrefix(url, "/app.js") && !bytes.Contains(data, []byte(`<meta name="planet-storage" content="desktop">`)) {
			t.Fatalf("页面 %s 未插入桌面标记", url)
		}
		want := "no-store"
		if strings.Contains(url, "?build=") {
			want = "public, max-age=31536000, immutable"
		}
		if got := resp.Header.Get("Cache-Control"); got != want {
			t.Fatalf("%s 缓存响应为 %q，预期 %q", url, got, want)
		}
	}
}

func TestEmbeddedPayloadUsesSelectedRoot(t *testing.T) {
	if !hasEmbeddedPayload() || runtime.GOOS != "windows" {
		t.Skip("仅在 Windows 单文件构建中检查解压位置")
	}
	base, cfg := isolatedDesktop(t)
	cfg, err := prepareDesktopStorage(cfg, "", false, selectFolder(filepath.Join(base, "新目录"), ""))
	if err != nil {
		t.Fatal(err)
	}
	store := storageID(cfg.dataRoot, cfg.dataDir)
	first, err := resolveEmbedded(cfg.dataRoot, store)
	if err != nil || first.stateDir != filepath.Join(cfg.dataRoot, "state") || !isSubDir(filepath.Join(cfg.dataRoot, "runtime"), first.siteDir) {
		t.Fatalf("单文件解压位置错误：%+v %v", first, err)
	}
	second, err := resolveEmbedded(cfg.dataRoot, store)
	if err != nil || second.siteDir != first.siteDir {
		t.Fatalf("单文件重启未复用资源：%+v %v", second, err)
	}
	dirs, err := os.ReadDir(filepath.Join(cfg.dataRoot, "runtime"))
	if err != nil || len(dirs) != 1 {
		t.Fatalf("单文件启动不应重复解压：%v %v", dirs, err)
	}
	dirs, err = os.ReadDir(filepath.Dir(filepath.Dir(cfg.configPath)))
	if err != nil || len(dirs) != 1 || dirs[0].Name() != "state" {
		t.Fatalf("解压时不应在系统盘写入资源：%v %v", dirs, err)
	}
}
