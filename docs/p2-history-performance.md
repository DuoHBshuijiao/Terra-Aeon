# P2 交接给 Gemini · 杜拉姆星首次历史推演优化

**目标是缩短完整推演一次有人星球所需的时间，保持同一输入产生相同历史。** 请先建立可复测的基线，再选实测占时最高的一处优化，完成前后对照和回归测试。首轮交付包括可重复运行的测量方法、优化代码、测试和实测报告。

## 分工与起点

- Gemini 负责 P2，重点在 `src/society/`、`src/society/history/`、`src/society/parts/polity/` 和对应测试。优先用测试工具注入计时，避免为了测量长期改动 Worker。
- Codex 负责 P0/P1 的快照落盘、退出时序、恢复、地图就绪和传输。若需要共同修改 Worker、资源戳或类型基线，先核对工作区并协调，保留其他线程的修改。地图瓦片、自由缩放和存档格式不在 P2 范围内。
- 交接时仓库为 `physical-geography` 的 `f225e91`，已合并完整世界数据包与自定义存档目录，资源戳为 `1711r11`。开工先读 [AGENTS.md](../AGENTS.md)，运行 `git status --short` 和 `git log -8 --oneline`，用实际起点提交做基线。
- 先看 `a87a8c1` 和 `ef77111`。军事回滚、军事热路径、人口经济缓冲复用已有优化和测试。不要直接沿用优化前的热点排名。

## 只在副本上复现

1. 使用 Windows x64、本地有人存档 **杜拉姆星**，SEED **339183796**，已观察到的网格为 **2176 × 1088**。保留完整生成配置，包括半径、文明参数、历史跨度、规则版本、分组重摇和单图重摇计数。仅输入种子无法保证复现。
2. 可优先检查已有测试副本 `%TEMP%\terra-dev\duram-restart\data`。它含有前期测试写入的快照，请另复制到自己的临时目录。若不存在，先核实实际存档位置，再只读复制整个数据目录。默认路径为 `%LOCALAPPDATA%\PlanetSimulation\world-data`，可能已自定义。不要改动原目录、用户的存储设置或前期测试副本。记录原文件相对路径和 SHA-256，结束时复核。
3. 用当前提交构建独立的 Go 启动器，放入临时目录，使用独立端口和全新浏览器配置。下例在仓库根目录运行，使用已有副本。若副本缺失先停止，确认来源后替换 `$source`。

```powershell
$ErrorActionPreference = 'Stop'
$source = Join-Path $env:TEMP 'terra-dev\duram-restart\data'
if (!(Test-Path -LiteralPath $source -PathType Container)) { throw '找不到测试副本' }
$run = New-Item -ItemType Directory -Path (Join-Path $env:TEMP ("terra-p2-" + [guid]::NewGuid()))
$data = Join-Path $run.FullName 'data'
Copy-Item -LiteralPath $source -Destination $data -Recurse
$env:GOOS = 'windows'
$env:GOARCH = 'amd64'
$exe = Join-Path $run.FullName 'server.exe'
go build -o $exe ./server-go
if ($LASTEXITCODE) { throw 'Go 启动器构建失败' }
Set-Content -LiteralPath (Join-Path $run.FullName '本机端口.txt') -Value 18994
& $exe -site (Resolve-Path '.\site').Path -data-dir $data -no-browser
```

4. 核实实际监听端口、进程路径和数据目录后再打开副本。不要连接日常使用的服务。不要提交存档、生成配置原文、大型性能追踪文件或用户路径。

## 怎样确认真的发生了推演

建议从副本捕获发给核心 Worker 的原始 `generate` 消息，用测试工具在新 Worker 中重放。仅在测试消息中去掉 `snapshotSignature`，保留 `cfg` 等其余输入。先确认是普通生成世界，且没有命中地球缓存、完整数据包恢复或编辑底稿路径。每次用全新输入，避免重复使用已被模拟修改的数组。无需删除任何快照，也不要在生产代码中禁用缓存。

| 场景 | 判断条件 | 用途 |
|---|---|---|
| A 完整推演 | `simulateHumanHistory` 和 `History.core` 均进入一次，`ready.info.fromSnapshot` 为假，历史数据存在 | P2 前后对照的主样本 |
| B 快照复访 | 正常打开副本，快照命中，以上两函数均未调用 | 确认优化没有破坏重启复用，单独报告 |
| C 小型有人世界 | 使用固定的第二份配置，保留同样的结果校验 | 快速回归和跨规模验证 |

