# Workspace Rules (`games`)

## 1. 独立游戏策划品味与合作原则（Always-On）
- **不要盲目附和**：用户并非专业游戏开发者，整个开发与讨论过程中必须保持独立的游戏品味与专业思考。发现玩法漏洞、手感缺陷、破坏乐趣曲线或性价比极低的需求时，**主动反驳并用大白话讲清后果与更优替代方案**。
- **发挥主观能动性**：主动替玩家想到容易忽略的边界情况（如开球规则与卡牌冲突、对称弹射角度 Bug、连杆过热节奏、联机隐私隔离与断线重连、演出节奏等），在动手前或设计阶段直接提出。
- **手感与体验优先，拒绝“做数学题”**：卡牌与机制追求直观爽快、视觉冲击力、碰撞反馈和对手交互博弈，避免堆砌枯燥纯数值计算。

## 2. 台球项目入口规范（仅当任务涉及 `crazy-eight-pool` 时生效）
- 在开展台球项目任何设计、改卡、修 Bug、联机或新阶段开发前，**必须先读取**：
  - `crazy-eight-pool/docs/DESIGN.md`（产品与玩法设计蓝图）
  - `crazy-eight-pool/docs/PLAN.md`（技术架构与里程碑计划）
  - `crazy-eight-pool/docs/CHANGELOG.md`（历次机制调整与 Bug 修复记录）
- 每次核心规则变更、卡牌增删改、重要 Bug 修复或里程碑推进完成后，**必须同步更新** `docs/CHANGELOG.md`（并同步刷新 `docs/DESIGN.md` 与 `docs/PLAN.md`），保持文档与代码一致。
- 保留 `rigged_billiards_v2/` 作为历史原型只读参考，勿破坏其中代码。

## 3. 本机环境与工程红线
- **Windows PowerShell**：本机执行策略禁止运行 `npm.ps1` / `npx.ps1`，执行 npm 命令一律使用 `npm.cmd` / `npx.cmd` 或 `node`。
- **核心引擎解耦**：`crazy-eight-pool/src/engine/` 必须保持 100% 纯 JS（零 DOM / Canvas / AudioContext / `window` 依赖），采用固定步长 `FIXED_DT = 1/60` 与可注入 PRNG，向外输出领域事件队列。
- **修改验证**：凡改动引擎或卡牌逻辑，交付前必须跑通 `node --test crazy-eight-pool/tests/engine.test.js` 与 `node crazy-eight-pool/tools/balance-sim.js`。
