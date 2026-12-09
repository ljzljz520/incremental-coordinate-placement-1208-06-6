# 舞台贴位单 · Stage Marking Sheet（下游剧场场景）

场务按**演员、侧台（L 左侧台 / R 右侧台）、领标颜色**到地上贴点，贴好后把现场实测坐标
交回复核。本仓库在原「白板定位台」下游接入剧场场景：走位调用的原始片段**边收边解析**，
600 份乱序交回的走位签只有实贴径向偏差**卡在 1 cm 以内（含等号）**才算过关；左右侧台
若有重名演员、甚至裸贴位编号相同，两边的贴位与标色都以 `(侧台, 贴位编号)` 为身份键
各自独立查证，互不串扰。

- 零第三方运行时依赖，Node >= 20（收尾验证环境：Node v22.23.4 / linux arm64）
- 坐标复用上游 `src/coord.js` 的精确十进制解析，全程使用毫厘米整数（1 cm = 1000 mc）
- `npm test`：68 项 `node:test` 全部通过

## 快速开始

```bash
npm test               # 全量测试（含 stage 协议 / 切片容错 / 看板 / HTTP+SSE）
npm run demo           # 舞台验收窗口 http://127.0.0.1:4173/
                       # 原白板演示：http://127.0.0.1:4173/whiteboard.html
npm run stage:serve    # 独立舞台服务，默认 http://127.0.0.1:4180/
                       #   --port=0 由系统分配端口并打印 STAGE_SERVER_READY
                       #   --no-fixture 启动空看板（压测子进程使用）
npm run stage:fixture  # 重新生成 fixtures/stage-slips-600.json、stage-left/right.txt
npm run stage:verify   # 命令行验收：任意切口等价 + 600 签判定 + 重名隔离 + 撤单顺序
npm run bench:stage    # 4 终端同时改签压测，P95 闸门 < 105 ms
taskset -c 0,1 npm run bench:stage   # 双核亲和模拟（父进程亲和性继承给服务端子进程）
npm run bench          # 上游白板流解析吞吐基准
```

## 业务模型与身份

每条贴位单（ticket）是一份事件溯源状态，包含：

```
{ side: 'L'|'R', markId, actor, color,
  plan:     { xMilli, yMilli },   // 走位调用 CUE / REVISE 后的计划点（毫厘米整数）
  measured: { measuredXMilli, measuredYMilli },  // MEASURE 回传的现场实测点
  status: 'active' | 'cancelled', reviseCount, cueSeq, reviseSeq, cancelSeq }
```

- **身份键**：`key = ${side}:${markId}`（`markKey()`）。`L:L-001` 与 `R:R-001` 是两条
  独立票；最坏情况 `L:DUP-1` 与 `R:DUP-1`（同名演员 + 同裸编号）也各自持有独立坐标、
  标色与偏差结论，`scripts/stage-verify.js` 末尾有专门探针断言。
- **重名演员强制异色**：夹具中 6 个共享演员（林夏、王芳、陈默、赵一鸣、周岚、吴桐）
  在左右两路的领标颜色由 `LABEL_PALETTE`（12 色）按路分别确定性选取且保证不同。
  浏览器实测「林夏」在 L 为 `#2a4d8f`（靛蓝）、R 为 `#ff6b6b`（珊瑚）。
- **两路复用一条路径**：`POST /api/feed` 既收 `{route:'left', chunk}` 单路片段，也收
  `{items:[{route:'L', chunk}, {route:'R', chunk}, ...]}` 两路混送；看板为每个提交事件
  分配全局 `seq` 与每路 `routeSeq`，冻结追加、不可变回放。

## 线路协议与任意切点容错

走位调用就是一行记录文本，规范紧凑形式（夹具即按此编码）：

```
L|CUE     <markId> <actor> <side> <color> <x> <y>     # 下发贴位（含演员/侧台/领标）
L|REVISE  <markId> <x> <y> [color]                     # 改签（可移点、可换标色）
L|CANCEL  <markId>                                      # 撤单
L|MEASURE <markId> <x> <y>                              # 现场实测坐标回传
```