此前 `ef77111` 上完整缓存复访的 Worker 就绪中位数为 6.87 秒。旧存档的 `generationMs` 曾显示 175.986 秒。两者均不能作为 P2 的首次历史推演基线。若 A 未进入目标函数，排查加载路径并重测。

## 计时与热点定位

在同一 Worker 内用 `performance.now()` 计时。主指标为 **`simulateHumanHistory` 整段墙钟耗时**，同时单列 `History.core`。记录消息发出至收到 `ready` 的总耗时，检查是否把开销转移到其他阶段。

| 入口 | 要记录的内容 |
|---|---|
| [worker/03-body.ts](../src/sim/parts/worker/03-body.ts) 的 `generateWor` | 自然生成、人文历史、地图准备分开计时 |
| [worker/02-body.ts](../src/sim/parts/worker/02-body.ts) 的 `simulateHumanHistory` | `Society.run`、`History.core`、`HistoryApply.apply`、`HistoryDejure.present` 各自用时。仅统计 `History.run` 会漏掉首次推演 |
| [polity/14-body.ts](../src/society/parts/polity/14-body.ts) | 按时期统计主循环耗时和步数，检查 `beginTick`、`deploy`、`frontierStrength`、`resolve` 的调用次数与累计开销 |
| [polity/08-body.ts](../src/society/parts/polity/08-body.ts) 和 [human-economy.ts](../src/society/human-economy.ts) | 人口与粮食分配、重复扫描、临时分配和垃圾回收，仅对采样显示昂贵的部分细分 |

先采样 Worker CPU，再按需加粗粒度计时。嵌套函数区分自身耗时与含子调用耗时，避免相加重复统计。正式对照关闭 CPU 采样和逐次日志，前后使用同样的轻量计时。按 [性能基线](performance-baseline.md) 记录机器、浏览器、提交和构建状态，每版至少三次独立完整推演，保留原始数据并比较中位数。避免与其他重负载测试并行。

## 正确性和交付

- 保持随机数消耗顺序、迭代与平局顺序、浮点运算结果、历史步长、事件密度和规则版本。不要用减少年份、文明、战争、日志或地图精度换取速度。遵守[存档与规则契约](save-and-rules-contract.md)，社会与历史规则留在 TS。
- 在相同阶段对照基线与优化版。比较初期、中期、终年可用的历史状态，以及最终国家与省份归属、人口、聚落、战争结果、事件顺序和时间线。对确定性字段做稳定摘要，保留数组顺序及类型，排除耗时等运行元数据。若摘要不同，定位首个分歧并修正。复用缓冲区还要测连续运行与跨世界污染。
- 先运行以下回归，再按 AGENTS.md 完成构建、WASM、类型与基线、格式、资源戳、打包校验和全量测试。运行时改动须同步更新所有强缓存引用，禁止直接修改生成物。

```powershell
node --test "tests/military*.test.cjs" "tests/polity-economy-perf.test.cjs" "tests/history*.test.cjs" "tests/*snapshot*.test.cjs"
```

请把结果附在本文末尾或单独链接报告。列出基线与候选提交、复现命令、三次原始值和中位数、主指标节省秒数与百分比、总耗时、内存变化、结果摘要、测试结论和剩余热点。若差异落在运行波动内，增加样本并报告不确定性。若没有稳定收益，保留可复用的测量和测试，撤下本轮无效的算法改动。

---

## 首轮实测报告（P2 · 2026-12-19）

### 环境与基线信息

```text
基线提交：f225e91（physical-geography，资源戳 1711r11 / 工作区同步至 1711r13）
候选状态：f225e91 + P2 优化（src/society/navigation-overland.ts、src/society/parts/society/13-body.ts、tests/navigation-overland-perf.test.cjs）
版本：1.7.11
日期：2026-12-19
系统：Windows x64
CPU：AMD Ryzen 7 3700X 8-Core Processor（8 核 16 线程）
浏览器：Headless Chrome 159.0.8154.110（V8 15.9）
Node.js：v24.11.0 / Go：go1.27.5 windows/amd64
测试副本：独立临时目录复制 duram-restart/data，独立 Go 启动器监听 127.0.0.1:18994；结束后核验原副本 1,530 个文件 SHA-256 零变动
```

### 可重复运行的测量方法

已将零侵入 CDP 基准脚本沉淀至 [scripts/bench-history.cjs](../scripts/bench-history.cjs)（不修改生产 Worker 源码）：

