# GridScene 热更新改造与验证说明

本文件说明 `GridScene` 从「每次调参都重建」改为「ref 热更新」的架构，以及如何
**本地运行自动化断言**、**肉眼观察进度连续与无重复循环**。

涉及文件（两份实现保持同步）：

- 演示页实际使用的组件：
  [`src/lib/components/ui/backgrounds/GridScene/index.tsx`](./src/lib/components/ui/backgrounds/GridScene/index.tsx)
- 注册表权威副本：
  [`../../packages/registry/components/grid-scene/index.tsx`](../../packages/registry/components/grid-scene/index.tsx)
- 组件级自动化测试（挂载/卸载/参数/相位/StrictMode）：
  [`src/lib/components/ui/backgrounds/GridScene/GridScene.test.tsx`](./src/lib/components/ui/backgrounds/GridScene/GridScene.test.tsx)
- 演示页集成测试（真实页面的滑块/取色器/预设按钮 → GridScene）：
  [`src/app/demo/grid-scene/page.test.tsx`](./src/app/demo/grid-scene/page.test.tsx)
- Vitest 配置：[`vitest.config.ts`](./vitest.config.ts)
- 演示页（props 传递方式未改动）：[`src/app/demo/grid-scene/page.tsx`](./src/app/demo/grid-scene/page.tsx)

---

## 1. 问题根因

旧实现只有一个 `useEffect`，但把全部 12 个可调参数都放进了依赖数组：

```tsx
useEffect(() => {
  // 创建 canvas context、ResizeObserver、rAF 循环
  ...
  return () => { cancelAnimationFrame(...); ro.disconnect(); };
}, [horizon, gap, columns, rows, lineColor, glowColor, bgColor,
    speed, opacity, lineWidth, showCeiling, showFloor]); // ← 每个滑块事件都触发
```

拖动滑块时 `onChange` 以极高频率更新 React state → 组件重渲染 → effect 清理并
重建：取消旧帧、新建 `ResizeObserver`、重新 `getContext`、启动新的 rAF 链。
共享的 `rafRef` 还会让旧清理逻辑取消到新链排队的帧，于是出现：

- 循环被反复杀死/重启，动画相位推进停滞，观感上「进度归零、画面闪烁」；
- 快速连续操作 / StrictMode 重挂载时可能有多条循环链并存，同一帧被绘制多次。

## 2. 修复后的架构

- **挂载一次**：effect 依赖数组为 `[]`。canvas 元素由 JSX 只创建一次，
  `getContext("2d")`、`new ResizeObserver()`、`window.resize` 监听、rAF 循环
  在组件生命周期内各只建立一次。
- **参数走 ref**：每次渲染把全部参数写入 `paramsRef.current`；渲染循环每帧
  开头读取最新快照。颜色、透明度、线宽、速度、行数、列数、地平线、间隙、
  显示地板/天花板等变化**不再触发 effect 重跑**，下一帧即生效。
- **进度连续**：`offsetRef` 只在 tick 中做 `offsetRef.current += ...`，
  任何参数更新都不重置它，因此拖动/切预设时滚动相位连续。
- **尺寸变化走专用路径**：`ResizeObserver`（外加 `window.resize` 兜底）只调用
  `resizeCanvas()` 更新画布 backing store 与 DPR transform，不重启循环。
- **卸载彻底释放**：清理函数依次执行
  1. `disposed = true`（tick 入口守卫，已排队的回调也不会再触碰画布）；
  2. `cancelAnimationFrame(rafRef.current)` 取消待执行帧；
  3. `resizeObserver.disconnect()`；
  4. `window.removeEventListener("resize", handleWindowResize)`（使用同一函数引用）。

演示页 `page.tsx` 与所有预设对象、`SliderRow/ColorRow/ToggleRow` 的 props
传递方式**完全未改**；预设按钮仍是 `setCtrl(p)` 整体替换，GridScene 的 props
接口与默认值保持不变。

---

## 3. 运行自动化验证

环境要求：Node.js >= 18（本机已用 Node 24 验证）、pnpm 9（仓库
`packageManager` 已声明，可用 `corepack pnpm`）。

在仓库根目录安装依赖：

```bash
pnpm install
```

然后运行 GridScene 测试（在 `apps/neonblade-ui-web` 下）：

