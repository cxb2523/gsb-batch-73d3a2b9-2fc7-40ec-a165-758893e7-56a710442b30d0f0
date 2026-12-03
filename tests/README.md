# 视口裁剪 · 容器子树生命周期验证

本目录包含针对「线框画布视口裁剪与分组子对象挂载一致性」修复的**可本地运行、
以真实浏览器挂载结果为准**的验证。

## 覆盖的验收项（A1–A6）

| 编号 | 场景 | 断言 |
| --- | --- | --- |
| A1 | 含两个子对象的分组被平移出视口 | 分组根与子元素均不在 `#canvas-objects-layer` DOM 中；`elementCache` 中父、子 id 全部移除，无孤儿条目；全局缓存/DOM 审计通过 |
| A2 | 平移使分组重新进入视口（离屏期间修改子文本） | 分组与每个子元素在 DOM 中各恰好 1 个、无重复 `data-id`；子节点嵌套在分组根内；重建内容反映最新状态；审计通过 |
| A3 | 选中分组并走真实 `deleteSelection()`（Delete/右键菜单同路径） | 分组与子对象的 DOM 节点、缓存条目全部清理；随后撤销删除，子树完整重建且不重复 |
| A4 | 顶层对象 / 隐藏分组设为 `hidden` 后进入视口 | 隐藏对象（含隐藏容器的整棵子树）不挂载 DOM、无缓存；取消隐藏后重新挂载 |
| A5 | 在含分组的页面切换到新页面再切回 | 切换瞬间旧页面全部缓存条目与 DOM 组件清空；切回后分组子树完整重建 |
| A6 | 多组顶层对象在不同平移/缩放下裁剪 | 仅视口缓冲矩形内的顶层对象挂载，屏外对象卸载；平移揭示、缩放 0.25 后全部正确挂载；每次视图变化后审计通过 |

## 运行方式（零 npm 依赖）

运行器使用 Node 内置模块启动静态服务器，并驱动本机已安装的
**Google Chrome 或 Microsoft Edge**（headless + CDP，Node ≥ 22 自带 WebSocket）：

```bash
# 在仓库根目录
npm run verify
# 或
node tests/run-verification.mjs
```

如需指定浏览器可执行文件：

```bash
CHROME_BIN="/path/to/chrome.exe" node tests/run-verification.mjs
```

Windows 下会自动发现：

- `C:\Program Files\Google\Chrome\Application\chrome.exe`
- `C:\Program Files (x86)\Google\Chrome\Application\chrome.exe`
- `C:\Program Files\Microsoft\Edge\Application\msedge.exe`
- `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`

运行器会：启动临时静态服务器（随机端口，仅服务仓库根）→ 启动独立临时
`--user-data-dir` 的 headless 浏览器 → 打开
`/tests/lifecycle-harness.html` → 读取 `window.__VERIFICATION_RESULT__`
→ 打印每项 PASS/FAIL → 再对真实入口 `/index.html` 做启动冒烟（检查
`window.__WCC_RENDER__` 审计）→ 按本次启动的浏览器 PID 清理进程树与临时
目录。全部断言通过且无未捕获页面异常时退出码为 0，否则为 1（运行器自身
错误为 2）。

也可以对接已在运行的 Vite 开发服务器：

```bash
npm run dev
# 另一个终端：
VERIFY_URL=http://localhost:5173/tests/lifecycle-harness.html node tests/run-verification.mjs
```

## 手动在浏览器中查看

用任意静态服务器在仓库根启动后打开 `tests/lifecycle-harness.html`
（例如 `npx vite` 后访问 `http://localhost:5173/tests/lifecycle-harness.html`）。
页面会实时渲染逐项检查结果，完整 JSON 可在页面底部或控制台读取：

```js
window.__VERIFICATION_RESULT__
window.__WCC_RENDER__.getAudit()   // { ok, problems, cacheSize, domComponentCount }
window.__WCC_RENDER__.getCacheIds()
```

## 文件说明

- `lifecycle-scenario.js` — 场景与断言；直接 import 真实的
  `scripts/state.js`、`scripts/render.js`、`scripts/history.js`、
  `scripts/contextmenu.js` 与各组件注册模块，走与编辑器一致的事件链路
  （`CreateCommand` / `DeleteCommand` / `undo` / `updateView` /
  `addPage` / `selectPage` / `deleteSelection`）。
- `lifecycle-harness.html` / `lifecycle-harness.js` — 带真实布局视口外壳的
  验证页与报告渲染。
- `run-verification.mjs` — CDP 自动化运行器（静态服务器 + 系统浏览器）。

> 说明：验证页使用与 `index.html` 相同的 `#canvas-scroll-container` /
> `#workspace-canvas` / `#canvas-objects-layer` 结构和真实 CSS 布局，
> 裁剪读取的 `clientWidth/clientHeight` 与 `state.view` 均为真实值，
> 因此结论以浏览器中实际挂载的 DOM 与渲染缓存为准。