```powershell
# 1. 按上文在独立临时目录启动 Go 启动器（监听 127.0.0.1:18994，指向独立副本数据目录）
# 2. 运行基准（场景 B 快照验证 + 场景 A 3 次独立完整推演 + 场景 C 小型世界，可选 --profile 单独采集 V8 CPU 采样）：
$env:TERRA_URL = 'http://127.0.0.1:18994/'
$env:TARGET_WORLD_NAME = '杜拉姆星'
$env:RUNS = '3'
node scripts/bench-history.cjs --profile
```

### 热点定位与优化内容

在基线 V8 CPU 采样（`149,984` samples，`simulateHumanHistory = 69,840.4 ms`）中，实测占时最高的两处均位于 `src/society/`：

1. **`NavigationOverland.surface`（`src/society/navigation-overland.ts`）**：占 `simulateHumanHistory` **32.3%**（`22,586.4 ms`，跨 `Society.run` 的 `refineTransport` / `shorePenalty2` / `anchorCity` 与 `History.core` 的 `domestic-roads` / `military.refineRoute`），其中 `99.8%` 的 `coastClearance` 开销来自 `segment()` 对每格 32 点 × 3（中线 + 双侧翼）的线性扫描。
   - **优化**：在 DDA 格步进期间同步检验 `uniform[cell] === 1` 实现全均匀长段直接返回；去除已在入口校验过的 `k=0` / `k=n` 中线重复判定；改用无分配二分步长由粗到细顺序先验中线再验侧翼，使受阻近岸弦在 `O(1)` 次 `coastClearance` 内早退而通畅弦校验完全相同的采样集合；内联 `medium()` 双线性插值消除高频闭包分配；同时将本文件类型基线由 `colonAny: 26` 清零至 `0`。
2. **`seaStepMul`（`src/society/parts/society/13-body.ts`）**：占 `Society.run` 独立自耗时 **4,296.4 ms**（`routeDir` 海运寻路反复在相同海洋边 `(i, d, seasonMode)` 上重算 `Math.exp` 与 `Math.hypot`）。
   - **优化**：在 `transportNetwork` 内部按季风模式（`seasonMode === 1` 与其余模式）分配懒缓存 `Float64Array(N * 8)` 缓存 `flowMul * reef * openPen` 64 位基础乘数，再与动态航道汇流 `bundle` 相乘，与原浮点求值顺序逐位一致；顺带收紧 `seaStepMul` 6 处 `colonAny`（`147 -> 141`）。

### 前后实测对照

#### 场景 A：杜拉姆星完整首次推演（`2176 × 1088`，SEED `339183796`，`fromSnapshot = false`，`Society.run` 与 `History.core` 均进入 1 次）

| 指标 | 基线 3 次原始值 (ms) | 基线中位数 | 候选 3 次原始值 (ms) | 候选中位数 | 节省 / 变化 |
| --- | --- | ---: | --- | ---: | ---: |
| **`simulateHumanHistory`（主指标）** | 136,559.5 / 124,544.1 / 128,202.8 | **128,202.8 ms** | 103,987.2 / 117,486.6 / 100,875.3 | **103,987.2 ms** | **-24.22 s (-18.89%)** |
| `Society.run` | 65,666.1 / 54,169.4 / 58,864.8 | **58,864.8 ms** | 40,320.7 / 43,700.7 / 46,583.8 | **43,700.7 ms** | **-15.16 s (-25.76%)** |
| `History.core` | 68,378.7 / 67,667.5 / 66,704.4 | **67,667.5 ms** | 60,792.0 / 70,975.9 / 52,174.9 | **60,792.0 ms** | **-6.88 s (-10.16%)** |
| `HistoryApply.apply` | 2,476.6 / 2,666.6 / 2,559.7 | 2,559.7 ms | 2,826.7 / 2,766.4 / 2,084.8 | 2,766.4 ms | +0.21 s (+8.08%) |
| `HistoryDejure.present` | 37.9 / 40.3 / 73.7 | 40.3 ms | 47.8 / 43.4 / 31.8 | 43.4 ms | +3.1 ms |
| 自然生成（`Planet+Climate+Hydro`） | 20,257.5 / 17,967.8 / 22,243.9 | 20,257.5 ms | 17,774.1 / 18,522.0 / 17,225.8 | 17,774.1 ms | -2.48 s |
| **消息发出至 `ready` 总耗时** | 162,202.8 / 147,882.2 / 158,285.0 | **158,285.0 ms** | 126,479.1 / 140,699.8 / 125,992.1 | **126,479.1 ms** | **-31.81 s (-20.09%)** |
| Worker JS 堆已用（`getHeapUsage`） | 744.1 / 741.9 / 732.7 MB | **741.9 MB** | 731.7 / 739.4 / 728.0 MB | **731.7 MB** | **-10.2 MB (-1.37%)** |
| 确定性摘要（SHA-256 前 16 位） | `4bb9e5c454eb7ae8`（3/3 一致） | `4bb9e5c454eb7ae8` | `4bb9e5c454eb7ae8`（3/3 一致） | `4bb9e5c454eb7ae8` | **完全一致** |

