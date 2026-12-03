# EffectsChain 测试

这些测试在 Node 下运行，使用一个追踪连接边的 mock `AudioContext`（`mockAudioContext.ts`）
驱动**真实的** `dependencies/tuna.js` 和被测的 `EffectsChain` / `ConnectionManager`，
React 面板测试则渲染在 `jsdom` 中。它们不依赖真实音频设备。

## 运行

```bash
npm test          # 完整测试套件（模型 + 连接管理 + React 面板）
npm run test:smoke  # 单独的冒烟测试
npm run typecheck   # 对 src 做 TypeScript 类型检查
npm run typecheck:test  # 对测试代码做类型检查
```

## 文件说明

- `harness.ts` — 极简零依赖测试框架（`test` / 断言 / `runAll`）。
- `mockAudioContext.ts` — 边追踪版 Web Audio mock；`connect`/`disconnect` 会记录真实
  存在的边，`disconnect(node)` 与浏览器一样只删除指定的那条边。
- `chainAssertions.ts` — 核心不变量断言：音频图必须始终是
  “输入增益 → 效果节点（按 `settings.effects` 顺序）→ 输出增益”的单链，无多余/重复边，
  且节点顺序与设置顺序逐项一致。
- `setupDom.ts` — React 测试用的 jsdom + 音频全局环境。
- `EffectsChain.test.ts` — `addEffect` / `removeEffect` / `moveEffect` 的全部合法下标组合。
- `ConnectionManager.test.ts` — 输出目标切换、删链清理、序列化往返。
- `EffectsChainPanel.test.tsx` — 面板在切换输出、删除链、拖动/删除效果后的显示与音频图。
- `runTests.ts` — 套件入口。

## 覆盖的验收场景

1. 连续两次移动同一效果（`moveEffect moves the same effect twice...`）。
2. 删除中间效果后再重排（`removing a middle effect then reordering...`、
   `deleting the middle effect through the panel...`）。
3. 链输出 Context → Bus → 再切回 Context（`full Context -> Bus -> Context round trip`、
   面板同名测试），并断言旧连接已不存在、无重复叠加。
4. 删除当前链后面板回到 Bus 视图（`deleting the current chain returns the panel to the Bus view`）。