`L|` / `R|` 通道前缀在按路投递时可省略；字段也支持 `key=value` / `key:value` 写法，
操作词与字段词接受中文别名（贴位/走位/改签/撤单/实测/演员/侧台/颜色/编号 等），
侧台接受 `左 / 左侧台 / 左台 / 上场门` 等别名。坐标是厘米十进制文本，经上游
`parseCoordinate` 量化为毫厘米整数（支持负号、前导小数点、指数等）。

容错设计的关键：**记录只有在帧终止符（换行） reassemble 完整后才解码**。
`RecordFragmentStream` 对末尾未终止残片（可能断在 `-`、`.`、数字内部或中文演员名中间）
保持待定；`RouteMux` 把左右两路 chunk 交织喂入。因此无论把负号、小数、演员姓名从哪里
切开、两路消息如何混送，解出的编号、精确坐标与撤单先后顺序，都与**逐路整串处理**
完全一致。等价性比较使用结构化签名 `messageSignature()`（类型、编号、侧台、演员、颜色、
毫厘米坐标、每路事件顺序），不比较渲染文本：

- `exhaustiveCutEquivalence()`：对内置样例枚举左右两路所有单切点组合，共 **16611** 组，
  浏览器验收面板内实时跑完全部 PASS；
- `equivalenceReport()`：多种子随机多刀切块，对完整 624 行/路的夹具文本比对；
  `npm run stage:verify` 默认 12 个种子全部 PASS（收尾用 `--seeds=6` 复跑同样 PASS）；
- 验收脚本还会把 600 签的左右两路用固定种子切成 1~10 字符小块并全局混流，再整体解出，
  与清单逐项比对。

## 1 cm 过关判定与 600 份确定性夹具

判定在 `src/stage/verify.js`，全部整数平方运算，边界含等号，浮点不可能翻转结论：

```js
pass  ⇔  dxMc² + dyMc² ≤ 1000²        // 1 cm = 1000 mc，恰好 1 cm 也算过关
```

夹具 `buildStageFixture({ seed: 20261209 })` 是纯确定性构建，Node 脚本与浏览器页面
调用同一个 builder，验收窗口、CLI 与自动化测试看到的是同一份数据：

| 清单项 | 数值 |
| --- | --- |
| 交回走位签总数（全局乱序） | 600（L 300 + R 300，编号 `L/R-001..300`） |
| 过关 / 超差 | **438 / 162** |
| 左台 L | 过关 218 / 超差 82 |
| 右台 R | 过关 220 / 超差 80 |
| 改签 REVISE | 24（每路编号为 25 的倍数：25…300，共 12/路；可能移点或换色） |
| 撤单附加标记 | 12（每路 6 个 `L/R-9001..9006`，先 CUE 后 CANCEL，不参与实测判定） |
| 原始事件日志 | 1248 个事件 = 每路 624（300 CUE + 12 REVISE + 6 附加 CUE + 6 CANCEL + 300 MEASURE） |
| 最新投影票数 | 612（600 份实测签 + 12 张已撤单票） |
|  pristine 场景哈希 | `v1-4d0f2fb3`（FNV-1a；任意事件前缀都有对应 `sceneHashAt(seq)`） |

`verifyBatch(plans, returns)` 与输入顺序无关：按 `(side, markId)` 查计划，行按 returns
原序输出，打乱 600 份回传不会改变任何判定或汇总（CLI 第 3 段专门验证）。

## 中文验收窗口（web/stage.html）

零框架、原生 ESM + 内联 SVG，通过绝对路径 `/lib/stage/*` 直接导入同构模块（仅
`http.js` 使用 node 内置模块，页面不导入它）。面板对应任务的每一项摊开要求：

1. **总览 KPI**：600 / 438 / 162 / 12 撤单 / 24 改签，以及 L 218·R 220 的侧台拆分；
   筛选 chips（全部/过关/超差/撤单）带计数，搜索框可按演员姓名或编号过滤。