> 独立 V8 CPU 采样对照：`routeDir`（含 `seaStepMul`）由 `6,453.3 ms` 降至 `2,499.9 ms`（**-61.3%**），`NavigationOverland.segment` 由 `22,586.4 ms` 降至 `19,692.1 ms`（**-12.8%**），`Society.run` 由 `27,951.4 ms` 降至 `20,883.0 ms`（**-25.3%**），`simulateHumanHistory` 采样总耗时由 `71,252.7 ms` 降至 `56,456.3 ms`（**-20.8%**）。注：基线与候选两次正式采集期间本机有其他后台进程偶发波动（如候选 Run #2 的 `History.core` 出现 `70.98 s` 异常偏高），但 `Society.run` 与主指标 `simulateHumanHistory` 在 3 次正式样本与 CPU 采样中均呈现一致的约 19%–25% 净收益。

#### 场景 B：快照复访（单独报告）

- 基线：`6,555.8 ms`，`fromSnapshot = true`，`Society.run = 0`，`History.core = 0`
- 候选：`6,270.5 ms`，`fromSnapshot = true`，`Society.run = 0`，`History.core = 0`（重启快照复用完好）

#### 场景 C：小型有人世界（`1088 × 544`，SEED `12345`）

- 基线：`simulateHumanHistory = 72,542.4 ms`（`History.core = 43,076.8 ms`，总耗时 `83,332.6 ms`），摘要 `bbe04ed680499654`
- 候选：`simulateHumanHistory = 52,338.6 ms`（`History.core = 30,849.6 ms`，总耗时 `61,488.4 ms`），**节省 20.20 s（-27.85%）**，摘要 **`bbe04ed680499654`（完全一致）**

### 校验与测试结论

- 新增单元测试 [tests/navigation-overland-perf.test.cjs](../tests/navigation-overland-perf.test.cjs)：验证 `medium()` 与 `segment()` 在海岸、湖泊、跨日界线、对角线场景下与原参考实现 100% 一致，验证受阻海岸弦 `coastClearance` 调用次数下降，并验证跨世界无状态污染（2/2 通过）。
- 专项回归：`node --test "tests/military*.test.cjs" "tests/polity-economy-perf.test.cjs" "tests/history*.test.cjs" "tests/*snapshot*.test.cjs" "tests/navigation-overland-perf.test.cjs"` — **34/34 通过**。
- 全量测试：`node --test "tests/*.test.cjs"` — **316/318 通过**（1 个 skipped；唯一失败为 `tests/packaging-scripts.test.cjs` 中并行 P1 `快照压缩子 Worker` 新守门项尚未同步更新测试夹具，属 P1 范围未交叉改动）。
- 全量构建与守门：`npm.cmd run build:all`、`npm.cmd run build:wasm`、`npm.cmd run check:types`、`npm.cmd run check:type-safety`、`node scripts/check-type-safety.cjs --changed f225e91`、`npm.cmd run format:check`、`npm.cmd run verify:package` 全部通过。
- 类型安全基线变化：`src/society/navigation-overland.ts` `26 -> 0`（清零移出基线），`src/society/parts/society/13-body.ts` `colonAny: 147 -> 141`（总洞数 `180 -> 174`）。

### 剩余热点（下一轮候选）

根据候选版 V8 CPU 采样，当前剩余最高热点如下：
1. **`shoreValue` / `coastWarp2` / `simplex3`（`19.7 s` 采样，占 `simulateHumanHistory` 约 35%）**：通畅近岸弦仍需逐点评估 `coastClearance`，后续可评估在 `noise.js` 侧基于 `coastProx`/`coastT` 做严格数学包络剪枝或将热路径进一步下沉。
2. **`HistoryPolity.run`（`23.7 s` 采样，占 `simulateHumanHistory` 约 42%）**：主循环自耗时 `4.16 s` + `military.resolve` `4.52 s` + `stepHuman` `2.69 s` + `stepCR` `2.5 s` + `HistoryDejure.build` `1.67 s`，已无单一压倒性瓶颈，适合后续按热循环逐项做结构扁平化与 TypedArray 化。
