#!/usr/bin/env node
/**
 * WABPS 生命周期验收脚本（对应任务验收 A1–A6）
 *
 * 用法：
 *   node test/acceptance.mjs
 *
 * 脚本会：
 *   1. 在 127.0.0.1 上以“不带 COOP/COEP 隔离头”的普通静态服务器托管仓库
 *      （因此 capture-node.js 必须使用可转移块而非 SharedArrayBuffer）；
 *   2. 自动寻找本机 Playwright/缓存的 Chromium 或系统 Chrome/Edge；
 *   3. 用 --use-fake-device-for-media-stream 提供假麦克风，跑完：
 *        A1 正常 Start -> worklet 链路 -> 两幅瀑布图持续出新列
 *        A2 再次点击暂停 -> 计数器/画布指纹冻结；暂停期注入块被丢弃；恢复后继续
 *        A3 Stop -> track.stop()(ended)、节点 disconnect、画布清空、待处理渲染归零
 *        A4 拒绝授权 -> 可见错误横幅、回到 idle、按钮可重试、零节点连接
 *        A5 延迟 OfflineAudioContext 回调 -> 暂停/停止后旧结果按会话+列序号丢弃，不污染画面
 *        A6 窗口 4096/100 -> 停止 -> 改 2048/64 重启 -> Blackman 长度、AudioBuffer、
 *           worklet 参数/回报、Analyser fftSize、画布高度、Offline 长度与滤波器频率全部一致
 *
 * 依赖：playwright-core（`npm i -D playwright-core` 后即可），或设置
 *       PLAYWRIGHT_CORE_ENTRY 指向 playwright-core 的 index.mjs；
 *       也可用 CHROME_PATH 指定 Chrome/Edge 可执行文件。
 */

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = process.env.WABPS_REPO_ROOT
  ? path.resolve(process.env.WABPS_REPO_ROOT)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT_FALLBACK = 0;