2. **逐项验收表**：演员、侧台、贴位编号、领标色板、计划坐标、实测坐标、独立丈量偏差
   （Δx/Δy 厘米 + 径向偏差 + 阈值）与 PASS/FAIL 判定一行一项；超差行可直接定位。
3. **错项跳回那一刻的俯视图**：点任意超差行，时间滑块自动跳到该条 MEASURE 的事件
   `seq`，右侧放大镜（loupe）显示该时刻的舞台俯视图局部与完整读数（实测例：
   `L:L-077` seq 325，Δx 0.732 / Δy 1.409 cm，径向 1.588 cm → 超差退回重贴）。
   「上一条/下一条错项」在 162 条超差内循环；另有时间滑块、播放动画、「回到最新」、
   「显示撤单」开关。
4. **舞台俯视图**：1600×1000 cm 舞台 + 两侧各 170 cm 侧台条，原点在舞台中心、+y 向
   后台；计划点按领标色绘制，实测点、偏差连线、过关/超差环、撤单幽灵点齐全；点图钉
   同样跳转到该标记对应事件时刻（密集重叠时表格行导航是精确主路径）。
5. **容错实验室**：内置样例的自动混流切分动画（与整串签名逐位一致）、16611 组全切口
   穷举、多种子 600 签混流等价，结果徽章直接显示在页面上。
6. **实时改签与四终端演练**：改签表单（侧台/编号/x/y/颜色）POST 后显示服务器回执的
   `seq + hash`；主副本先 `GET /api/history` 引导全部冻结事件再订阅 SSE，hello 的
   当前 seq 若领先本地则补拉缺口。页面内「4 终端演练」开 4 个独立副本（同样 history
   引导 + SSE），每轮 40 笔并发改签，统计从回执到 4 副本哈希全部一致的 P50/P95/P99/max
   并按 105 ms 闸门给结论；权威双核压测引导到 `npm run bench:stage`。

## 并发压测闸门（bench/stage-concurrency-bench.js）

基准脚本启动真实的 `node scripts/stage-serve.js --port=0 --no-fixture` 子进程（读取
`STAGE_SERVER_READY` 行获得端口），建立 4 个各持 SSE 连接与独立事件副本的终端；
先下发 40 条贴位（每路 20），再由 4 终端同时发起共 40 笔改签（每终端 10 笔、落在
各自标记子集），默认 3 轮共 120 个样本。

单笔延迟定义：**本终端收到 `/api/revise` 回执（含服务器 seq 与场景 hash）起，到全部
4 个副本都应用到该 seq 且 `sceneHashAt(seq)` 与回执 hash 一致为止**的墙钟耗时；
用最近秩法求 P95，闸门 `P95 < 105 ms`，不达标退出码 1。运行时打印
`/proc/self/status` 的 CPU 亲和列表，`taskset -c 0,1` 时服务端子进程继承 `0-1`
双核亲和。`--rounds=N --json=报告路径` 可调。

2026-12-09 收尾代码上的实测（Node v22.23.4，arm64 容器）：

| 环境 | 样本 | P50 | P95 | P99 | max | 结果 |
| --- | --- | --- | --- | --- | --- | --- |
| 普通多核（亲和 0-9） | 120 | 0.00 ms | 1.34 ms | 2.34 ms | 2.60 ms | `BENCH PASS`，退出 0 |
| 双核模拟（`taskset -c 0,1`，亲和 0-1） | 120 | 0.00 ms | 0.99 ms | 2.07 ms | 2.88 ms | `BENCH PASS`，退出 0 |

`test/stage-http.test.js` 中另有「四终端并发改签序列无缺口、四副本与服务器哈希全一致、
每笔回执 hash 与各终端 SSE 副本吻合」的集成测试。

