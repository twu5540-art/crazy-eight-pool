# 《疯癫中八台球》迭代变更与机制记录（CHANGELOG）

> 本文档按版本轮次持续记录所有玩法规则、物理参数、卡牌数值、UI 手感调整与重要 Bug 根因修复，便于后续 M2/M3 与阶段二迭代回溯。

---

## M2 — Node.js + WebSocket 单点权威好友开房 1v1 联机版

### 联机服务端与同步架构（`src/server/`、`src/client/net/ws-transport.js`）
- **单端口权威服务（`src/server/index.js`、`room-manager.js`、`protocol.js`）**：
  - 单端口同时托管生产前端 `dist/`、`/ws` WebSocket 联机服务与 `/health` 健康探活，内置 25 秒 RFC6455 心跳保活（适配 Cloudflare Quick Tunnel / Render / Fly.io）。
  - 6 位防混淆房间码（剔除 `0/O/1/I`）与 `?room=XXXXXX` 一键邀请链接（支持直接粘贴完整链接自动提取房间码）。
  - 服务端 60Hz 懒启动确定性物理循环（空闲房间 0% CPU），正常行进按 **25Hz** 推送含 3D 角速度 `(wx, wy, wz)` 的紧凑物理帧，客户端通过 **50ms 插值缓冲 + 单帧 `>90px` 传送防拉扯 Snap** 实现 60–144 FPS 丝滑 3D 滚球同步。
  - **服务端驱动的双端 Hit-Stop 时停同步**：共享 `HITSTOP_DURATIONS` / `computeHitstopSeconds`，出牌/暗谋/黑 8 护盾/金球触发时服务端立即推送精确冻结帧全量状态并挂起对应 60Hz 时停 Tick，双端零瞬移同步演出且永不因单方切后台卡死。
  - **严格视角隔离与隐私脱敏**：所有广播快照逐座经 `redactStateForViewer` 脱敏，双方绝不拿到对手手牌、暗谋真身与盲盒身份。
  - **12Hz 实时好友观瞄 + 快捷互动表情**：节流转发对手实时球杆角度、锁线状态与拉杆蓄力；内置 5 个快捷互动气泡（服务端 1.4s 冷却防刷屏）。
  - **断线重连保活 & 交替先手再来一局**：会话凭证按标签页存 `sessionStorage`（兼容同浏览器双开自测 + `F5` 秒重连恢复完整手牌与局态）；对局中断线保留 **120 秒** 重连窗口（绝不用 AI 代打），满 **30 秒** 解锁在线方手动「判定对手逃跑获胜」；终局双方确认「再来一局（Rematch）」后自动 **交替开球先手**。

### 引擎加固与隐藏 Bug 修复（`src/engine/`、`src/client/main.js`、`vite.config.js`）
- **修复盲盒赌局联机脱敏误判赛点**：在 `redactStateForViewer` 新增公开聚合字段 `remainingOwnCount` 与 `eightBallPocketed`（不泄露任何单球真身），`isMatchPoint` / `getCardPlayBlockReason` 兼容读取，避免联机盲盒期间误把双方判成黑 8 赛点并错锁卡牌。
- **彻底移除 `main.js` 对 `latestRaw` 的隐式依赖**：全部 UI 校验与操作判定统一基于脱敏后的 `latestView`。
- **引擎网络输入防线与扩展**：`engine.js` 新增 `Number.isFinite` 坐标/角度校验、`createGame` 可选 `startingSide`（用于交替开球）以及 `forfeitGame` 统一认输/判负入口；`vite.config.js` 代理目标由 `localhost` 修正为 `127.0.0.1` 防 Windows IPv4/IPv6 解析错配。

### 部署配置与自动化测试（`deploy/`、`tests/server.test.js`）
- 新增免费联机指南与云部署配置：`deploy/ONLINE_GUIDE.md`（本机一键启服 + Cloudflare Quick Tunnel 零成本公网开黑）、`deploy/render.yaml`、`deploy/Dockerfile`、`deploy/fly.toml`。
- 新增双客户端端到端联机集成测试 `tests/server.test.js`（4 大集成场景全绿），引擎单测扩展至 **14/14** 全绿。

