# WABPS 2

Same as [WABPS](https://github.com/grz0zrg/WABPS)

Web Audio high quality spectogram from biquad bandpass filters

This is a complete demo of a real-time version (mic input) of my high quality spectogram implementation.

It use an audio worklet to capture N samples from audio input continuously and pass it to the main context as a SharedArrayBuffer, the data is then windowed to avoid abrupt start & end analysis and a set of bandpass filters (which equal to the canvas height) are then applied over to extract each frequency bands.

The demo contain code for up to 96db bp rolloff by simple biquad filters cascade, this may improve quality considerably however it is not perfect due to filter design thus it may cause ringing issues as order increase (spectrum may look delayed / smoothed), one can only reduce this by slightly increasing the bandwidth

The bank filters default rolloff is 12db by default, a function argument name must be changed to select rolloff (24db, 48db, 96db)

Advantages over Web audio analyzer node :

* not limited to a fixed number of samples (not even need to be power of two)
* higher quality since you can cascade bandpass filters (this may come with other inconvenient due to the filter design)
* just higher quality and way more flexible (and slower, still fine for realtime by chosing parameters carefully)

The demo can get unstable if there is not enough processing power, this can be solved by reducing context sample rate, by increasing window size or by reducing canvas height.

Both bandpass & web audio analyzer node are compared.

The example code is straightforward and support linear and logarithmic rendering.

## 采集生命周期（Start / Pause / Resume / Stop）

页面现在提供完整、可反复启停的采集流程：

* **Start 开始**（首次点击）：在用户手势内创建/恢复 `AudioContext`、加载
  `capture-node.js`、申请麦克风、建立 `MediaStreamSource -> CaptureNode ->
  destination` 与 `MediaStreamSource -> Analyser` 链路；两张瀑布图开始滚动。
* 运行中主按钮变为 **Pause 暂停**：同步置位暂停闸门并 `AudioContext.suspend()`，
  worklet 停止产出新样本、Analyser 冻结，上下两幅瀑布图保持不动；暂停期间
  到达/完成的异步渲染结果一律不写入画面。
* 暂停后按钮变为 **Resume 继续**：`AudioContext.resume()`，从当前画布位置
  继续滚动，不清空、不跳变。
* **Stop 停止**：停止所有 `MediaStreamTrack`（麦克风占用指示消失）、
  `disconnect()` 本次会话的全部节点、作废在途渲染票据并清空待处理列、
  将两幅画布重置为黑，回到未启动状态；之后可再次 Start。
* 授权拒绝、无设备、worklet 加载失败等任何启动异常都会执行完整清理并回到
  未启动状态，页面顶部显示可见错误横幅（`role="alert"`），不留半连接。

### 参数一致性

工具栏的 **分析窗口**（1024/2048/4096/8192，默认 4096 = 原 `8192/2`）与
**频段 / 画布高**（64/100/128/200，默认 100）只在每次 Start 时按当前值
一致重建：Blackman 窗表长度、每列 `AudioBuffer` 长度、worklet 的
`analysisWindowSize`（经 `processorOptions` 与 AudioParam 双重下发，
worklet 内部缓冲也按参数重建）、`AnalyserNode.fftSize` 与两张画布高度
（= 频段数 = 带通滤波器数量）全部同源；改参数后 Stop 再 Start 不会沿用
旧缓冲或旧滤波器频率。

### 异步渲染竞态

每个频段的 `OfflineAudioContext.startRendering()` 结果都携带
`{ sessionId, columnSeq, band }` 票据；列聚合完成后严格按列序号有序提交，
过期会话/暂停/停止后的回调直接丢弃，乱序完成不会再造成覆盖错位。
worklet 与主线程之间改用可转移 `ArrayBuffer` 块（不再依赖
`SharedArrayBuffer` 跨域隔离），在普通静态服务器（无 COOP/COEP 头）下
即可运行。上下两幅对比图与对数频率映射（`f(i)=base*2^(i/(n/octaves))`、
四级级联 bandpass、`Q=center/(to-from)`）保持原有行为。

### 验收测试

```bash
node test/acceptance.mjs
```

详见 [`test/README.md`](test/README.md)。脚本自带静态服务器与假麦克风
（Playwright + 本机 Chromium），覆盖正常启停、拒绝授权、暂停无新列、
重启旧渲染不污染、窗口参数变化后频段与窗表一致等 A1–A6 验收项。
