# WABPS 生命周期验收

`acceptance.mjs` 是面向 `index.html` + `capture-node.js` 的端到端验收脚本，
覆盖任务要求的 A1–A6：

| 编号 | 覆盖点 |
| ---- | ------ |
| A1 | 首次点击 **Start 开始**：申请麦克风、建立 `capture-node` worklet 链路，上下两幅对数瀑布图持续出现新列；节点连接关系正确 |
| A2 | 再次点击进入 **Pause 暂停**：`AudioContext.suspend()` + 主线程闸门，暂停期间列计数器与两幅画布指纹完全不变（含暂停期注入块被丢弃）；**Resume 继续**后从冻结位置继续滚动 |
| A3 | **Stop 停止**：`MediaStreamTrack.stop()` 且轨道 `ended`、源/worklet/analyser 节点全部 `disconnect()`、在途渲染计数清零、两幅画布清空为黑；支持反复启停，含“暂停态直接停止后再启动”分支 |
| A4 | 拒绝授权（`getUserMedia` reject `NotAllowedError`）：显示可见错误横幅、回到 `idle`、Start 可重试、Stop 禁用、零 `AudioNode.connect` 半连接；重复拒绝路径幂等 |
| A5 | 用可控制延迟的 `OfflineAudioContext` 制造乱序/未完成渲染：暂停时完成的旧列被有序提交闸门丢弃；停止后才完成的旧回调凭 `sessionId + columnSeq` 票据全部丢弃，画布不被旧数据污染 |
| A6 | 修改“分析窗口”（4096→2048）与“频段/画布高”（100→64）后停止再启动：Blackman 表长度/校验和、每列 AudioBuffer 长度、worklet `analysisWindowSize` 参数与回报值、`Analyser.fftSize`、两张画布高度、所有 `OfflineAudioContext` 长度与逐带滤波器中心频率（与对数计划逐值一致）全部同步，不沿用旧缓冲/旧频率 |

脚本自带静态服务器（**不设置 COOP/COEP 隔离头**，因此 worklet 使用可转移
ArrayBuffer 块而非 `SharedArrayBuffer`，在普通静态服务器下即可运行），并使用
Chromium 的假麦克风设备（`--use-fake-device-for-media-stream`），无需真实麦克风。

## 运行

需要 Node.js ≥ 18 与 `playwright-core`（脚本也会自动尝试本机缓存的
Playwright Chromium / 系统 Chrome / Edge）：

```bash
cd test
npm init -y >/dev/null 2>&1
npm i playwright-core
cd ..
node test/acceptance.mjs
```

也可以不安装依赖，通过环境变量指定已有的 `playwright-core` 入口与浏览器：

```bash
PLAYWRIGHT_CORE_ENTRY=/path/to/playwright-core/index.mjs \
CHROME_PATH="/path/to/chrome.exe" \
  node test/acceptance.mjs
```

退出码 `0` 表示全部检查通过；任一检查失败时退出码为 `1` 并打印失败明细。

## 页面内可观测 API

自动化与手工调试可使用 `window.WABPS`：

- `WABPS.getState()` → `idle | starting | running | paused`
- `WABPS.getStats()` → 会话 id、配置、列计数、在途/丢弃渲染数、画布尺寸、
  worklet 参数与实际回报窗口、Blackman 校验和、live 轨道数等
- `WABPS.getConfig()` / `WABPS.getBandPlan()` → 当前参数与逐频段对数频率计划
- `WABPS.start() / pause() / resume() / stop()`
- `WABPS.setParams({ windowSize, bandCount })` → 仅改控件值，下次 Start 生效
- `WABPS.__test.injectChunk(Float32Array)` / `makeSineChunk(freq, amp)` →
  沿真实 `port.onmessage` 同一路径注入测试块（生产流程不使用）
- 状态变化时页面会派发 `window` 事件 `wabps:state`（detail 为 `getStats()`），
  就绪时派发 `wabps:ready`。
