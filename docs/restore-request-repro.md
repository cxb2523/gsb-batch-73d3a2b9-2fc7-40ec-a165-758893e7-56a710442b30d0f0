# 进度恢复请求身份 — 修复说明与本地复现

本次修复解决「等 `loadedmetadata` 后恢复进度」链路只按地址判断过期导致的
**进度丢失 / 误跳**：画质切换、错误重试、换集、公共 `load()`、`restore()` 等路径
现在都携带明确的**请求身份（单调递增的 `restoreSeq` + 每代 `AbortController`）**，
旧请求在回调入口做身份校验，过期即放弃，不再写 `currentTime`、不再在新源上 `play()`。

- 核心改动：`packages/core/src/player.ts`
- 新增测试：`packages/core/test/restoreRequest.test.ts`（12 个用例）
- 浏览器复现页：`playground/vanilla/repro/restore-race.html`

## 一、自动化复现（确定性，推荐）

测试在 jsdom 中手动派发 `loadedmetadata` 并定义 `duration`，不依赖真实视频解码，
可稳定复现竞态：

```bash
# 仓库根目录
pnpm install

# 只跑本次新增的三类场景 + setId 协同用例
pnpm --filter @sweet-player/core test -- restoreRequest

# 或跑 core 全量（41 个旧用例 + 12 个新用例 = 53）
pnpm --filter @sweet-player/core test
```

预期：`Test Files 1 passed`，`Tests 12 passed`。

### 对照：在修复前的代码上看同一批测试失败

```bash
cd packages/core
cp src/player.ts /tmp/player.fixed.ts        # 备份修复版（Windows Git Bash 可放到 ../temp/）
git checkout -- src/player.ts                # 临时还原为修复前快照
npx vitest run test/restoreRequest.test.ts   # 预期 4 failed | 8 passed
cp /tmp/player.fixed.ts src/player.ts        # 恢复修复版
```

在修复前代码上，以下 4 个用例必然失败，正好对应任务描述的可复现缺陷：

| 失败用例 | 修复前实际表现 | 对应缺陷 |
| --- | --- | --- |
| `连续快速切换且 currentTime 被上一次换源重置为 0 时…` | `currentTime` 期望 300，实际 0 | 连续快速切换画质丢进度 |
| `公共 load 重复加载同一地址：load 作废前一次画质恢复请求…` | `currentTime` 期望 0，实际 **100**；且多调一次 `play` | 同地址重载只比地址，旧请求误跳 |
| `destroy 中断 restore() 挂起的延迟 seek…` | destroy 后迟到 metadata 把 `currentTime` 写成 **300** | `restore()` 的匿名监听未被 destroy 清理，残留延迟 seek |
| `setId 与同地址换源叠加：旧画质恢复请求即使地址相同也被作废` | `currentTime` 期望 0，实际 **100**；旧请求触发续播 | setId/load 不作废恢复链，旧 id/旧请求在新源执行 |

> 我在本次环境中已实际执行过该对照：修复前 `4 failed | 8 passed`，恢复修复后
> 新文件 12/12 通过，core 全量 53/53、react 2/2、vue 4/4，三个包 `tsc --noEmit` 全部通过。

## 二、用本地样例在浏览器中复现

### 1. 准备两个本地 mp4 样例（任意视频即可）

没有素材时可下载两个小片段（也可以用自己的剧集/画质文件）：

```bash
mkdir -p samples && cd samples
curl -L -o sample-a.mp4 https://www.w3schools.com/html/mov_bbb.mp4
curl -L -o sample-b.mp4 https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4
```

只准备一个文件也可以——复现页会在「同地址」场景复用它。

### 2. 启动 vanilla playground 并打开复现页

复现页通过 Vite 引用工作区包 `@sweet-player/core`（解析到 `dist`），
所以先构建一次 core：

```bash
# 仓库根目录
pnpm --filter @sweet-player/core build
pnpm dev:vanilla
# 浏览器打开（端口以终端输出为准，默认 5173）：
#   http://localhost:5173/repro/restore-race.html
```

> 我已用本机 Chrome headless 对该页面做过端到端验证：
> `http://127.0.0.1:5199/repro/restore-race.html?auto=1` 自动跑完
> 9 项浏览器断言，全部 `PASS`（含真实构建产物 ESM）。

页面提供两种模式：

- **「运行确定性竞态检查」**：无需视频文件，合成 metadata 驱动 5 组序列、9 项断言，
  覆盖连续两次切换（不同地址 / 位置被重置）、同址 load、destroy 中断、setId+同址叠加。
  加 `?auto=1` 打开会自动运行。