---

## M1.7 — 财神金球渲染崩溃根治 & 胆小黑 8 残局防拖时间

### 机制与平衡改动
- **【胆小黑 8】（`timid_eight`）优化**：
  - 持续时长从 **3 轮** 调整为 **2 轮**（`CONST.TIMID_EIGHT_ROUNDS = 2`），保留中局防误进和单方落后拖节奏的喜剧张力，不再锁死对手 3 整轮。
  - 新增 **双赛点失效规则**（`isBothMatchPoint` / `checkTimidEightAutoClear`）：当双方均已清完己方彩球、同处黑 8 赛点时，禁止打出【胆小黑 8】（提示 `双方均在黑8赛点`）；若场上原本激活着【胆小黑 8】，一旦进入双赛点瞬间立即自动解除并播报。
  - AI 同步优化：AI 自己已清台处于黑 8 赛点时不再自残打出【胆小黑 8】。

### Bug 修复
- **根治财神金球（及所有动态刷球卡）导致画面假死、击球方向锁死与重开无效**：
  - **根因**：出牌动画队列启用了 `freezeSim: true`（1.25 秒时停），期间 `renderer.update()` 跳过 `ball3D.update()`，而渲染帧先调用了 `ball3D.getQuat(ball)` 为新生成的金球注册了 `quats` 却未初始化 `prevPos`。1.25 秒后时停解除，静止新球进入 `ball3D.update()` 位移兜底分支读取 `prevPos.get(b.id).x` 抛出未捕获 `TypeError`，直接终止了整个 `requestAnimationFrame(loop)` 主循环，导致画布画面永久停格（看似方向被锁、点重开台面不变）。
  - **修复**：在 `src/client/render/ball-3d.js` 的 `getQuat()` 与 `update()` 中双端保障 `quats` 和 `prevPos` 同步初始化并做空值保护，同时根治 `gold_ball`、`airdrop_balls`、`roulette_coin`、`secret_matryoshka`、`loan_shark` 全部动态刷球场景。
  - **回归测试**：在 `tests/engine.test.js` 新增用例 #11（胆小黑 8 双赛点自动解除与禁打）与 #12（`Ball3DTracker` 时停先渲染后更新动态球零崩溃）。

---

## M1.6 — Han (2005) 严格右手系 3D 刚体自旋物理 & 四元数 3D 真滚球渲染

### 物理引擎跃迁（`src/engine/physics.js`, `engine.js`, `constants.js`）
- 废弃旧版手调 2D `spinFollow / spinSide` 近似模型，完整移植论文 **Han (2005)《Dynamics in Carom and Three Cushion Billiards》** 严格右手系 3D 刚体滑动/纯滚物理：
  - 所有球体维护 3D 角速度 `(wx, wy, wz)`（右手坐标系：`X = x` 右，`Y = -y` 上，`Z` 垂直出桌）。
  - 滑行接触点摩擦 `v_c = (Vx - R·wy, Vy + R·wx)`，按实心球惯量 `dwx = +(2.5/R)·ay`、`dwy = -(2.5/R)·ax` 耦合演化，加速度限幅 `≤ (2/7)|v_c|` 锁死纯滚零震荡。
  - **修复扎杆弧线拐弯方向反向 Bug**：严格遵循真实物理与 QQ 桌球手感——**右塞 + 抬杆向右拐（画布 `+y`），左塞 + 抬杆向左拐（画布 `-y`）**。
  - **库边加塞调校**：`SIDE_CUSHION_FACTOR = 0.24`、`TIP_SIDE_GAIN = 2.2`，吃库折射约 `32°–40°` 清晰干脆且不出现穿墙回旋镖。
  - 完整保留所有街机卡牌非牛顿机制（高架凌空、黑洞吸附、大铁锹首撞冲击扇形、胆小黑 8 避袋、防对袋狙击安全偏折喷射）。