```bash
pnpm --filter neonblade-ui-web test
# 或：
cd apps/neonblade-ui-web
pnpm test            # 单次运行
pnpm test:watch     # 监听模式
```

测试使用 Vitest + jsdom + @testing-library/react，并用可控的假
`requestAnimationFrame` 时钟、假 `ResizeObserver` 和记录调用的 Canvas 2D
context，因此不依赖真实 GPU/浏览器渲染，可在 CI 中本地重复运行。

> 依赖说明：`package.json` 已把 `react-dom` 对齐到与 `react` 相同的 `19.2.6`
> （React 的开发版会强制二者版本严格一致，否则测试在加载 react-dom 时直接抛
> `Incompatible React versions`）。测试依赖 `vitest / jsdom /
> @testing-library/react` 已加入 `devDependencies`，根 `pnpm-lock.yaml` 已同步。

### 断言覆盖

组件测试 `GridScene.test.tsx`（5 个用例）：

| 测试 | 断言内容 |
| --- | --- |
| `creates context/observer/loop once and reuses them through every prop update` | 挂载后 `getContext` 仅 1 次、RO 仅 1 个、rAF 只注册同一个 tick 回调；连续 24 次全参数随机更新（模拟狂拖滑块+切预设）后仍为 1 次 context、1 个 RO、同一个 tick；拖动期间 `cancelAnimationFrame`/`RO.disconnect`/`removeEventListener` 均未被调用；25 个模拟帧恰好 25 次 `fillRect`（无叠加循环）；最后一帧读到最新配色。 |
| `keeps the scroll phase continuous across parameter and preset changes` | 从地板水平网格线的 Y 坐标反推滚动相位 `p = min(rows·√((y−edgeY)/planeH))`（已过滤天花板线段），逐帧与按速度解析计算的期望 `offset % 1` 对齐；中途整体替换为预设式参数（含 rows/horizon/gap 几何变化、速度加倍、开关天花板）后，相位从 ≈0.15 连续走到 ≈0.18，而不是重置后的 ≈0.03；后续多次几何/配色变更仍连续跟踪。 |
| `applies color/opacity/lineWidth/density/visibility on the next frame without remount` | 列数 24→40 且双平面时，每帧渐变数从 25 变为 82 `(40+1)×2`；渐变停止色、`strokeStyle`、`fillStyle`、`globalAlpha=0.4`、`lineWidth=2.5` 均在下一帧生效；关闭地板/天花板后不再创建渐变但背景仍每帧绘制；全程 context/RO/循环不重建。 |
| `releases rAF, ResizeObserver and the window resize listener on unmount` | 卸载时取消待执行帧且队列清空、`RO.disconnect` 恰好 1 次、`removeEventListener("resize", 同一handler)`；卸载后派发 resize 事件并推进 5 个假帧，`fillRect` 次数不再增加（无回调访问已释放画布）。 |
| `leaves exactly one live loop after StrictMode mount/cleanup/remount` | 模拟 React StrictMode 的挂载→清理→重挂载：产生 2 个 RO（第 1 个已 disconnect）、首个 rAF 被取消、队列中只剩第二条链的 1 个待执行帧；连泵 5 帧恰好 5 次 `fillRect`（若两条循环并存会是 10 次）。 |

页面集成测试 `src/app/demo/grid-scene/page.test.tsx`（1 个用例）直接渲染真实
演示页（`next/link` 与两个无关按钮组件被 mock），操作真实的 7 个 range
滑块、3 个 color 取色器和预设按钮，断言：

- 初始 CYBER 8 帧后反推相位 ≈ 0.12；拖动 **Columns** 滑块到 48 后，下一帧
  渐变数为 `(48+1)×2 = 98`，相位按原速度连续到 ≈0.135；
- 修改 **Line Color** 取色器后，下一帧渐变停止色为 `#ff0000`；
- 点击 **MATRIX** 预设后，背景立即变为 `#000000`、渐变数为 `(32+1)×2 = 66`、
  线条色为 `#39ff14`，相位按 MATRIX 速度连续到 ≈0.1775（未归零）；
- 整个交互过程中 `getContext` 仍为 1 次、RO 仍为 1 个、rAF 回调始终是同一个
  tick；页面卸载后清理函数完整释放三类资源且不再绘制。