## HTTP / SSE 接口（src/stage/http.js）

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/health` | 存活、当前事件数、seq、hash、服务端接收时间戳 |
| `GET /api/state?seq=N` | 纯投影俯视图（不传 seq 为最新；可回到任意时刻），含 `hash` |
| `GET /api/history` | 完整冻结事件日志 + 当前 seq/hash，供晚加入终端做副本引导 |
| `POST /api/feed` | `{route, chunk}` 单路，或 `{items:[{route,chunk}]}` 混送；可带 `flush:true`；返回解出的 events/records/errors 与 seq/hash |
| `POST /api/revise` | 结构化改签 `{side, markId, x, y, color?}`，返回 `{seq, routeSeq, hash, event}` |
| `POST /api/measure` | 结构化实测回传 `{side, markId, x, y}` |
| `POST /api/cancel` | 结构化撤单 `{side, markId}`（侧台接受中文别名） |
| `GET /api/events` | SSE：连接即发 `hello`（当前 seq/hash），每个提交事件广播 `cue`（含 seq/hash/event），15 s 心跳 |

静态资源：`/` 与 `/stage.html` 为舞台页；`/whiteboard.html`、`/index.html` 为上游
白板页；`/stage-app.js`、`/stage.css`、`/app.js`、`/styles.css` 为前端资产；
`/lib/stage/*.js` 与 `/lib/*.js` 映射到 `src/`（带目录穿越防护）；`/fixtures/*`
映射到 `fixtures/`。

## 目录与模块地图

```
src/coord.js                 上游：精确十进制 ↔ 毫厘米整数（parseCoordinate/formatCoordinate）
src/stream.js                上游：任意切点安全的流式分词器
src/ledger.js / board.js     上游：不可变落点日志 / 白板定位台
src/stage/
  protocol.js                线路编解码、中文别名、12 色领标板、FNV 字符串哈希、(side,markId) 键
  fragment-stream.js         RecordFragmentStream（尾片段待定）+ RouteMux（两路混送）
  cut.js                     mulberry32、随机/单刀切块、交织、buildMixedFeed
  equivalence.js             整串处理 vs 流式切分/混送的签名等价报告与全切口穷举
  verify.js                  1 cm  inclusive 平方判定、verifySlip/verifyBatch/汇总
  reducer.js                 foldStageEvents / reduceEvent：纯事件折叠与票状态
  scene.js                    projectScene 俯视图投影、sceneHash（v1-xxxxxxxx）、舞台几何
  markboard.js               StageMarkBoard：冻结事件日志、seq/routeSeq、喂料/消息/回放/汇总
  fixture.js                 确定性 600 签夹具构建 + loadFixtureWhole
  sse.js                     零依赖 SSE 流解析（测试与压测终端使用）
  http.js                    Node 内置 http 服务、静态资源、API、SSE 广播、/api/history
  index.js                   统一出口
scripts/serve.js             npm run demo（4173，加载夹具，舞台页 + 白板页）
scripts/stage-serve.js       npm run stage:serve（4180 / --port=0 / --no-fixture）
scripts/generate-stage-fixture.js  写出 fixtures/stage-slips-600.json 与左右路文本
scripts/stage-verify.js      任务验收 CLI（退出码 0 仅当全部一致）
bench/stage-concurrency-bench.js   4 终端并发 P95 闸门
test/stage-protocol.test.js  协议解析 / 别名 / 坐标量化 / 标色
test/stage-fragment.test.js  任意切点（负号/小数/姓名）与两路混送等价
test/stage-board.test.js     事件溯源、身份隔离、撤单顺序、600 夹具判定
test/stage-http.test.js      静态/API、history 引导、SSE、四终端并发收敛（5 项）
web/stage.html / stage.css / stage-app.js   中文舞台验收窗口（原生 ESM + SVG）
web/index.html / app.js / styles.css         上游白板演示（/whiteboard.html）
fixtures/stage-slips-600.json                600 签清单与期望判定（seed 20261209）
fixtures/stage-left.txt / stage-right.txt    左右两路原始片段文本（各 624 行记录）
fixtures/recording-4000.json                 上游白板四千段录制
```

## 收尾验证记录（2026-12-09，最终代码）

- `npm test` → **tests 68 / pass 68 / fail 0**。
- `npm run stage:verify`（默认 12 种子）→ 退出 0：切口等价 PASS、600 项与清单
  逐项一致（0 mismatch）、乱序批次 438/162、重名隔离 PASS（含同名同编号探针）、
  L/R 撤单序列顺序 PASS，结论「✅ 全部通过」。
- `npm run stage:fixture` → 退出 0，重新生成的清单数字为 600 slips
  （624 L records / 624 R records）、12 cancels、24 revises、438/162。
- `npm run bench:stage` 与 `taskset -c 0,1 npm run bench:stage` → 均退出 0，
  P95 分别 1.34 ms / 0.99 ms，远低于 105 ms 闸门，4 副本哈希一致。
- 浏览器端到端：在无 root 的 arm64 容器内用用户态解压的 Chromium 131 + Playwright
  对 `npm run demo` 跑独立无头验收脚本，**42 项检查全部通过、0 页面异常、0 控制台错误**，
  覆盖 600 行表格与 KPI、错项行跳转（seq 325）与 loupe 偏差读数、162 错项循环、
  seq 100/最新时间回放（101 → 612 图钉）、林夏双路异色、16611 穷举与多种子等价、
  SSE 改签回执与副本 hash parity、页内 4 终端演练（P95 0.20 ms、四副本收敛）、
  848 px 窄视口无横向溢出；截图与 JSON 报告保存在本机 `/tmp/ui-shots`、
  `/tmp/ui-check-result.json`（仓库外的验证痕迹，不是项目依赖）。

---

## 上游子系统：白板定位台 · Whiteboard Cell Bench

坐标以文本片段逐段传入。只有被分隔符（空格、逗号、分号、换行）或显式回车确认的
**完整**位置才会写入历史；到达输入末尾的残片永远保持待定。舞台子系统的坐标精确性、
流式分词与「整串 vs 切块等价」保证都建立在这一层之上。

```bash
npm run bench     # 单核确认吞吐（4000 段流，中位数约 1.7M 次/秒）
npm run demo      # 同一 4173 服务；白板页位于 http://127.0.0.1:4173/whiteboard.html
```

### 关键保证

| 要求 | 实现 |
| --- | --- |
| 2.5 → 2.05 断在小数点后，历史只出现完整位置 | `CoordinateStream` 保留未终止的尾片段；`push` 只在分隔符处确认，`end()` 丢弃尾部 |
| 坐标误差 ≤ 0.001 格 | 解析直接走十进制文本，量化到毫格整数（1 格 = 1000 毫格），半数远离零取整，误差 ≤ 0.0005 格 |
| 负零与零不多留一点 | 任何取整为 0 的值都归一为整数 `+0`；`formatCoordinate` 不会输出 `-0` |
| 短切口重放顺序与整段提交相同 | `PositionLedger.replay(from, to)` 读取与逐次提交同一个数组，按 `seq` 顺序切片 |
| 单核每秒确认 10000 次 | `npm run bench` 在 4000 段流上测得中位数约 1.7M 次/秒 |

### 结构

- `src/coord.js` — 精确十进制 → 毫格整数解析与格式化（支持指数、前导 `.`、`+`）
- `src/stream.js` — 任意切点都安全的流式分词器
- `src/ledger.js` — 不可变确认落点日志，切片回看
- `src/board.js` — 定位台：落标记、试演移动、逐次回看
- `fixtures/recording-4000.json` — 四千段录制，分 7 片传入，切点都落在数字内部
  （首片断在 `-0.|75`，其余含 `1.|234`、`-2.|5e-`、`33|.25`、`5e-|1`）
- `web/index.html`、`web/app.js`、`web/styles.css` — 浏览器演示（定位台、试演、回看窗口）
- `bench/confirm-bench.js` — 吞吐基准

### 演示页操作

输入框按一次一个 chunk 喂入新的字符；末尾无分隔符的片段显示为「待定」。
点「确认待定」或按 Enter 才把它写入历史。「试演移动」只移动虚线标记，点「提交落点」
才进入历史。回看窗口按 `起点 + 段数` 切片，顺序与整段提交一致。
