# 《疯癫中八台球》阶段一技术架构与三里程碑实施计划

## Goal Description

将工作区现有单页原型 [rigged_billiards_v2](file:///c:/Users/23348/OneDrive/Desktop/Antigravity/games/rigged_billiards_v2) 全面重构并升级为一个**工程化、引擎渲染彻底解耦、具备正经客户端质感、支持单人 AI 与好友线上开房联机**的卡牌台球小游戏（新建干净工程目录 `crazy-eight-pool/`，完整保留原 `rigged_billiards_v2/` 作为对照参考，绝不破坏旧原型）。

按已敲定节奏，阶段一严格分为 **3 个独立可玩里程碑**：
- **M1（核心重构与手感版）**：搭建工程与 Git 仓库 → 抽离 100% 纯 JS 确定性游戏引擎（含纯 2D 加塞/扎杆弧线物理）→ 实现 QQ 桌球式无吸附瞄准、右下角全套加塞/抬杆角度/往复弧形力度槽 → 打造复古台球厅全屏客户端 UI 与演出队列 → 重做黑 8 护盾/开球定花色/贪刀过热/26 张老卡（含传送袋与焊袋防对袋狙击修复）→ 交付自动卡组平衡模拟脚本。*(M1 结束后暂停，由你实测手感并微调)*
- **M2（线上好友开房联机版）**：搭建 Node.js + `ws` 单点权威联机服务 → 房间号开房/加入、私密视角脱敏、实时对手瞄准广播、30Hz 服务端物理帧 + 客户端插值、断线重连与一键再来一局 → 配备 Cloudflare 临时公网穿透脚本与 Render/Fly.io 免费部署配置。*(M2 结束后暂停，验证联机体验)*
- **M3（卡池扩充与平衡压测版）**：扩充 8–10 张填平 1 费/6 费断档的物理爽感新牌 → 完善 AI 对新牌的合理使用 → 运行自动平衡模拟器千局压测并迭代调参。

---

## User Review Required

> [!IMPORTANT]
> **开源方案选型与自研边界说明（已检索 GitHub 与社区成熟方案）**
> 1. **网络层选用成熟开源库 `ws` (`websockets/ws`)，不引入重型框架 `Colyseus`**：
>    - 检索对比了 `colyseus/colyseus`、`socketio/socket.io` 与 `websockets/ws`。`Colyseus` 强绑定 `@colyseus/schema` 装饰器类体系，会破坏“纯 JS 引擎一份代码同时跑浏览器本地与 Node 服务端”的轻量架构；而 `ws` 极轻量、零魔法、可与静态资源共用单一 HTTP 端口（天然适配免费云平台和 Cloudflare Tunnel），未来迁往 Electron/Steam 房主托管也无需重写协议层。
> 2. **物理层保留并升级自研固定步长 2D 圆-库边引擎，不替换为 `Matter.js` / `Planck.js`**：
>    - 检索对比了 `liabru/matter-js`、`piqnt/planck.js` 等通用刚体库。通用刚体引擎包含复杂内部缓存与循环引用，难以做轻量 JSON 快照与确定性跨端同步，且与本项目大量“非牛顿街机机制”（高架凌空免碰撞、黑洞漩涡切向阻尼、胆小黑8避袋转向、大铁锹首撞冲击扇形、缩地动态边界、保龄球免疫普通袋口）高度冲突。现有原型圆-圆动量解算手感良好，升级为固定步长 `FIXED_DT = 1/60` + 可注入 PRNG + AABB 预剔除即可达到工业级稳态。
> 3. **前端构建选用 `Vite` + 原生 Canvas 2D**：零重型框架拖累，Canvas 2D 足以精细绘制实木边框、顶灯渐晕台呢、高光 3D 球体与流畅粒子，打包产物极小、秒开。

> [!WARNING]
> **红队自审（Red-Team Review）发现并已提前修正的 7 项硬伤**
> 1. **Windows PowerShell 脚本执行策略限制**：实测本机 PowerShell 禁止直接执行 `npm.ps1`（报错 `PSSecurityException`）。所有脚本与命令统一使用 `npm.cmd` / `npx.cmd` 或 `node` 执行，避免构建中断。
> 2. **开球未定花色（Open Table）导致手牌死锁**：若起手全抽到阵营依赖卡（如油漆炸弹/暴食膨胀/移花接木），前两回合可能无牌可下。计划已将起手保底升级为「必含 1 张开局可用暗谋（非移花接木）+ 1 张 0–3 费非阵营锁定卡」。
> 3. **大铁锹（Big Shovel）撞后速度突变导致扇形方向歪斜**：若在弹性碰撞解算后再取白球速度方向，白球已反弹偏移。引擎必须在**首撞解算前**缓存入射单位向量 `(inUx, inUy)` 与入射速度，以撞击点沿入射方向一次性展开宽幅冲击扇形并置位 `shovelTriggered = true` 防止子步重复触发。
> 4. **黑 8 未解封护盾在“单方赛点”下的判定歧义**：明确为**按当前出杆方是否清完己球判定**——己方已清台则黑 8 对自己解封（进则胜、伴犯规进则负）；对手未清台时误进黑 8 触发护盾弹回桌心 + 犯规送自由球，绝不冤死。
> 5. **地洞耐久归零坍塌导致高架桥/传送门悬空引用**：在 `physics.js` 封装 `cleanupOrphanedLinks()`，任意地洞吞满 2 球填平瞬间自动拆除指向它的高架或传送门并派发事件，杜绝空指针崩溃。
> 6. **传送球袋 / 临时焊袋“沿桌心直线狙击对面袋口”的对称几何 Bug**：原原型将喷射/弹回向量硬写为 `TABLE_CX - pocket.x` 且 1.4 倍超速，因球桌中心对称导致中上袋直轰中下袋、左上袋直轰右下袋，完全违背阻碍进球本意。统一封装 `computeSafeEjectVector(pocket, allPockets, rng, opts)`，自动扫描并避开所有袋口/地洞 ±15° 危险扇区，并将传送速度降为可控中速（`9~14`）、焊袋弹回降为（`6.5~10.5`）。
> 7. **联机高频物理广播抖动与带宽风险**：服务端 `60Hz` 跑确定性物理，按 `25Hz` 发送紧凑坐标快照（`[id, x10, y10, flags]`）+ 即时语义事件；客户端通过 50ms 插值缓冲做 60–144 FPS 平滑渲染，并内置 F12 视角脱敏（客户端绝不接收对手手牌、对手暗谋和盲盒真身）。

---

## Architecture Overview

```mermaid
flowchart TD
    subgraph Shared["packages/engine (100% 纯 JS · 零 DOM/Audio 依赖)"]
        E_Const["constants.js & cards-registry.js"]
        E_RNG["prng.js (可注入种子 Mulberry32)"]
        E_Phys["physics.js (固定步长 1/60 + AABB 剔除)"]
        E_Rules["engine.js (状态机/规则/开球/护盾/耐久)"]
        E_AI["ai.js (无作弊评估器)"]
        E_View["redact.js (玩家视角私密信息脱敏)"]
    end

    subgraph Client["apps/client (Vite + Canvas2D + 客户端风 UI)"]
        C_UI["Lobby / Table HUD / 极简卡牌 / 快捷气泡"]
        C_Input["QQ 桌球操控 (四点幽灵球 + 往复弧形力度槽)"]
        C_Queue["PresentationQueue (出牌/暗谋逐条演出队列)"]
        C_Render["table-renderer.js (实木台呢/粒子/插值渲染)"]
        C_Audio["sfx.js (Web Audio 合成音效)"]
        C_Net["transport.js (LocalTransport / WsTransport)"]
    end

    subgraph Server["apps/server (Node.js + ws 单点权威)"]
        S_HTTP["HTTP 静态托管 + 健康检查"]
        S_Room["RoomManager (6位房间码/重连Token/Rematch)"]
        S_Tick["Authoritative Loop (60Hz物理 + 25Hz快照广播)"]
    end

    subgraph Tools["tools/balance-sim (无头压测脚本)"]
        T_Sim["simulate.js (2000局发牌曲线 + 200局AI对局报告)"]
    end

    C_Net -->|"单机/本地双人"| Shared
    C_Net <-->|"WebSocket 线上开房"| S_Room
    S_Room --> S_Tick
    S_Tick --> Shared
    T_Sim --> Shared
```

### 核心解耦契约（本地与联机统一抽象）
无论是本地人机、本地双人还是线上 WebSocket 联机，前端 UI 层只面对同一个 `GameTransport` 接口：
- **输入指令（Commands）**：`play_card(handIndex, payload)`、`place_cue(x, y)`、`shoot(angle, power, spinX, spinY, elevation)`、`end_turn()`、`aim_preview(angle, locked, power, spinX, spinY, elevation)`、`send_emote(id)`、`request_rematch()`。
- **输出流（Snapshots + Domain Events）**：
  - `stateView`：经 `redactStateForViewer(state, viewerSide)` 脱敏后的只读状态；
  - `events[]`：结构化领域事件（如 `{ type: 'card_played', side, cardId, bannerText }`、`{ type: 'secret_triggered', ... }`、`{ type: 'shovel_blast', x, y, ux, uy }`、`{ type: 'ball_clack', intensity }`、`{ type: 'eight_shield_bounce', x, y }`），前端 `PresentationQueue` 与 `SFX` 消费事件播动画和音效，引擎本身**不碰任何 `window`/`document`/`AudioContext`**。

---

## Proposed Changes

### 0. 仓库初始化与工程骨架（M1 前置）

#### [NEW] `.gitignore`
在工作区根目录 `c:\Users\23348\OneDrive\Desktop\Antigravity\games\.gitignore` 率先建立忽略规则（遵循 Git 存档规范：先 `.gitignore` 再 `git init`），排除 `node_modules/`、`dist/`、`.env`、`*.log`、临时模拟输出报告等。

#### [NEW] `crazy-eight-pool/docs/DESIGN.md`
将已确认的产品设计蓝图同步落盘至项目内便于持续维护。

#### [NEW] `crazy-eight-pool/package.json`
配置 npm workspaces 或轻量单根脚本（ES Modules `"type": "module"`）：
- `dev:client`：启动 Vite 前端开发服务；
- `dev:server`：启动 Node.js + `ws` 权威联机服务；
- `build`：构建前端生产包并由服务端统一托管；
- `start`：生产模式单端口同时提供游戏页面 + WebSocket 联机；
- `test`：使用 Node 24 原生 `node --test` 运行纯引擎单元测试；
- `sim:balance`：运行自动卡组平衡模拟脚本；
- `tunnel`：启动 Cloudflare Quick Tunnel 便捷脚本说明/调用。

---

### 1. Milestone 1（M1）— 纯 JS 引擎 + QQ 桌球手感 + 复古客户端 UI + 26 卡重做 + 平衡模拟

#### [NEW] `crazy-eight-pool/src/engine/`（100% 纯 JS，Node & Browser 共用）
- `prng.js`：确定性 `Mulberry32` 随机数生成器（状态可序列化，支持同种子复现 Bug 与压测）。
- `constants.js`：桌面尺寸（`1040×560` 逻辑坐标）、物理常量（`FIXED_DT = 1/60`、`MAX_ON_TABLE_BALLS = 45`）、黑 8 护盾/过热/耐久常量、桌面机关可插拔结构定义（为阶段二随机事件预留 `tableModifiers[]` 接口）。
- `cards.js`：26 张老卡的数据定义（含**极简符号化短文案 `shortDesc`** + 详细说明 `fullDesc` + 图标 + 阵营依赖标记 `requiresFaction`），完整落地 6 张卡重做与耐久制：
  - **万宁大铁锹（4费）**：首撞点沿入射方向展开宽幅冲击扇形；
  - **套娃诅咒（2费暗谋）**：对手进己球触发，桌心爆 2 颗敌球；
  - **空投球雨（5费）**：桌心空投 5 颗敌方★球；
  - **财神金球（1费）**：在远离所有袋口/地洞（`≥145px`）与白球（`≥180px`）的空位（可贴库中段）生成中立金球（`type: 'gold_ball'`），合法目标不计清台，进袋立刻 `+3💎 +2🃏` 并返还出杆权；
  - **叫袋梭哈（2费）**：命中 `+4💎 +2🃏`，落空送对手 `+2💎 +1🃏`；
  - **实体机关耐久制与全局效果**：高架桥 `usesLeft: 3`（全场上限 2 条）、地洞 `usesLeft: 2`（全场上限 4 个）；缩地/传送门统一 `roundsLeft: 3`；胆小黑 8 为 `roundsLeft: 2` 且双方均入黑 8 赛点时自动解除并禁打。
- `physics.js`：
  - 固定步长 `stepPhysicsTick(state, events)`（取消 `dtSec` 依赖与 `performance.now()`）；
  - **Han (2005) 严格右手系 3D 刚体滑动/滚动自旋模型**（所有球体维护角速度 `(wx, wy, wz)`，不含 Z 轴跳球）：
    - 滑行期按台呢接触点相对滑速 `v_c = (Vx - R·wy, Vy + R·wx)` 施加精确球体惯量力矩并锁死纯滚零震荡；自然还原高杆跟进、低杆缩拉与抬杆扎杆大弧线（右塞向右拐、左塞向左拐）；
    - 左右塞 `wz` 撞库边产生清晰切向加塞折射（`SIDE_CUSHION_FACTOR = 0.24`，约 32°–40°）并按 `0.55` 衰减；
    - 配套客户端 `src/client/render/ball-3d.js` 四元数 3D 真滚球投影渲染（6 点职业母球、双面翻转球号、立体滚动花色带）。
  - 球-球碰撞循环加入 AABB 快速剔除，45 球场景单步 `< 0.4ms`；
  - 封装 `computeSafeEjectVector(pocket, allPockets, rng, opts)` 彻底修复传送球袋、临时焊袋、超大球弹袋“直指对面袋口”的对称狙击问题；
  - 实现首撞前缓存入射向量的**大铁锹冲击扇形**、**黑 8 未解封护盾弹回置点**、**中立金球进袋结算**、**地洞/高架耐久扣减与 `cleanupOrphanedLinks()`**。
- `engine.js`：
  - 核心状态机 `createGame(options)`、`applyCommand(state, cmd)`、`stepSimulation(state, maxTicks)`；
  - 完整实现 **开球定花色（Open Table）**、**黑 8 按出杆方判定解封/封印**、**第 3 杆起轻度贪刀过热（第 3 杆 `+1费`，第 4 杆起 `+1费+1牌`）**、**起始手牌防 Open Table 卡手保底**。
- `redact.js`：`redactStateForViewer(state, viewerSide)`，严格隐藏对手手牌、对手暗谋、盲盒真身（同时保留本地人机测试开关用于开发调试）。
- `ai.js`：升级无作弊 AI，适配 Open Table、中立财神金球抢夺、新大铁锹撞点评估、新过热阈值，并逐条产出单步决策供前端按演出队列播报。

#### [NEW] `crazy-eight-pool/src/client/`（全屏游戏客户端 + QQ 桌球手感）
- `index.html` & `styles/theme.css`：
  - **全屏无滚动条客户端布局**：启动大厅界面（单人 vs AI / 好友线上开房 / 加入房间 / 本地双人 / 卡池图鉴 / 台呢切换：复古酒红 vs 经典祖母绿）；
  - **复古台球厅 × 炉石牌桌 HUD**：紧凑顶部对阵铭牌（含花色动态标识、剩余彩球进度、法力水晶条、连杆过热提示）、左右紧凑暗谋徽章槽、底部悬浮实体感手牌栏（大图标 + 1 行极简符号短语 + 悬停放大完整提示气泡）、可折叠悬浮战报抽屉。
- `input/qq-controls.js`：
  - 鼠标指针渲染为 **1:1 白球尺寸经典四点幽灵球** + 细腻点状虚线连接白球（**无碰撞吸附、无撞后预测线、无库边反射线、无弧线预测线**）；
  - 右下角完整还原 QQ 桌球操控组：**白球击球点加塞盘（点击/拖拽设定高/低杆与左右塞）+ 绿色抬杆角度扇形（`0°–70°` 扎杆弧线）+ 紧贴白球的弧形往复力度槽（含 `MAX` 刻度）**，每杆出杆后加塞点与角度自动归零；
  - 左键点击 1 次锁定方向并启动往复力度槽（单程 ~1.2s，台面球杆同步回拉）；再次左键/空格出杆；右键/`Esc` 取消锁线；支持 `←/→`、`Z/X` 角度微调。
- `render/table-renderer.js` & `render/ball-3d.js`：
  - 程序化精绘胡桃木/枫木纹理边框、金属包角护板、顶灯聚光暗角台呢（含开球自由区高亮与财神金球禁袋红圈）；
  - `ball-3d.js` 使用四元数根据 `(wx, wy, wz)` 实时渲染 3D 真滚动球面（6 点职业母球、双面球号透视翻转、立体球冠花色条）；
  - 黑 8 封印金色护盾光环 vs 赛点脉冲绝杀光效；中立财神金球高光特效；高架桥/地洞剩余耐久数字徽章；大铁锹首撞瞬间金色扇形冲击波特效。
- `fx/presentation-queue.js` & `audio/sfx.js`：
  - 集中管理出牌、暗谋触发、定花色、黑 8 护盾弹回等中央大字演出横幅（`1.25s–1.45s`），支持 `freezeSim: true` **时停冻结（Hit-Stop）**：出牌大字褪去后才释放激光/雪球/油漆特效，行进中触发暗谋或黑 8 护盾时冻结全场动量播报后再无缝恢复；本地 AI 严格等待演出队列清空后再执行下一张牌；
  - 升级 Web Audio 程序化台球撞击清脆声、库边闷响、落袋滚落声、金球清脆铃音、暗谋警报与出牌翻牌音效。
- `net/local-transport.js`：封装本地单机/同屏双人驱动器，与 M2 的 WebSocket 驱动器共享完全一致的 UI 订阅接口。

#### [NEW] `crazy-eight-pool/tools/balance-sim.js`（自动卡组平衡检测小程序）
- 无头纯 Node.js CLI 工具：
  - 跑 **2,000 局发牌与前 5 回合曲线模拟**：统计连卡 2/3 回合概率、1–3 回合平均废费率、Open Table 首回合可用牌率；
  - 跑 **200 局完整 AI vs AI 纯引擎快进对局**：统计平均总回合数、最大场上球数、单卡打出频次与胜率、黑 8 护盾触发次数、异常死锁检测（0 报错）。

#### [NEW] `crazy-eight-pool/tests/engine.test.js`
- 使用 Node 24 内置测试框架覆盖所有核心规则与红队边界用例（开球定花色、黑 8 单方赛点护盾、大铁锹首撞入射角扇形、中立金球、套娃暗谋、地洞坍塌级联清理、贪刀第 3/4 杆过热、视角脱敏不泄密）。

---

### 2. Milestone 2（M2）— Node.js + WebSocket 单点权威好友开房联机（已完成）

#### [NEW] `crazy-eight-pool/src/server/`
- `protocol.js`：前后端共享协议辅助（房间码校验与链接提取、昵称清理、25Hz 含 3D 自旋角速度 `[id, x10, y10, wx100, wy100, wz100, flags]` 紧凑帧编解码）。
- `index.js`：单一 HTTP + WebSocket（`ws`）服务入口，开发态配合 Vite 代理（`127.0.0.1:3000`），生产态直接托管 `dist/` 静态资源并处理 `/ws` 连接、25s 心跳保活与 `/health` 探活。
- `room-manager.js`：
  - 生成易读 6 位房间码（剔除 `0/O/1/I` 等易混字符）与一键邀请 URL（`?room=XXXXXX`）；
  - 玩家昵称、准备状态自动开局、双方同意「再来一局（Rematch，交替开球先手）」、断线重连 Token（120 秒保活重连不丢局 + 30 秒解锁在线方手动判胜，绝不 AI 代打）；
  - 服务端「瞬间预演录像带（Replay Tape）」零抖动同步架构：2–6ms 权威算完整杆物理并打包 30Hz 增量关键帧 + 精确 Tick 事件 + 逐座脱敏结构补丁一次性下发，双端本地 60–144 FPS 丝滑回放 + 精确帧 Hit-Stop 时停 + 12Hz 平滑观瞄插值；
  - 配备 `deploy/GCP_GUIDE.md`（谷歌云 Compute Engine Linux VM Docker/Node 一键部署指南）与 `deploy/ONLINE_GUIDE.md`。
- `crazy-eight-pool/src/client/net/ws-transport.js`：WebSocket 客户端适配层，含 50ms 球体位置与 3D 角速度插值缓冲（传送 `>90px` 自动 Snap）、`sessionStorage` 防双开串号自动重连与大厅房间 UI 联动。
- `crazy-eight-pool/deploy/`：
  - `render.yaml`（Render 一键免费部署配置）；
  - `Dockerfile` & `fly.toml`（Fly.io / VPS 通用部署配置）；
  - `ONLINE_GUIDE.md`（本机一键启服 + `cloudflared` 零成本临时公网链接操作指南）。

---

### 3. Milestone 3（M3）— 扩充 12 张脑洞新牌 + 半色球 3D 修复 + 大司马表情 + 平衡压测（已完成）

#### [MODIFY] `crazy-eight-pool/src/engine/`、`src/server/`、`src/client/`、`tests/` & `tools/balance-sim.js`
- 新增 **12 张**覆盖 1/2/3/4/5/6/10 费的物理爽感与玩梗新牌（卡池 26→38 种 / 76 张，全费率 0–10 费零空档，【高架快车道】4→3 费，全池牌面文案精简至极简一眼懂风格）；
- 补齐 AI 零作弊出牌策略、联机 25Hz 紧凑帧同步（扩展 `pc` 影分身幻影白球与 `gw` 地爆天星倒计时）与盲盒防泄密保护；
- 彻底根治 `ball-3d.js` 半色球背面球冠跨赤道包裹原点变全白 Bug（重构为精确半球-球冠几何投影 `computeSphericalCapPolygon`，并将白色极冠半角由 `0.98 rad` 优化为 `0.90 rad`），补齐 300+ 球面姿态穷举单测；
- 升级联机快捷互动表情为 8 条大司马语录风双列弹窗；
- 顺手根治平衡压测揪出的 **M1/M2 潜伏软锁 Bug**（未出杆前释放暴走雪球/仙气/大地震/地爆天星触发黑 8 护盾后无法点结束回合），并在 `balance-sim.js` 中显式拆分「软锁中断」与「真超时」指标。

---

### 4. Milestone 4（M4）— 万宁爽快化改版：单张 44 卡池、9 卡重做、6 张冲击新牌与逐张大乐透（已完成）

#### [MODIFY] `crazy-eight-pool/src/engine/`、`src/server/`、`src/client/`、`tests/` & `tools/balance-sim.js`
- 落地全局节奏调整：单张不重复 44 卡牌库、起始 4 费、落后 ≥3 球触发「逆风补偿 +1费+1牌」；
- 完成 9 张老牌重做（2 回合冰雪大世界、良子大胃袋改名、影分身存活白送追加杆、白球 3 折细激光、6 费大铁锹拍碎≤3己球+超强轰飞、8 费金盆洗手、手动放弹珠柱 110px 禁袋圈、缩地成寸与斯诺克互斥、炉石式逐张翻牌大乐透 `simMode: 'lottery'`）；
- 新增 6 张新牌（丁俊晖的主场、龙卷风过境、雪崩三连、台球加农炮、抄作业、定身术），同步升级多雪球/龙卷风/幻影击球体联机录像带协议（大乐透支持 `maxTicks = 4500`）与零作弊 AI；
- 引擎单测扩充至 `24/24`、联机集成测试扩充至 `5/5`、60 局 AI 压测达成 `48.3% vs 51.7%` 胜率与 `0` 崩溃/`0` 软锁/`0` 超时。

---

## Verification Plan

### Automated Tests（轻量脚本与引擎单测优先）
1. **引擎规则与红队边界单元测试**（M1 / M2 / M3 每轮执行）：
   ```powershell
   node --test crazy-eight-pool/tests/engine.test.js
   ```
   验证项：开球定花色流程、Open Table 卡牌禁用与起手保底、高/低杆跟进与倒拉位移、左右塞吃库反射角偏移、抬杆扎杆弧线拐弯方向、传送球袋与临时焊袋安全避袋喷射（任意标准袋出口不直指向对面袋）、黑 8 封印弹回 vs 赛点胜负、大铁锹首撞入射方向扇形（单次触发）、中立财神金球合法击打与抢夺奖励、高架 3 次/地洞 2 次耐久坍塌及级联清理、贪刀第 1–2 杆免罚 / 第 3–4 杆过热、套娃暗谋触发、`redactStateForViewer` 零信息泄露。
2. **卡组平衡与稳定性自动模拟器**（M1 & M3 执行）：
   ```powershell
   node crazy-eight-pool/tools/balance-sim.js
   ```
   验证项：2000 局发牌连卡 2 回合概率、200 局纯引擎 AI vs AI 完整跑通 0 崩溃/0 物理死锁、单局球数 ≤ 45、单卡触发统计正常。
3. **联机权威服务集成测试**（M2 执行）：
   ```powershell
   node --test crazy-eight-pool/tests/server.test.js
   ```
   使用本地双 WebSocket 客户端脚本自动模拟：建房 → 房间码加入 → 校验双方收到的视角快照互相隐藏手牌与暗谋 → 出牌 → 权威出杆物理同步 → 断线重连恢复完整局态 → 一键再来一局。
4. **前端构建检查**：
   ```powershell
   cd crazy-eight-pool; npm.cmd run build
   ```
   确认 Vite 零报错产出 `dist/`，生产服务器 `node src/server/index.js` 可正常访问页面与 WebSocket。

### Manual Verification（你亲自上手验手感与体验）
- **M1 验收节点**：打开本地开发地址，重点体验：① QQ 桌球四点幽灵球切薄球与无吸附手感、弧形往复力度条节奏、高低杆/左右塞吃库/扎杆弧线球手感与出杆自动归零；② 复古酒红/祖母绿台呢与极简图标卡牌视觉；③ AI 逐张出牌的中央大字演出节奏；④ 重做后的大铁锹、财神金球、传送袋/焊袋防对袋狙击、黑 8 未解封护盾与高架/地洞耐久。确认手感满意后再进 M2。
- **M2 验收节点**：本机双浏览器窗口（或拉好友通过免费临时公网链接）开房联机，体验实时看对手瞄准、暗谋加密、刷新断线重连和再来一局。
- **M3 验收节点**：试玩新增 8–10 张物理爽感牌并查看自动平衡检测报告。
