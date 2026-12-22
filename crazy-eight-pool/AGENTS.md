# Project Rules (`crazy-eight-pool`)

1. **先读文档再动工**：执行任何改动前，先阅读本目录下的 `docs/DESIGN.md`、`docs/PLAN.md` 与 `docs/CHANGELOG.md`。
2. **变更必记文档**：每次规则/物理/卡牌/重大 Bug 迭代完成后，必须同步更新 `docs/CHANGELOG.md`（如有核心设计或架构变更，同步更新 `docs/DESIGN.md` 与 `docs/PLAN.md`）。
3. **独立策划品味**：不盲从附和，主动指出玩法/平衡/手感隐患并给出替代建议，主动补齐玩家想不到的边界情况。
4. **纯引擎隔离红线**：`src/engine/` 内禁止引用 `window`、`document`、`AudioContext`、`performance.now()` 或裸 `Math.random()`；一切随机走 `state.rng`，一切视觉/音效通过 `events[]` 抛给上层消费。
5. **Windows 构建命令**：统一使用 `npm.cmd` / `npx.cmd` / `node`（禁止在 PowerShell 直接跑 `npm`）。
6. **变更必测**：改动引擎、物理或卡池后，必须运行：
   - `node --test tests/engine.test.js`
   - `node tools/balance-sim.js`
   - `npm.cmd run build`