- **「用本地样例手动复现」**：选择 1~3 个本地 mp4 后，三个按钮分别用真实 `blob:` URL
  创建播放器并自动演示：
  1. **场景 1 连续两次画质切换**：脚本在 800ms 后依次打开设置 → 画质菜单选择样例 A、B
     （间隔 300ms，第二次切换时第一次的 metadata 通常未到）。日志面板打印每次
     `loadedmetadata / timeupdate / seeked / pause` 的 `currentTime` 与 `play()` 调用。
     修复后最终停在切换前位置、暂停态不被打破、只有最后一次请求续播。
  2. **场景 2 同地址重复加载**：先用带 `src` 的画质档加载同一文件（记录当前位置恢复请求），
     200ms 后再调 `player.load(同一 URL)`。修复后旧恢复请求被作废，不会把时间写回旧目标。
  3. **场景 3 destroy 中断**：创建播放器后立即 `restore({ time: 10 })` 再 `destroy()`；
     之后日志中不应再出现由恢复链路导致的 `currentTime` 写入。

### 3. 用现有 vanilla playground 手动点选（可选）

`pnpm dev:vanilla` 后打开 `http://localhost:5173/`：

- 用左上角「选择本地视频」加载任意本地 mp4，播放到某个位置；
- 若构造播放器时传入带 `src` 的 `qualities`（或在控制台自行 `new SweetPlayer(...)`
  传入两个本地 `URL.createObjectURL(file)` 画质档），可在设置面板的「画质」子菜单里
  快速连点两个档位；
- 换集链路可在控制台执行 `window.player.setId('ep2')` 后再 `window.player.load(新地址)`
  （React/Vue 包装层已保证 `id` effect/watch 先于 `src` 执行）。

### 4. 在修复前版本上观察真实浏览器症状

```bash
git stash push packages/core/src/player.ts   # 或备份后 git checkout HEAD -- packages/core/src/player.ts
pnpm --filter @sweet-player/core build        # 复现页引用 dist，必须重新构建
pnpm dev:vanilla
# 打开 /repro/restore-race.html，确定性套件会出现 4 项 FAIL；
# 手动场景可观察到：连切画质后跳回 0/旧位置、同址重载后误跳、destroy 后仍 seek。
# 验证完恢复修复版并重新 build：
git stash pop                                # 或把备份的 player.ts 拷回
pnpm --filter @sweet-player/core build
```

## 三、修复设计要点（`packages/core/src/player.ts`）

1. **请求身份**：新增 `RestoreRequest { seq, signal }` 与 `restoreSeq` 代际计数器。
   `beginRestoreRequest()` 开启新一代并 abort 上一代控制器；
   `armMetadataRestore()` 注册的回调在执行前用 `isRestoreRequestCurrent(seq)`
   （`!destroyed && seq === restoreSeq`）+ `signal.aborted` 双重校验。
2. **所有失效点统一**：
   - 公共 `load()` 开头 `invalidateRestoreRequests()` —— 任何新源加载作废旧恢复；
   - `reloadAndRestore()`（画质 `src` 切换、错误重试）每次 `beginRestoreRequest()`，
     连续切换/重试只有最后一次生效；
   - `setId()` 保存旧进度、解绑旧断点记忆后 `invalidateRestoreRequests()`，
     旧画质/重试/`restore()` 请求不得在新 ID 源上 seek/续播；
   - `destroy()` 调 `invalidateRestoreRequests()`，abort 移除监听 + seq 失效，
     并配合既有的 `progressCleanup()` 移除断点监听、清定时器。
3. **同地址重复加载**：过期判断从 `media.currentSrc !== targetSrc`（只比地址，
   同 URL 无法区分）改为 seq 身份比对，同一地址的第 N 次加载只有最新请求生效。
4. **断点记忆协同**：`bindProgressMemory(id)` 的 `loadedmetadata` 恢复回调新增
   `this.progressId !== id || this.destroyed` 身份兜底；`setId` 仍先
   `saveProgressNow()` + `flush()` 保存旧 id 进度，再清理旧绑定、绑定新 id。
5. **画质切换保位置/暂停态**：切换前捕获 `{ time: getResumableTime(), paused: video.paused }`；
   新增 `lastPlaybackPosition`（`timeupdate` 只记正值、`seeked` 记权威值），
   连续快速切换时上一次换源把 `currentTime` 清零也能用最近位置兜底；
   恢复后按捕获的 `paused` 决定是否 `play()`，失败重试/连切以最后一次请求为准。
6. **`restore()` 公开 API 语义不变**：`readyState >= 1` 仍立即 seek；
   未就绪时改为登记到同一套身份机制，文档承诺的「随时可调、等 metadata 再 seek」保持，
   但不再有 destroy/换源后的匿名悬挂监听。

公开 API 签名、事件名与载荷、包脚本均未改动；未新增子命令。