### 3D 滚球视觉与工程修复（`src/client/render/ball-3d.js`, `vite.config.js`）
- 新增原生 Canvas 2D **四元数 3D 真滚球渲染器（`ball-3d.js`）**：
  - 白球改为 **6 红点职业母球**（大铁锹变金点，保龄球带三指孔），高/低/塞/扎杆自旋肉眼清晰可见；
  - 彩球与黑 8 配备双极投影翻转球号，花色球采用双白色球冠精确绘制立体滚动条纹带，顶灯光泽层覆盖于滚动贴图之上。
- 修复 Windows 下 Vite 因 `root: 'src/client'` 导致跨目录 `src/engine/` 缓存不刷新的问题：补充 `server.fs.allow` 与 `watch: { usePolling: true, interval: 250 }`。

---

## M1.5 — QQ 锁线精修、开球自由区、时停演出（Hit-Stop）与手感/平衡大调

### 操控与桌面手感
- **锁线精确距离**：记录左键锁线瞬间鼠标与白球的精确距离 `lockedDist`，锁线后虚线与四点幽灵球长度完全不动；锁线提示条置顶边框中线，永不遮挡球杆。
- **开球自由区（Break Kitchen）**：首回合改为开球线左侧 25% 绿色高亮区内自由摆球（支持一键「使用默认开球位」）。
- **收紧袋口与降速厚重毛呢**：角袋 `18.5` / 中袋 `17.5` / 地洞 `17.5`；最高杆力降至 `33.5`，台呢阻力 `FRICTION_MUL = 0.9885` / `FRICTION_LIN = 0.020`，整体球速更从容易读。

### 演出与 HUD 升级
- **时停冻结（Hit-Stop）与先字后效**：出牌中央大字（`1.25s`）期间冻结激光/雪球/油漆触发，大字褪去瞬间才释放特效；球局行进中触发暗谋或黑 8 护盾时冻结全场物理并保留全部动量（`1.4s`），播完无缝续跑。
- **HUD 可读性强化**：放大顶部阵营花色铭牌与醒目大号法力水晶槽；右下角独立专属 QQ 桌球控制台（加塞白球 + 弧形力度槽 + 抬杆角度扇形），杜绝裁切；桌面新增复古铜质包角护板。

### 卡牌与 AI 调优
- **【财神金球】（`gold_ball`）防贴袋白嫖重做**：费用降至 **1 费**，强制新增 **袋口禁放红圈（距所有袋口/地洞 `≥145px`）** 与 **白球禁区（`≥180px`）**，允许贴库中段；进袋奖励平衡为 `+3💎 +2🃏 + 返还出杆权`。
- **AI 提准**：瞄准误差收紧至 `±0.7°–1.5°`，力度公式适配新毛呢速度，大铁锹自动优先轰击密集群球。

---

## M1 — 纯引擎解耦底座、QQ 桌球操控、复古客户端 UI 与 26 卡重做（基线版）

- 建立独立工程目录 `crazy-eight-pool/` 与 `.gitignore`、项目规则 `AGENTS.md`、设计蓝图 `docs/DESIGN.md`、技术计划 `docs/PLAN.md`。
- 完成 100% 纯 JS 无头确定性引擎 `src/engine/`（固定步长 `FIXED_DT = 1/60`、可注入 `Mulberry32` PRNG、视角脱敏 `redact.js`、零作弊单步 AI `ai.js`）。
- 落地核心中八规则升级：开球定花色（Open Table）、黑 8 未解封护盾（防技能误杀）、贪刀过热放宽（1–2 杆免费，第 3 杆 `+1费`，第 4 杆起 `+1费+1牌`）、全场上限提至 `45` 球、实体机关耐久制（高架 3 球/地洞 2 球 + 坍塌级联清理 `cleanupOrphanedLinks`）、传送球袋与临时焊袋防对称狙击安全偏折喷射（`computeSafeEjectVector`）。
- 重做 7 张问题卡（万宁大铁锹首撞点扇形、套娃诅咒转 2 费暗谋、空投球雨 5 费 5 球、财神金球、叫袋梭哈 2 费、传送球袋、临时焊袋）与全套极简图标化卡牌 UI、Web Audio 程序化音效。
- 建成 `tests/engine.test.js` 单元测试与 `tools/balance-sim.js` 自动平衡压测模拟器。
