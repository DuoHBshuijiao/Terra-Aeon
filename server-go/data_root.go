package main

// Windows 首次启动先选目录，随后才允许自解压、监听端口或让浏览器加载地图。
// 旧版 world-data 和自定义 dataDir 仅作迁移来源。保留显式覆盖参数的原存档语义。
import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

var errStartupCancelled = errors.New("已取消选择数据目录")

const (
	skipBrowserImportFile = "skip-browser-import"
	importPolicyHeader    = "X-Planet-Browser-Import"
)

// 直接切换应读取所选库本身，即使库为空也不能在刷新时把先前的浏览器世界重新灌入。
// 该决策随根目录保留，不改动所选存档的元数据或伪造浏览器迁移完成标记。
func skipBrowserImport(root string) bool {
	if root == "" {
		return false
	}
	_, err := os.Stat(filepath.Join(root, "state", skipBrowserImportFile))
	return !errors.Is(err, os.ErrNotExist)
}

// 迁移只带走用户设置，不复制可重建瓦片，也不覆盖目标已有的容量偏好。
func inheritCacheLimit(from, root string) error {
	targetDir := filepath.Join(root, "state")
	if _, err := os.Lstat(filepath.Join(targetDir, cacheSettings)); !errors.Is(err, os.ErrNotExist) {
		return err
	}
	raw, err := readRegularFile(filepath.Join(from, "state", cacheSettings), 4096)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	var cfg cacheSettingsRequest
	if json.Unmarshal(raw, &cfg) != nil || !cfg.valid() {
		// 与旧目录的缓存策略保持一致，损坏时不自动启用缓存。
		raw = []byte(`{"limitBytes":0}`)
	}
	return writeFileAtomic(targetDir, cacheSettings, raw)
}

func activateDataRoot(configPath, root, migrateFrom string, skipImport bool) error {
	if err := ensureStorageDirs(root, filepath.Join(root, "world-data")); err != nil {
		return err
	}
	if migrateFrom != "" {
		if err := inheritCacheLimit(migrateFrom, root); err != nil {
			return err
		}
		skipImport = skipBrowserImport(migrateFrom)
	}
	if skipImport && !skipBrowserImport(root) {
		if err := writeFileAtomic(filepath.Join(root, "state"), skipBrowserImportFile, []byte("1\n")); err != nil {
			return err
		}
	}
	return saveStorageConfig(configPath, storageConfigFile{DataRoot: root})
}

type startupDialogs struct {
	pick func(context.Context, string) (string, bool, bool, error)
	ask  func(string, string) (string, error)
}

// 与文件夹选择器使用同一个系统组件。路径和消息只走环境变量，不能拼入脚本。
func startupMessage(message, buttons string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	script := strings.Join([]string{
		"$ErrorActionPreference = 'Stop'",
		"Add-Type -AssemblyName System.Windows.Forms",
		"$choice = [System.Windows.Forms.MessageBox]::Show($env:PLANET_MESSAGE, '星球推演 · 数据目录', [System.Windows.Forms.MessageBoxButtons]$env:PLANET_BUTTONS, [System.Windows.Forms.MessageBoxIcon]::Information, [System.Windows.Forms.MessageBoxDefaultButton]::Button1, [System.Windows.Forms.MessageBoxOptions]::DefaultDesktopOnly)",
		"[Console]::Out.Write($choice.ToString())",
	}, "\n")
	cmd := exec.CommandContext(ctx, "powershell.exe", "-NoProfile", "-NonInteractive", "-STA", "-WindowStyle", "Hidden", "-EncodedCommand", encodePowerShellUTF16(script))
	cmd.Env = append(os.Environ(), "PLANET_MESSAGE="+message, "PLANET_BUTTONS="+buttons)
	out, err := cmd.Output()
	return strings.TrimSpace(string(out)), err
}

func checkRootLayout(root, site, configPath string) error {
	if root == "" || !filepath.IsAbs(root) || isRootPath(root) {
		return errors.New("请选择磁盘下的专用文件夹")
	}
	if site != "" && (sameDirPath(site, root) || isSubDir(site, root)) {
		return errors.New("请在网页资源目录外选择数据目录")
	}
	if configPath != "" {
		cfgDir := filepath.Dir(configPath)
		if sameDirPath(root, cfgDir) || isSubDir(cfgDir, root) || isSubDir(root, cfgDir) {
			return errors.New("数据目录不能与启动路径配置目录重叠")
		}
	}
	for _, part := range []string{"", "world-data", "runtime", "cache", "state"} {
		sub := filepath.Join(root, part)
		st, err := os.Lstat(sub)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return err
		}
		if !st.IsDir() || cacheIsLink(st) {
			return fmt.Errorf("请检查数据子目录 %s，不能是文件或链接", sub)
		}
	}
	return nil
}

func ensureStorageDirs(root, dataDir string) error {
	for _, dir := range []string{dataDir, filepath.Join(root, "state")} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return err
		}
		if err := probeDirWritable(dir); err != nil {
			return err
		}
	}
	return nil
}

func requireDataDir(dir string) error {
	st, err := os.Stat(dir)
	if err != nil {
		return fmt.Errorf("请确认数据盘已连接，无法读取 %s：%w", dir, err)
	}
	if !st.IsDir() {
		return fmt.Errorf("数据路径不是文件夹：%s", dir)
	}
	return nil
}

