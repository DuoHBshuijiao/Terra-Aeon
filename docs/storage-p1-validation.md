# P-1 Windows x64 存储验收记录

## 测试范围

本次使用隔离的系统配置、数据目录与 Edge 用户配置。构建版本为 1.7.11。操作入口见 [README](../README.md#Windows-数据目录与缓存)，存储协议见 [打包与本机数据接口](packaging.md#61-本机数据接口统一世界仓库原生后端桌面-go-服务与-android-桥)。

| 测项 | 结果 |
| --- | --- |
| Node 全量测试 | 617 项通过，0 跳过 |
| Go 普通版 | 25 项通过，内嵌测试在此模式下跳过 |
| Go 内嵌资源版 | 26 项通过，含两次解压复用检查 |
| Windows amd64 | 普通和单文件模式编译通过，`go vet` 通过 |
| 网页资源 | TS、WASM、格式、类型、缓存戳、完整 manifest 哈希校验均通过 |
| 首次启动 | Go 以模拟选择器验证了手选、取消、重启复用、断盘后重新定位。未人工点击系统原生对话框 |
| 旧存档 | Go 校验旧默认和自定义路径迁移、非空目标、损坏块拒绝与原件保留。Edge 实测旧草稿、照片、主题可迁移 |
| 单文件端到端 | 启动已配置的隔离目录后，服务解压至所选根。Edge 在 127.0.0.1 的 18971 端口操作设置，保存 0.25 GiB 上限，迁移到第二目录并刷新。两个目录均保留用户数据 |
| 缓存实测 | 在新根生成 1088 × 544 测试世界，缩放后得到 8 块瓦片，共 2 MiB。清理当前地图后瓦片为零，完整快照索引保留 |
| 浏览器写入 | 本轮实测结束时，IndexedDB 仍为测试前的旧草稿库和照片库，localStorage 仍为预置的两项。模拟系统配置目录仅有 `state/storage-config.json` |
| 动态内存 | 31.92 GiB 物理内存实测分配 2 GiB 地图缓存预算。低内存降档及连续三次采样后恢复由测试重放，未用耗尽物理内存的方法验证 |

应用无法约束系统浏览器的 HTTP 缓存、GPU 缓存和 Windows 自身写入。已有旧资源与旧浏览器数据均保留。自定义配额只统计地图瓦片像素，不包含目录元数据、用户存档、运行资源和外部导出。

## TypeScript 类型安全

本表按执行 `node scripts/check-type-safety.cjs --write-baseline` 前后的逐文件基线统计，包含计数已降为零的文件。工作区已有的其他改动未计为本次下降。共减少 68 处。增量检查 `node scripts/check-type-safety.cjs --changed HEAD` 已通过。

| 文件 | 写入前 | 写入后 |
| --- | ---: | ---: |
| `src/citygen/city-layout-store.ts` | 17 | 14 |
| `src/citygen/city-map.ts` | 61 | 58 |
| `src/sim/parts/render/05-body.ts` | 23 | 15 |
| `src/sim/parts/render/12-body.ts` | 12 | 10 |
| `src/sim/parts/worker/04-body.ts` | 37 | 36 |
| `src/sim/parts/worker/06-body.ts` | 3 | 1 |
| `src/ui/export-studio.ts` | 42 | 41 |
| `src/ui/home.ts` | 58 | 56 |
| `src/ui/left-dock.ts` | 7 | 0 |
| `src/ui/parts/creation-studio/01-body.ts` | 78 | 74 |
| `src/ui/parts/creation-studio/04-body.ts` | 153 | 152 |
| `src/ui/parts/creation-studio/05-body.ts` | 218 | 217 |
| `src/ui/parts/creation-studio/06-body.ts` | 133 | 132 |
| `src/ui/parts/main/01-body.ts` | 106 | 105 |
| `src/ui/parts/main/02-body.ts` | 230 | 224 |
| `src/ui/parts/main/03-body.ts` | 160 | 158 |
| `src/ui/parts/map/01-body.ts` | 174 | 169 |
| `src/ui/parts/timeline/01-body.ts` | 365 | 362 |
| `src/ui/parts/timeline/02-body.ts` | 312 | 309 |
| `src/ui/parts/timeline/03-body.ts` | 191 | 189 |
| `src/ui/religion-lib.ts` | 101 | 96 |
| `src/ui/species-lib.ts` | 53 | 48 |
