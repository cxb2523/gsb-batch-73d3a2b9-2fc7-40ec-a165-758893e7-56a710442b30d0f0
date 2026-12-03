# 验证步骤（浏览器可执行）

本目录包含三个**零依赖、可直接打开**的验证页（WAV 音频在页面内用 PCM 动态生成，
无需准备素材）。它们针对本次修复的两类问题：音频链路可重入、场景干净重建。

## 1. 自动化验证（推荐，无头 Chrome）

在仓库根目录执行（Windows，Git Bash）：

```bash
CHROME="/c/Program Files/Google/Chrome/Application/chrome.exe"

# 主验证：换文件 / 取消 / 坏文件 / 快速切预设 / 零值边界（78 条断言）
"$CHROME" --headless=new --disable-gpu --no-sandbox \
  --autoplay-policy=no-user-gesture-required \
  --virtual-time-budget=20000 --dump-dom \
  "file:///D:/workspace/12-04/65008/A/attempt-1/repo/tests/verify.html" \
  | grep -oE '<title>[^<]*</title>|data-result="[A-Z]*"'

# 频谱驱动：静音 -> 满幅，验证顶点高度与 segment 缩放随频谱变化
"$CHROME" --headless=new --disable-gpu --no-sandbox \
  --autoplay-policy=no-user-gesture-required \
  --virtual-time-budget=15000 --dump-dom \
  "file:///D:/workspace/12-04/65008/A/attempt-1/repo/tests/spectrum.html" \
  | grep -oE '<title>[^<]*</title>|data-result="[A-Z]*"'

# 真实 dat.GUI 控件路径：4 次 setValue（=拖动滑块）合并为 1 次重建
"$CHROME" --headless=new --disable-gpu --no-sandbox \
  --autoplay-policy=no-user-gesture-required \
  --virtual-time-budget=10000 --dump-dom \
  "file:///D:/workspace/12-04/65008/A/attempt-1/repo/tests/gui-controllers.html" \
  | grep -oE '<title>[^<]*</title>|data-result="[A-Z]*"'
```

三个页面都应输出 `ALL TESTS PASSED` 与 `data-result="PASS"`。
完整逐条结果在导出 DOM 的 `<pre id="results">` 中（78 条 PASS / 0 FAIL）。

> 说明：无头虚拟时间模式下 `requestAnimationFrame` 只触发一次，因此
> `spectrum.html` 直接调用 `main.js` 暴露的 `renderFrame()`（即真实浏览器
> 每一帧 rAF 回调执行的同一函数）来驱动频谱消费；`setTimeout` 则会被
> 虚拟时间正常快进，用于重建合并与事件等待。

## 2. 手动验证（任意桌面浏览器）

直接双击打开 `index.html`（库已 vendor 化到 `vendor/`，无需联网/构建）：

1. **首次加载频谱驱动**：点 “Choose a WAV file.” 选一个本地音频，
   网格弹簧高度与扇形 segment 缩放随节拍跳动。
2. **更换文件只有一条链路**：再次选择另一个音频，画面继续响应；
   打开 DevTools 控制台执行 `visualizerTest.getState()`，确认
   `mediaElementSourcesCreated === 1`、`chainBuilds === 2`、`chainConnected === true`。
   （同一 `<audio>` 元素重复 `createMediaElementSource` 浏览器会抛
   `InvalidStateError`，本实现缓存复用 source，只重连。）
3. **快速切预设无残留**：在 dat.GUI 预设下拉里快速在
   Default / Triangles / Flower / Segments Only 之间反复切换。
   控制台无越界报错；场景中始终只有一个可视化 Group
   （`getState().mountedVisualGroups === 1`），Flower 的小数参数
   （219.01…、144.96…）被规整为整数 219 / 145，数组长度与网格数一致。
4. **取消选择不破坏播放**：点文件选择后在系统对话框点“取消”，
   当前音频继续播放，`getState()` 的 `chainBuilds` 与 `soundDataArrayLength`
   均不变。
5. **坏文件回滚**：控制台执行
   `visualizerTest.selectFile(new File([new Uint8Array(10)], 'x.wav', {type:'audio/wav'}))`，
   音频元素自动回滚到上一个可播放文件，`soundDataArray` 保持 512 长度、
   链路保持连接。

## 3. 验收点与测试页对应关系

| 验收要求 | 覆盖位置 |
| --- | --- |
| 首次加载后频谱驱动网格 | `spectrum.html`；`verify.html` S1 |
| 更换文件后仍只有一条音频链路且画面响应 | `verify.html` S2（source=1、builds=2、disconnect≥2） |
| 连续快速切换预设无残留网格/越界错误 | `verify.html` S5；`gui-controllers.html` |
| 取消选择不破坏当前播放 | `verify.html` S3 |
| 加载失败保留上一轮可播放状态 | `verify.html` S4 |
| 数组长度/网格数与 numSamples 一致、旧资源释放 | 每个场景的 `assertVisualConsistent` + dispose 计数 |
| numSamples=0 等极端值不产生空/越界几何体 | `verify.html` S6 |

## 4. 调试接口

`main.js` 在 `window.visualizerTest` 上暴露：

- `getState()`：返回链路、数组长度、网格数、场景 Group 数、dispose 计数、帧计数等；
- `selectFile(file)` / `cancelSelection()`：以编程方式驱动文件选择；
- `applyPresetBundle(bundle)`：套用与 dat.GUI 预设同结构的参数包；
- `rebuildNow()` / `flushRebuild()`：立即重建 / 等待合并重建完成；
- `presetJSON`：页面内置预设数据。