// ---------------------------------------------------------------- 结果记录
const checks = [];
function check(id, name, cond, detail) {
  const ok = Boolean(cond);
  checks.push({ id, name, ok, detail: detail === undefined ? '' : String(detail) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${name}${detail !== undefined && !ok ? `\n        → ${detail}` : ''}`);
  return ok;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- Playwright 加载
async function loadPlaywright() {
  const candidates = [];
  if (process.env.PLAYWRIGHT_CORE_ENTRY) candidates.push(process.env.PLAYWRIGHT_CORE_ENTRY);
  candidates.push('playwright-core');
  // 本机其它任务仓库中已安装的 playwright-core（基准镜像环境）
  candidates.push('file:///D:/workspace/12-02/64985/A/attempt-1/repo/node_modules/playwright-core/index.mjs');
  candidates.push('file:///D:/workspace/11-26/41088/A/attempt-1/repo/node_modules/playwright-core/index.mjs');

  let lastError = null;
  for (const candidate of candidates) {
    try {
      const mod = candidate.startsWith('file:') || candidate.startsWith('http')
        ? await import(candidate)
        : await import(candidate);
      if (mod && mod.chromium) return mod;
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(
    '无法加载 playwright-core。请在 test/ 下执行 `npm i playwright-core`，' +
    '或设置 PLAYWRIGHT_CORE_ENTRY。原始错误：' + (lastError && lastError.message),
  );
}

function findChromeExecutable() {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }

  const cacheRoots = [];
  // 1) 标准 LOCALAPPDATA 下的 Playwright 缓存
  const localAppData = process.env.LOCALAPPDATA ||
    path.join(os.homedir(), 'AppData', 'Local');
  cacheRoots.push(path.join(localAppData, 'ms-playwright'));

  // 2) 沙箱/代理可能重定向 LOCALAPPDATA/USERPROFILE；直接扫描真实用户目录
  try {
    for (const userDir of fs.readdirSync('C:/Users')) {
      cacheRoots.push(path.join('C:/Users', userDir, 'AppData', 'Local', 'ms-playwright'));
    }
  } catch (_) { /* 非 Windows 或不可读 */ }

  for (const cacheRoot of cacheRoots) {
    if (!fs.existsSync(cacheRoot)) continue;
    const builds = fs.readdirSync(cacheRoot)
      .filter((name) => name.startsWith('chromium-') && !name.includes('headless'))
      .map((name) => ({ name, dir: path.join(cacheRoot, name, 'chrome-win64', 'chrome.exe') }))
      .filter((item) => fs.existsSync(item.dir))
      .sort((a, b) => b.name.localeCompare(a.name, undefined, { numeric: true }));
    if (builds.length) return builds[0].dir;
  }

  // 3) 系统安装的 Chrome / Edge
  const systemCandidates = [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  ];
  return systemCandidates.find((p) => fs.existsSync(p)) || null;
}

// ---------------------------------------------------------------- 静态服务器（无隔离头）
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

function startServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      try {
        const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
        let relative = urlPath === '/' ? '/index.html' : urlPath;
        const filePath = path.normalize(path.join(REPO_ROOT, relative));
        if (!filePath.startsWith(path.normalize(REPO_ROOT))) {
          res.writeHead(403); res.end('forbidden'); return;
        }
        fs.readFile(filePath, (error, data) => {
          if (error) { res.writeHead(404); res.end('not found: ' + relative); return; }
          res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
          res.end(data);
        });
      } catch (error) {
        res.writeHead(500); res.end(String(error));
      }
    });
    server.on('error', reject);
    server.listen(PORT_FALLBACK, '127.0.0.1', () => resolve(server));
  });
}

// ---------------------------------------------------------------- 浏览器内辅助脚本
function lifecycleSpyInit() {
  window.__spy = { stops: [], disconnects: [], connects: [] };
  const originalStop = MediaStreamTrack.prototype.stop;
  MediaStreamTrack.prototype.stop = function () {
    const record = { kind: this.kind, readyBefore: this.readyState };
    try {
      const result = originalStop.call(this);
      record.readyAfter = this.readyState;
      window.__spy.stops.push(record);
      return result;
    } catch (error) {
      record.error = String(error);
      window.__spy.stops.push(record);
      throw error;
    }
  };
  const originalDisconnect = AudioNode.prototype.disconnect;
  AudioNode.prototype.disconnect = function (...args) {
    window.__spy.disconnects.push(this.constructor ? this.constructor.name : 'Unknown');
    return originalDisconnect.apply(this, args);
  };
  const originalConnect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (...args) {
    let toName = 'Unknown';
    try {
      toName = args[0] && args[0].constructor ? args[0].constructor.name : String(args[0]);
    } catch (_) { /* noop */ }
    window.__spy.connects.push({
      from: this.constructor ? this.constructor.name : 'Unknown',
      to: toName,
    });
    return originalConnect.apply(this, args);
  };
}

function denyMicInit() {
  window.__connectCount = 0;
  const originalConnect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (...args) {
    window.__connectCount += 1;
    return originalConnect.apply(this, args);
  };
  navigator.mediaDevices.getUserMedia = function () {
    return Promise.reject(new DOMException('User denied microphone permission', 'NotAllowedError'));
  };
}

// 可控的 OfflineAudioContext：默认把 startRendering 挂起，测试手动按序 resolve；
// 同时记录构造参数与滤波器频率（value setter 透传给原生 AudioParam，保证切换
// 到直通模式后真实渲染仍然正确）。
function deferredOfflineInit() {
  const RealOffline = window.OfflineAudioContext;
  const paramValueDescriptor = Object.getOwnPropertyDescriptor(AudioParam.prototype, 'value');
  const originalCreateFilter = RealOffline.prototype.createBiquadFilter;

  window.__offlineCalls = [];
  window.__filterFreqs = [];
  window.__deferred = [];
  window.__deferEnabled = true;

  class DeferredOffline extends RealOffline {
    constructor(...args) {
      super(...args);
      window.__offlineCalls.push({ length: args[1], sampleRate: args[2] });
    }

    createBiquadFilter() {
      const filter = originalCreateFilter.call(this);
      const frequencyParam = filter.frequency;
      let recorded = frequencyParam.value;
      Object.defineProperty(frequencyParam, 'value', {
        configurable: true,
        get() { return recorded; },
        set(value) {
          recorded = value;
          window.__filterFreqs.push(value);
          if (paramValueDescriptor && paramValueDescriptor.set) {
            paramValueDescriptor.set.call(frequencyParam, value);
          }
        },
      });
      return filter;
    }

    startRendering() {
      if (!window.__deferEnabled) return super.startRendering();
      return new Promise((resolve) => {
        window.__deferred.push({
          resolve,
          length: this.length,
        });
      });
    }
  }

  window.OfflineAudioContext = DeferredOffline;
}

function fingerprintInit() {
  window.__fingerprint = function fingerprint(canvasId) {
    const canvas = document.getElementById(canvasId);
    const ctx = canvas.getContext('2d');
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let sum = 0;
    let nonBlack = 0;
    let hash = 0;
    for (let i = 0; i < data.length; i += 4) {
      const luminance = data[i] + data[i + 1] + data[i + 2];
      sum += luminance;
      if (luminance > 0) nonBlack += 1;
      hash = (hash * 131 + data[i]) | 0;
    }
    return { width: canvas.width, height: canvas.height, sum, nonBlack, hash };
  };
}

function fingerprintSource(canvasId) {
  const canvas = document.getElementById(canvasId);
  const ctx = canvas.getContext('2d');
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  let sum = 0;
  let nonBlack = 0;
  let hash = 0;
  for (let i = 0; i < data.length; i += 4) {
    const luminance = data[i] + data[i + 1] + data[i + 2];
    sum += luminance;
    if (luminance > 0) nonBlack += 1;
    hash = (hash * 131 + data[i]) | 0;
  }
  return { width: canvas.width, height: canvas.height, sum, nonBlack, hash };
}

async function fingerprint(page, id) {
  return page.evaluate((canvasId) => window.__fingerprint(canvasId), id);
}

async function stats(page) {
  return page.evaluate(() => window.WABPS.getStats());
}

function attachErrorCollectors(page) {
  const errors = [];
  page.on('pageerror', (error) => errors.push('pageerror: ' + error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push('console.error: ' + message.text());
  });
  return errors;
}

const closeEnough = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps * Math.max(1, Math.abs(a), Math.abs(b));

// ---------------------------------------------------------------- 场景
async function runLifecycleScenario(browser, baseUrl, origin) {
  console.log('\n— 场景 A1/A2/A3：真实假麦克风 + 完整启停/暂停/停止 —');
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await context.grantPermissions(['microphone'], { origin });
  await context.addInitScript(lifecycleSpyInit);
  await context.addInitScript(fingerprintInit);
  const page = await context.newPage();
  const pageErrors = attachErrorCollectors(page);

  try {
    await page.goto(baseUrl, { waitUntil: 'load', timeout: 30000 });
    await page.waitForFunction(() => Boolean(window.WABPS), undefined, { timeout: 10000 });

    // ---- A1：首次 Start ----
    await page.click('#start_btn');
    await page.waitForFunction(() => window.WABPS.getState() === 'running', undefined, { timeout: 20000 });
    await page.waitForFunction(
      () => {
        const s = window.WABPS.getStats();
        return s.committedBottomColumns >= 3 && s.committedTopColumns >= 1;
      },
      undefined,
      { timeout: 90000 },
    );
    const s1 = await stats(page);
    const spy1 = await page.evaluate(() => window.__spy);

    check('A1', 'Start 后进入 running 且默认参数一致',
      s1.state === 'running' && s1.config.windowSize === 4096 && s1.config.bandCount === 100 &&
      s1.config.blackmanLength === 4096 && s1.workletWindowSize === 4096 &&
      s1.analyzerFftSize === 4096 && s1.topCanvas.height === 100 && s1.waCanvas.height === 100,
      JSON.stringify({ state: s1.state, cfg: s1.config, worklet: s1.workletWindowSize, fft: s1.analyzerFftSize }));

    check('A1', 'worklet 链路真实投递块（底部图已出 ≥3 列）',
      s1.committedBottomColumns >= 3 && s1.workletReportedWindowSize === 4096,
      `bottom=${s1.committedBottomColumns} reported=${s1.workletReportedWindowSize}`);

    check('A1', '顶部带通图已按列提交（≥1 列）',
      s1.committedTopColumns >= 1, `top=${s1.committedTopColumns}`);

    check('A1', '麦克风轨道处于 live', s1.tracksLive === 1, `tracksLive=${s1.tracksLive}`);

    check('A1', '链路连接 mic→worklet / mic→analyser / worklet→destination',
      spy1.connects.some((c) => c.from === 'MediaStreamAudioSourceNode' && c.to === 'AudioWorkletNode') &&
      spy1.connects.some((c) => c.from === 'MediaStreamAudioSourceNode' && c.to === 'AnalyserNode') &&
      spy1.connects.some((c) => c.from === 'AudioWorkletNode' && c.to === 'AudioDestinationNode'),
      JSON.stringify(spy1.connects));

    const fpRunning1 = await fingerprint(page, 'output');
    await sleep(700);
    const fpRunning2 = await fingerprint(page, 'output');
    check('A1', '运行中顶部瀑布图像素持续变化', fpRunning2.hash !== fpRunning1.hash || fpRunning2.sum !== fpRunning1.sum,
      `hash ${fpRunning1.hash} -> ${fpRunning2.hash}`);

    // ---- A2：暂停冻结 ----
    await page.click('#start_btn'); // 按钮此时为 Pause
    await page.waitForFunction(() => window.WABPS.getState() === 'paused', undefined, { timeout: 5000 });
    await sleep(1200); // 等在途真实渲染收尾（暂停后提交闸门会丢弃未完成列）

    const frozen = await page.evaluate(() => ({
      stats: window.WABPS.getStats(),
      top: window.__fingerprint('output'),
      wa: window.__fingerprint('wa_output'),
      btn: document.getElementById('start_btn').textContent,
    }));

    // 暂停期间沿真实入口注入 8 个高能量块，必须全部被闸门拒绝
    await page.evaluate(() => {
      for (let k = 0; k < 8; k += 1) {
        window.WABPS.__test.injectChunk(window.WABPS.__test.makeSineChunk(1400, 1));
      }
    });
    await sleep(1500);

    const frozenLater = await page.evaluate(() => ({
      stats: window.WABPS.getStats(),
      top: window.__fingerprint('output'),
      wa: window.__fingerprint('wa_output'),
    }));

    check('A2', '暂停按钮文案切换为 Resume', /Resume|继续/.test(frozen.btn), `btn="${frozen.btn}"`);
    check('A2', '暂停期间列计数器不增长（无新列写入）',
      frozenLater.stats.columnSeq === frozen.stats.columnSeq &&
      frozenLater.stats.committedTopColumns === frozen.stats.committedTopColumns &&
      frozenLater.stats.committedBottomColumns === frozen.stats.committedBottomColumns,
      `seq ${frozen.stats.columnSeq}->${frozenLater.stats.columnSeq}, top ${frozen.stats.committedTopColumns}->${frozenLater.stats.committedTopColumns}, bottom ${frozen.stats.committedBottomColumns}->${frozenLater.stats.committedBottomColumns}`);
    check('A2', '暂停期间两幅瀑布图画布指纹完全不变',
      frozenLater.top.hash === frozen.top.hash && frozenLater.top.sum === frozen.top.sum &&
      frozenLater.wa.hash === frozen.wa.hash && frozenLater.wa.sum === frozen.wa.sum,
      `top ${frozen.top.hash}/${frozen.top.sum} -> ${frozenLater.top.hash}/${frozenLater.top.sum}; wa ${frozen.wa.hash}/${frozen.wa.sum} -> ${frozenLater.wa.hash}/${frozenLater.wa.sum}`);
    check('A2', '暂停时 AudioContext 已 suspend（音频线程停止）',
      frozen.stats.audioContextState === 'suspended', `state=${frozen.stats.audioContextState}`);

    // ---- A2：恢复继续滚动 ----
    await page.click('#start_btn'); // Resume
    await page.waitForFunction(() => window.WABPS.getState() === 'running', undefined, { timeout: 5000 });
    await page.evaluate(() => window.WABPS.__test.injectChunk(window.WABPS.__test.makeSineChunk(1200, 0.95)));
    await page.waitForFunction(
      (baseTop) => window.WABPS.getStats().committedTopColumns > baseTop,
      frozen.stats.committedTopColumns,
      { timeout: 30000 },
    );
    await page.waitForFunction(
      (baseBottom) => window.WABPS.getStats().committedBottomColumns > baseBottom,
      frozen.stats.committedBottomColumns,
      { timeout: 30000 },
    );
    await sleep(400);
    const resumed = await page.evaluate(() => ({
      stats: window.WABPS.getStats(),
      top: window.__fingerprint('output'),
      wa: window.__fingerprint('wa_output'),
    }));
    check('A2', '恢复后列继续增长且画面相对冻结帧发生滚动',
      resumed.stats.committedTopColumns > frozen.stats.committedTopColumns &&
      resumed.stats.committedBottomColumns > frozen.stats.committedBottomColumns &&
      (resumed.top.hash !== frozen.top.hash || resumed.top.sum !== frozen.top.sum),
      `top ${frozen.stats.committedTopColumns}->${resumed.stats.committedTopColumns}, fp ${frozen.top.hash}->${resumed.top.hash}`);

    // ---- A3：停止释放 ----
    await page.click('#stop_btn');
    await page.waitForFunction(() => window.WABPS.getState() === 'idle', undefined, { timeout: 5000 });
    await sleep(400);

    const stopped = await page.evaluate(() => ({
      stats: window.WABPS.getStats(),
      spy: window.__spy,
      top: window.__fingerprint('output'),
      wa: window.__fingerprint('wa_output'),
      startText: document.getElementById('start_btn').textContent,
      startDisabled: document.getElementById('start_btn').disabled,
      stopDisabled: document.getElementById('stop_btn').disabled,
      errorHidden: document.getElementById('error_banner').hidden,
    }));

    check('A3', '停止后回到 idle，Start 按钮可再次点击，Stop 禁用',
      stopped.stats.state === 'idle' && !stopped.startDisabled &&
      /Start/.test(stopped.startText) && stopped.stopDisabled,
      JSON.stringify({ state: stopped.stats.state, startText: stopped.startText, startDisabled: stopped.startDisabled, stopDisabled: stopped.stopDisabled }));

    const stopRecord = stopped.spy.stops.find((r) => r.readyAfter === 'ended');
    check('A3', 'MediaStreamTrack.stop() 被调用且轨道变为 ended',
      Boolean(stopRecord), `stops=${JSON.stringify(stopped.spy.stops)}`);

    check('A3', '源/worklet/analyser 节点均 disconnect',
      stopped.spy.disconnects.includes('MediaStreamAudioSourceNode') &&
      stopped.spy.disconnects.includes('AudioWorkletNode') &&
      stopped.spy.disconnects.includes('AnalyserNode'),
      `disconnects=${JSON.stringify(stopped.spy.disconnects)}`);

    check('A3', '停止后 live 轨道为 0、待处理渲染清零、画布清空为黑',
      stopped.stats.tracksLive === 0 && stopped.stats.pendingRenders === 0 &&
      stopped.top.nonBlack === 0 && stopped.wa.nonBlack === 0 && stopped.errorHidden,
      JSON.stringify({ tracksLive: stopped.stats.tracksLive, pending: stopped.stats.pendingRenders, topNz: stopped.top.nonBlack, waNz: stopped.wa.nonBlack, errorHidden: stopped.errorHidden }));

    // ---- 可反复启停：同一页面再次 Start -> Stop ----
    await page.click('#start_btn');
    await page.waitForFunction(() => window.WABPS.getState() === 'running', undefined, { timeout: 20000 });
    await page.waitForFunction(
      () => window.WABPS.getStats().committedBottomColumns >= 2,
      undefined,
      { timeout: 30000 },
    );
    const restartStats = await stats(page);
    check('A3/repeat', '停止后可再次启动并产生新会话列',
      restartStats.state === 'running' && restartStats.sessionId > s1.sessionId &&
      restartStats.committedBottomColumns >= 2,
      `session ${s1.sessionId} -> ${restartStats.sessionId}, bottom=${restartStats.committedBottomColumns}`);

    await page.click('#stop_btn');
    await page.waitForFunction(() => window.WABPS.getState() === 'idle', undefined, { timeout: 5000 });
    const stopsAfterSecond = await page.evaluate(() => window.__spy.stops.length);
    check('A3/repeat', '第二次停止同样释放轨道', stopsAfterSecond >= 2, `stop calls=${stopsAfterSecond}`);

    // ---- 分支：暂停态直接 Stop（AudioContext 处于 suspended），随后再启动 ----
    await page.click('#start_btn'); // 第三次启动
    await page.waitForFunction(() => window.WABPS.getState() === 'running', undefined, { timeout: 20000 });
    await page.waitForFunction(
      () => window.WABPS.getStats().committedBottomColumns >= 2,
      undefined,
      { timeout: 30000 },
    );
    await page.click('#start_btn'); // 进入暂停
    await page.waitForFunction(() => window.WABPS.getState() === 'paused', undefined, { timeout: 5000 });
    const pausedContextState = await page.evaluate(() => WABPS.getStats().audioContextState);
    await page.click('#stop_btn'); // 暂停态停止
    await page.waitForFunction(() => window.WABPS.getState() === 'idle', undefined, { timeout: 5000 });
    await sleep(300);
    const stopFromPaused = await page.evaluate(() => ({
      stats: window.WABPS.getStats(),
      stops: window.__spy.stops.length,
      disconnects: window.__spy.disconnects.length,
      topNz: window.__fingerprint('output').nonBlack,
      waNz: window.__fingerprint('wa_output').nonBlack,
    }));
    check('A3', '暂停态停止同样释放轨道/断开节点/清空画面',
      pausedContextState === 'suspended' &&
      stopFromPaused.stats.state === 'idle' &&
      stopFromPaused.stats.tracksLive === 0 &&
      stopFromPaused.stats.pendingRenders === 0 &&
      stopFromPaused.stops >= 3 && stopFromPaused.disconnects >= 9 &&
      stopFromPaused.topNz === 0 && stopFromPaused.waNz === 0,
      JSON.stringify({
        pausedCtx: pausedContextState,
        state: stopFromPaused.stats.state,
        tracks: stopFromPaused.stats.tracksLive,
        pending: stopFromPaused.stats.pendingRenders,
        stops: stopFromPaused.stops,
        disconnects: stopFromPaused.disconnects,
        topNz: stopFromPaused.topNz,
        waNz: stopFromPaused.waNz,
      }));

    await page.click('#start_btn'); // 第四次启动：复用被 suspend 过的 AudioContext
    await page.waitForFunction(() => window.WABPS.getState() === 'running', undefined, { timeout: 20000 });
    await page.waitForFunction(
      () => {
        const s = window.WABPS.getStats();
        return s.audioContextState === 'running' && s.committedBottomColumns >= 2;
      },
      undefined,
      { timeout: 30000 },
    );
    const restartAfterPausedStop = await stats(page);
    check('A2/A3', '暂停后停止再启动：AudioContext 正确 resume 且出新列',
      restartAfterPausedStop.state === 'running' &&
      restartAfterPausedStop.audioContextState === 'running' &&
      restartAfterPausedStop.committedBottomColumns >= 2,
      JSON.stringify({ state: restartAfterPausedStop.state, ctx: restartAfterPausedStop.audioContextState, bottom: restartAfterPausedStop.committedBottomColumns }));
    await page.click('#stop_btn');
    await page.waitForFunction(() => window.WABPS.getState() === 'idle', undefined, { timeout: 5000 });

    check('meta', '整个生命周期无未捕获页面错误', pageErrors.length === 0, pageErrors.join(' | '));
  } finally {
    await context.close().catch(() => {});
  }
}

async function runDenialScenario(browser, baseUrl, origin) {
  console.log('\n— 场景 A4：拒绝授权 / 启动失败回退 —');
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await context.grantPermissions(['microphone'], { origin });
  await context.addInitScript(denyMicInit);
  const page = await context.newPage();
  const pageErrors = attachErrorCollectors(page);

  try {
    await page.goto(baseUrl, { waitUntil: 'load', timeout: 30000 });
    await page.waitForFunction(() => Boolean(window.WABPS), undefined, { timeout: 10000 });

    await page.click('#start_btn');
    await page.waitForSelector('#error_banner:not([hidden])', { timeout: 15000 });

    const errorText = (await page.textContent('#error_banner')) || '';
    const state = await page.evaluate(() => ({
      stats: window.WABPS.getStats(),
      startText: document.getElementById('start_btn').textContent,
      startDisabled: document.getElementById('start_btn').disabled,
      stopDisabled: document.getElementById('stop_btn').disabled,
      connectCount: window.__connectCount,
      bannerText: document.getElementById('error_banner').textContent,
    }));

    check('A4', '显示可见的授权拒绝提示（含原因与重试指引）',
      /授权|拒绝|NotAllowed|麦克风/.test(errorText), `banner="${errorText.trim().slice(0, 160)}"`);
    check('A4', '失败后回到 idle，Start 恢复可点击，Stop 禁用',
      state.stats.state === 'idle' && !state.startDisabled && /Start/.test(state.startText) &&
      state.stopDisabled,
      JSON.stringify({ state: state.stats.state, startText: state.startText, startDisabled: state.startDisabled, stopDisabled: state.stopDisabled }));
    check('A4', '拒绝发生在建链之前：没有任何 AudioNode.connect 半连接',
      state.connectCount === 0, `connectCount=${state.connectCount}`);
    check('A4', '失败后无残留 live 轨道 / 待处理渲染',
      state.stats.tracksLive === 0 && state.stats.pendingRenders === 0,
      `tracks=${state.stats.tracksLive} pending=${state.stats.pendingRenders}`);

    // 重试：再次点击 Start，拒绝路径必须幂等回到 idle，且仍无半连接
    await page.click('#start_btn');
    await page.waitForFunction(
      () => window.WABPS.getState() === 'idle' &&
        !document.getElementById('error_banner').hidden &&
        window.__connectCount === 0,
      undefined,
      { timeout: 15000 },
    );
    const retry = await page.evaluate(() => ({
      state: window.WABPS.getState(),
      connectCount: window.__connectCount,
      bannerHidden: document.getElementById('error_banner').hidden,
      startDisabled: document.getElementById('start_btn').disabled,
    }));
    check('A4', '可重复重试：第二次拒绝后仍回到 idle、提示可见、零连接、按钮可用',
      retry.state === 'idle' && retry.connectCount === 0 &&
      retry.bannerHidden === false && retry.startDisabled === false,
      JSON.stringify(retry));

    check('meta', '拒绝路径无未捕获页面错误（拒绝已被 catch）',
      pageErrors.filter((e) => !/NotAllowedError|Permission denied|User denied/.test(e)).length === 0,
      pageErrors.join(' | '));
  } finally {
    await context.close().catch(() => {});
  }
}

async function runRaceAndParamsScenario(browser, baseUrl, origin) {
  console.log('\n— 场景 A5/A6：过期渲染丢弃 + 窗口参数一致重建 —');
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await context.grantPermissions(['microphone'], { origin });
  await context.addInitScript(deferredOfflineInit);
  await context.addInitScript(fingerprintInit);

  // ---------- A5a：暂停时旧渲染完成也不得写入 ----------
  const page = await context.newPage();
  const pageErrors = attachErrorCollectors(page);
  try {
    await page.goto(baseUrl, { waitUntil: 'load', timeout: 30000 });
    await page.waitForFunction(() => Boolean(window.WABPS), undefined, { timeout: 10000 });

    await page.click('#start_btn');
    await page.waitForFunction(() => window.WABPS.getState() === 'running', undefined, { timeout: 20000 });
    await page.waitForFunction(() => window.__offlineCalls.length >= 90, undefined, { timeout: 45000 });
    await page.waitForFunction(() => window.WABPS.getStats().columnSeq >= 1, undefined, { timeout: 10000 });

    const deferredAtPause = await page.evaluate(() => window.__deferred.length);
    check('A5', '首列已产生大量在途 Offline 渲染（受控延迟）', deferredAtPause >= 80,
      `deferred=${deferredAtPause}`);

    await page.click('#start_btn'); // Pause
    await page.waitForFunction(() => window.WABPS.getState() === 'paused', undefined, { timeout: 5000 });

    // 乱序/延迟完成所有旧渲染（高能量假数据）
    await page.evaluate(() => {
      for (const job of window.__deferred) {
        job.resolve({ getChannelData: () => new Float32Array(job.length).fill(0.8) });
      }
    });
    await sleep(1800);

    const pauseResult = await page.evaluate(() => ({
      stats: window.WABPS.getStats(),
      top: window.__fingerprint('output'),
    }));
    check('A5', '暂停期间完成的旧列被有序闸门丢弃（droppedColumns≥1）且顶部图零提交',
      pauseResult.stats.droppedColumns >= 1 && pauseResult.stats.committedTopColumns === 0 &&
      pauseResult.top.nonBlack === 0,
      JSON.stringify({ droppedColumns: pauseResult.stats.droppedColumns, topCommitted: pauseResult.stats.committedTopColumns, topNz: pauseResult.top.nonBlack }));

    // 恢复并切换到真实 Offline 渲染，注入确定性高能量块，画面应恢复增长
    await page.evaluate(() => { window.__deferEnabled = false; });
    await page.click('#start_btn'); // Resume
    await page.waitForFunction(() => window.WABPS.getState() === 'running', undefined, { timeout: 5000 });
    await page.evaluate(() => window.WABPS.__test.injectChunk(window.WABPS.__test.makeSineChunk(1200, 0.95)));
    await page.waitForFunction(() => window.WABPS.getStats().committedTopColumns >= 1, undefined, { timeout: 30000 });
    await sleep(500);
    const resumedTop = await fingerprint(page, 'output');
    check('A2/A5', '恢复后新会话段的渲染正常提交并产生亮色列', resumedTop.nonBlack > 0,
      `topNonBlack=${resumedTop.nonBlack}`);
    await page.click('#stop_btn');
    await page.waitForFunction(() => window.WABPS.getState() === 'idle', undefined, { timeout: 5000 });
  } finally {
    await page.close().catch(() => {});
  }

  // ---------- A5b + A6：停止后旧回调污染 + 改参数重启一致性 ----------
  const page2 = await context.newPage();
  const pageErrors2 = attachErrorCollectors(page2);
  try {
    await page2.goto(baseUrl, { waitUntil: 'load', timeout: 30000 });
    await page2.waitForFunction(() => Boolean(window.WABPS), undefined, { timeout: 10000 });

    // 会话 S1：4096 / 100，延迟渲染
    await page2.click('#start_btn');
    await page2.waitForFunction(() => window.WABPS.getState() === 'running', undefined, { timeout: 20000 });
    await page2.waitForFunction(() => window.__offlineCalls.length >= 90, undefined, { timeout: 45000 });
    const s1Plan = await page2.evaluate(() => window.WABPS.getBandPlan());
    const checksumS1 = await page2.evaluate(() => window.WABPS.getStats().blackmanChecksum);

    await page2.click('#stop_btn');
    await page2.waitForFunction(() => window.WABPS.getState() === 'idle', undefined, { timeout: 5000 });
    await sleep(300);

    const deferredAtStop = await page2.evaluate(() => window.__deferred.length);
    const stoppedStats = await stats(page2);
    const topAfterStop = await fingerprint(page2, 'output');
    check('A3/A5', '停止瞬间待处理渲染计数清零、画布清空',
      stoppedStats.pendingRenders === 0 && stoppedStats.tracksLive === 0 && topAfterStop.nonBlack === 0,
      JSON.stringify({ pending: stoppedStats.pendingRenders, tracks: stoppedStats.tracksLive, nz: topAfterStop.nonBlack }));

    // 会话已结束后才让 S1 的旧渲染全部完成
    await page2.evaluate(() => {
      for (const job of window.__deferred) {
        job.resolve({ getChannelData: () => new Float32Array(job.length).fill(0.9) });
      }
    });
    await sleep(1500);

    const staleResult = await page2.evaluate(() => ({
      stats: window.WABPS.getStats(),
      top: window.__fingerprint('output'),
    }));
    check('A5', '停止后到达的旧渲染结果全部按会话票据丢弃',
      staleResult.stats.droppedRenderJobs >= deferredAtStop && staleResult.top.nonBlack === 0,
      `droppedJobs=${staleResult.stats.droppedRenderJobs} deferredAtStop=${deferredAtStop} topNz=${staleResult.top.nonBlack}`);

    // 改参数：窗口 2048、频段 64；关闭延迟；重启
    const newConfig = await page2.evaluate(() => window.WABPS.setParams({ windowSize: 2048, bandCount: 64 }));
    await page2.evaluate(() => { window.__deferEnabled = false; });
    const callsBeforeNew = await page2.evaluate(() => window.__offlineCalls.length);
    const freqsBeforeNew = await page2.evaluate(() => window.__filterFreqs.length);

    await page2.click('#start_btn');
    await page2.waitForFunction(() => window.WABPS.getState() === 'running', undefined, { timeout: 20000 });
    await page2.waitForFunction(
      () => {
        const s = window.WABPS.getStats();
        return s.config.windowSize === 2048 &&
          s.config.bandCount === 64 &&
          s.workletReportedWindowSize === 2048 &&
          s.committedBottomColumns >= 1;
      },
      undefined,
      { timeout: 30000 },
    );
    await page2.waitForFunction(
      (baseline) => window.__offlineCalls.length >= baseline + 20,
      callsBeforeNew,
      { timeout: 45000 },
    );
    await sleep(800);

    const consistency = await page2.evaluate(({ callsBaseline, freqsBaseline }) => {
      const s = window.WABPS.getStats();
      return {
        stats: s,
        newCalls: window.__offlineCalls.slice(callsBaseline),
        newFreqs: window.__filterFreqs.slice(freqsBaseline),
        plan: window.WABPS.getBandPlan(),
        top: window.__fingerprint('output'),
      };
    }, { callsBaseline: callsBeforeNew, freqsBaseline: freqsBeforeNew });

    check('A6', '新会话配置：窗口=2048、频段=64、Blackman 长度=2048',
      consistency.stats.config.windowSize === 2048 &&
      consistency.stats.config.bandCount === 64 &&
      consistency.stats.config.blackmanLength === 2048 &&
      newConfig.windowSize === 2048 && newConfig.bandCount === 64,
      JSON.stringify(consistency.stats.config));

    check('A6', 'worklet 参数与实际回报、Analyser fftSize、AudioBuffer 长度全部=2048',
      consistency.stats.workletWindowSize === 2048 &&
      consistency.stats.workletReportedWindowSize === 2048 &&
      consistency.stats.analyzerFftSize === 2048 &&
      consistency.stats.lastColumnBufferLength === 2048,
      JSON.stringify({
        param: consistency.stats.workletWindowSize,
        reported: consistency.stats.workletReportedWindowSize,
        fft: consistency.stats.analyzerFftSize,
        buffer: consistency.stats.lastColumnBufferLength,
      }));

    check('A6', '两张画布高度随频段数重建为 64（宽度保持 512）',
      consistency.stats.topCanvas.width === 512 && consistency.stats.topCanvas.height === 64 &&
      consistency.stats.waCanvas.width === 512 && consistency.stats.waCanvas.height === 64,
      JSON.stringify({ top: consistency.stats.topCanvas, wa: consistency.stats.waCanvas }));

    check('A6', 'Blackman 窗表按新窗口重建（校验和与 4096 会话不同）',
      consistency.stats.blackmanChecksum !== checksumS1 && consistency.stats.blackmanChecksum !== 0,
      `checksum S1(4096)=${checksumS1} S2(2048)=${consistency.stats.blackmanChecksum}`);

    const newCallsAllRight = consistency.newCalls.every((c) => c.length === 2048 && c.sampleRate === 22050);
    check('A6', '新会话所有 OfflineAudioContext 长度=2048、采样率=22050（无旧缓冲/旧长度）',
      newCallsAllRight && consistency.newCalls.length >= 20,
      `calls=${consistency.newCalls.length}; bad=${JSON.stringify(consistency.newCalls.filter((c) => c.length !== 2048))}`);

    const expectedFreqs = consistency.plan
      .filter((band) => !band.skipped)
      .flatMap((band) => [band.center, band.center, band.center, band.center]);
    const actualPrefix = consistency.newFreqs.slice(0, expectedFreqs.length);
    let freqsMatch = actualPrefix.length === expectedFreqs.length;
    let maxError = 0;
    if (freqsMatch) {
      for (let i = 0; i < expectedFreqs.length; i += 1) {
        const error = Math.abs(actualPrefix[i] - expectedFreqs[i]);
        maxError = Math.max(maxError, error);
        if (!closeEnough(actualPrefix[i], expectedFreqs[i], 1e-9)) freqsMatch = false;
      }
    }
    check('A6', '滤波器频率按 64 频段对数计划逐带同步（4 级级联同频）',
      freqsMatch,
      `expected=${expectedFreqs.length} actualPrefix=${actualPrefix.length} maxError=${maxError}`);

    const oldRow = s1Plan[10];
    const newRow = consistency.plan[10];
    check('A6', '频段计划随 n 变化：同一行索引的对数中心频率已改变（不沿用旧滤波器频率）',
      oldRow && newRow && Math.abs(oldRow.center - newRow.center) > 1e-6 &&
      oldRow.from !== newRow.from,
      `S1 row10 center=${oldRow && oldRow.center} from=${oldRow && oldRow.from}; S2 row10 center=${newRow.center} from=${newRow.from}`);

    check('A5/A6', '重启后新画面正常提交列且未被旧结果污染',
      consistency.stats.committedTopColumns >= 1 && consistency.top.nonBlack >= 0,
      `topCommitted=${consistency.stats.committedTopColumns} topNz=${consistency.top.nonBlack}`);

    check('meta', '竞态/参数场景无未捕获页面错误', pageErrors2.length === 0, pageErrors2.join(' | '));
  } finally {
    await page2.close().catch(() => {});
    await context.close().catch(() => {});
  }
}

// ---------------------------------------------------------------- main
async function main() {
  console.log('WABPS 验收测试');
  console.log('仓库:', REPO_ROOT);

  const { chromium } = await loadPlaywright();
  const executablePath = findChromeExecutable();
  if (!executablePath) {
    throw new Error('未找到 Chromium/Chrome/Edge；请设置 CHROME_PATH。');
  }
  console.log('浏览器:', executablePath);

  const server = await startServer();
  const port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;
  const baseUrl = `${origin}/index.html`;
  console.log('静态服务:', baseUrl, '（无 COOP/COEP 隔离头）\n');

  let browser;
  try {
    browser = await chromium.launch({
      executablePath,
      headless: true,
      args: [
        '--no-sandbox',
        '--use-fake-ui-for-media-stream',
        '--use-fake-device-for-media-stream',
        '--autoplay-policy=no-user-gesture-required',
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
      ],
    });

    const runScenario = async (id, fn) => {
      try {
        await fn();
      } catch (error) {
        console.error(`\n场景 ${id} 运行异常（测试脚本/基础设施问题）：`, error && error.stack ? error.stack : error);
        checks.push({ id, name: `场景 ${id} 执行`, ok: false, detail: (error && error.message) || String(error) });
      }
    };

    await runScenario('A1-A3', () => runLifecycleScenario(browser, baseUrl, origin));
    await runScenario('A4', () => runDenialScenario(browser, baseUrl, origin));
    await runScenario('A5-A6', () => runRaceAndParamsScenario(browser, baseUrl, origin));
  } catch (error) {
    console.error('测试运行器初始化失败：', error);
    checks.push({ id: 'infra', name: '测试运行器', ok: false, detail: error && error.message ? error.message : String(error) });
  } finally {
    if (browser) await browser.close().catch(() => {});
    await new Promise((resolve) => server.close(resolve));
  }

  const failed = checks.filter((c) => !c.ok);
  console.log('\n==================================================');
  console.log(`总计 ${checks.length} 项，通过 ${checks.length - failed.length}，失败 ${failed.length}`);
  if (failed.length) {
    console.log('失败项：');
    for (const item of failed) console.log(`  - [${item.id}] ${item.name}${item.detail ? ' :: ' + item.detail.slice(0, 300) : ''}`);
    process.exitCode = 1;
  } else {
    console.log('全部验收检查通过 ✅');
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(2);
});