> 说明：相位反推利用了组件本身的绘制公式
> `y = edgeY + planeHeight·((i + p)/rows)²`，因此测试是在**真实组件/页面
> 代码**产出的画布调用上做黑盒断言，而不是测试一份复制的逻辑。

---

## 4. 手动观察：进度连续与无重复循环

启动演示页：

```bash
pnpm --filter neonblade-ui-web dev
# 打开 http://localhost:3000/demo/grid-scene
```

### 4.1 进度连续（不跳回起点）

1. 让 CYBER 默认场景运行几秒，观察向镜头滚动的水平网格线节奏。
2. 按住 **Rows / Columns / Horizon / Gap / Speed** 滑块连续拖动，或反复点击
   **CYBER / SYNTHWAVE / MATRIX / AMBER / VOID** 预设：
   - 网格密度、透视、配色立即变化（下一帧即新参数）；
   - 滚动的相位**没有**归零/跳变：正在移动的横线保持当前滚动位置继续向前，
     只是密度/颜色/速度曲线改变；动画全程不中断、画布不闪白/不黑屏。
3. 把 Speed 拖到 0（静止）再拖回 >0：相位仍停留在静止前的位置继续，不会从头开始。

### 4.2 无重复循环（只绘制一次/帧）

在演示页打开浏览器 DevTools → Console，粘贴以下片段（统计 Canvas 背景填充
速率；正常应稳定在约 60 次/秒，即单个 rAF 循环每帧一次 `fillRect`）：

```js
(() => {
  const proto = CanvasRenderingContext2D.prototype;
  const orig = proto.fillRect;
  let count = 0;
  proto.fillRect = function (...args) { count++; return orig.apply(this, args); };
  setInterval(() => {
    console.log(`GridScene fillRect calls/sec: ${count}`);
    count = 0;
  }, 1000);
})();
```

- 不操作时读数 ≈ 60（高刷屏可能 ≈ 120/144，与显示器刷新率一致，代表
  **一条**循环）。
- 持续狂拖任意滑块、快速连点预设时，读数仍应等于当前刷新率（一条循环），
  **不应**随拖动时长成倍增长（两条循环会到 2×，三条到 3×……）。
- 也可在 DevTools → Performance 录制 3~5 秒拖动过程：rAF 回调中只有一个
  持续的 `tick → draw` 链，没有反复的 effect 重建/Observer 注册。

### 4.3 卸载释放

- 从 `/demo/grid-scene` 点 **← Back** 离开页面（或路由切换）：组件卸载。
- 在 Console 片段继续计数时，离开后 `fillRect calls/sec` 应降到 **0**
  （循环已取消；该计数补丁对已移除画布无调用）。
- 再用浏览器前进/后退反复进出该页多次，重复 4.2 的计数：每次挂载都只有
  一条循环，读数始终等于刷新率，不会因多次挂载累积成多条循环。

---

## 5. 验证结论速查

```bash
pnpm install
pnpm --filter neonblade-ui-web test
# 预期：2 个测试文件、6 个用例全部通过
#   ✓ src/lib/components/ui/backgrounds/GridScene/GridScene.test.tsx (5 tests)
#   ✓ src/app/demo/grid-scene/page.test.tsx (1 test)
```

也可以在 `apps/neonblade-ui-web` 下直接用 `npm test`（脚本即 `vitest run`）。

本次改造已在本机（Node v24.19.0、Windows）实际执行并通过：

- `vitest run`：**6/6 通过**（vitest 3.2.x + jsdom 26 + @testing-library/react 16）；
- `tsc --noEmit`（应用严格 tsconfig，含测试与 `vitest.config.ts`）：**0 错误**；
- `eslint`（项目 `eslint.config.mjs`，含 Next 16 的 `react-hooks/refs` 规则）
  对全部新增/修改文件：**0 问题**；
- `next build`（Next 16.2.6 + Turbopack）：编译、TypeScript、19 个静态页面
  生成全部成功，其中包含 `○ /demo/grid-scene`。

> 环境限制说明：不带任何环境变量直接 `next build` 时，构建会在收集
> `/api/showcase-submit` 页面数据阶段失败，原因是该路由在模块顶层执行
> `new Resend(process.env.RESEND_API_KEY)`，而本沙箱没有提供密钥
> （与 GridScene 改造无关的既有问题）。设置一个占位值即可完整构建：
> `RESEND_API_KEY=re_dummy pnpm --filter neonblade-ui-web build`。