func prepareDesktopStorage(cfg worldDataResolution, site string, headless bool, dialogs startupDialogs) (worldDataResolution, error) {
	if cfg.lockReason != "" {
		cfg.dataRoot = cfg.dataDir
		if err := checkRootLayout(cfg.dataRoot, site, ""); err != nil {
			return cfg, err
		}
		return cfg, ensureStorageDirs(cfg.dataRoot, cfg.dataDir)
	}
	// 已选目录消失时绝不自动重建空库。只允许显式定位已移动的目录。
	locating := cfg.dataRoot != ""
	if locating {
		err := requireDataDir(cfg.dataDir)
		if err == nil {
			err = checkRootLayout(cfg.dataRoot, site, cfg.configPath)
		}
		if err == nil {
			err = ensureStorageDirs(cfg.dataRoot, cfg.dataDir)
		}
		if err == nil || headless {
			return cfg, err
		}
		answer, askErr := dialogs.ask(err.Error()+"\n\n如已移动数据，请按「确定」定位包含 world-data 的目录。也可取消并在恢复磁盘连接后重新启动。", "OKCancel")
		if askErr != nil {
			return cfg, askErr
		}
		if answer != "OK" {
			return cfg, errStartupCancelled
		}
	} else if headless {
		return cfg, errors.New("首次启动请先打开程序选择数据目录，或通过 -data-dir 指定存档目录")
	}

	var legacy []managedFile
	if !locating {
		files, _, err := scanManagedFiles(cfg.dataDir)
		if err != nil && !(errors.Is(err, os.ErrNotExist) && sameDirPath(cfg.dataDir, cfg.defaultDir)) {
			return cfg, fmt.Errorf("旧存档目录不可用，请检查后重试：%w", err)
		}
		legacy = files
	}
	for {
		picked, cancelled, supported, err := dialogs.pick(context.Background(), "")
		if err != nil {
			return cfg, err
		}
		if cancelled || !supported {
			return cfg, errStartupCancelled
		}
		root := filepath.Clean(picked)
		target := filepath.Join(root, "world-data")
		err = checkRootLayout(root, site, cfg.configPath)
		if err == nil && locating {
			err = requireDataDir(target)
		}
		if err == nil && len(legacy) != 0 && (sameDirPath(root, cfg.dataDir) || isSubDir(cfg.dataDir, root) || isSubDir(root, cfg.dataDir)) {
			err = errors.New("新数据目录不能与旧存档目录重叠，请另选一个文件夹")
		}
		if err == nil {
			err = probeDirWritable(root)
		}
		if err != nil {
			answer, askErr := dialogs.ask(err.Error()+"\n\n是否重新选择？", "RetryCancel")
			if askErr != nil {
				return cfg, askErr
			}
			if answer != "Retry" {
				return cfg, errStartupCancelled
			}
			continue
		}
		skipImport := false
		if len(legacy) > 0 {
			msg := fmt.Sprintf("检测到 %d 个旧存档文件。\n\n来源：%s\n目标：%s\n\n是：复制并校验，保留旧副本。\n否：仅使用目标目录，不复制旧档。\n取消：退出启动。", len(legacy), cfg.dataDir, target)
			answer, err := dialogs.ask(msg, "YesNoCancel")
			if err != nil {
				return cfg, err
			}
			switch answer {
			case "Yes":
				if _, err := migrateIntoRoot(cfg.dataDir, root, legacy); err != nil {
					return cfg, fmt.Errorf("未能迁移，原存档与配置未改动：%w", err)
				}
			case "No":
				skipImport = true
			default:
				return cfg, errStartupCancelled
			}
		}
		if err := activateDataRoot(cfg.configPath, root, "", skipImport); err != nil {
			return cfg, err
		}
		cfg.dataRoot, cfg.dataDir = root, target
		return cfg, nil
	}
}

// 新布局迁移以整座 world-data 为提交单位。失败仅清理本次创建的临时目录，
// 原目录和已存在的目标文件都不会被替换。缓存、运行资源和其他用户文件不参与。
func migrateIntoRoot(source, root string, files []managedFile) (int64, error) {
	target := filepath.Join(root, "world-data")
	existing, err := os.ReadDir(target)
	targetExists := err == nil
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return 0, err
	}
	if len(existing) != 0 {
		return 0, errors.New("目标 world-data 已有文件，请用「直接切换」保留目标数据，或另选空文件夹")
	}
	if err := os.MkdirAll(root, 0o755); err != nil {
		return 0, err
	}
	stage, err := os.MkdirTemp(root, ".migrate-world-*")
	if err != nil {
		return 0, err
	}
	defer os.RemoveAll(stage)
	var copiedBytes int64
	for _, file := range files {
		src := filepath.Join(source, file.relPath)
		dst := filepath.Join(stage, file.relPath)
		_, n, err := copyFileVerified(src, dst, file.blobSum)
		if err != nil {
			return 0, err
		}
		if n != file.size {
			return 0, fmt.Errorf("迁移期间源文件已变化：%s", file.relPath)
		}
		copiedBytes += n
	}
	if targetExists {
		// Windows 不能直接替换空目录。Remove 只会移除空目录。
		if err := os.Remove(target); err != nil {
			return 0, err
		}
	}
	if err := os.Rename(stage, target); err != nil {
		return 0, err
	}
	return copiedBytes, nil
}
