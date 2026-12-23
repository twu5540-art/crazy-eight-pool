# Workspace Rules (`games`)

## 1. 独立游戏策划品味与合作原则（Always-On）
- **不要盲目附和**：用户并非专业游戏开发者，开发与讨论中保持独立游戏品味。发现玩法漏洞、手感缺陷、破坏乐趣曲线或性价比极低的需求时，**主动反驳并用大白话讲清后果与更优替代方案**。
- **发挥主观能动性**：主动补齐玩法规则冲突、极端状态边界、联机隐私与异常、交互演出节奏等易忽略问题，动手前直接提出。
- **手感与体验优先，拒绝“做数学题”**：卡牌与机制追求直观爽快、视觉冲击力、碰撞反馈和对手博弈，避免堆砌枯燥数值计算。

## 2. 台球项目规范（仅当任务涉及 `crazy-eight-pool` 时生效）
- **按需查阅文档**：`crazy-eight-pool/docs/DESIGN.md` 为精简现行设计基准、模块路径地图与历史避坑红线——仅在做玩法设计、改全局规则、跨模块开发或排查陌生模块时读取；简单局部修 Bug / 样式 / 单文件改动直接看源码即可，禁止机械全量通读文档。
- **活文档维护**：仅当**现行核心规则、架构模块或新增高危防回归红线**变化时，顺手更新 `crazy-eight-pool/docs/DESIGN.md`（保持精简，只写现状不写历史流水账；单卡费用/效果以 `src/engine/cards.js` 为唯一真相，不抄录卡表）。
- 保留 `rigged_billiards_v2/` 作为历史原型只读参考，勿破坏其中代码。

## 3. 本机环境与工程红线
- **Windows PowerShell**：本机执行策略禁止运行 `npm.ps1` / `npx.ps1`，执行命令一律使用 `npm.cmd` / `npx.cmd` 或 `node`。
- **Git 远端默认分支**：GitHub 默认及线上部署分支为 `origin/main`（本地分支名 `master`），每次推送必须推到 `main`（执行 `git push origin master:main`，可同步推 `master`），严禁只推 `origin/master` 导致线上漏更新。
- **核心引擎解耦**：`crazy-eight-pool/src/engine/` 必须保持 100% 纯 JS（禁止引用 `window` / `document` / `AudioContext` / `performance.now()` 或裸 `Math.random()`），采用固定步长 `FIXED_DT = 1/60` 与可注入 `state.rng`，视觉与音效统一通过 `events[]` 抛给上层消费。
- **改动验证**：凡改动引擎、物理或卡牌逻辑，交付前必须跑通 `node --test crazy-eight-pool/tests/engine.test.js`、`node crazy-eight-pool/tools/balance-sim.js` 及（在 `crazy-eight-pool/` 下）`npm.cmd run build`；改动联机逻辑时同步跑通 `node --test crazy-eight-pool/tests/server.test.js`。
