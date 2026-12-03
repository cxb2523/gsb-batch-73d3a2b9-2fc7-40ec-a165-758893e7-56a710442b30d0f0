import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SweetPlayer } from '../src/index';
import type { SweetPlayerOptions } from '../src/types';
import { saveProgress } from '../src/utils/storage';

/**
 * 进度恢复请求身份（restore request identity）回归测试。
 *
 * 覆盖任务要求的三类场景：
 *  1. 连续两次切换（画质）——只有最新一次请求生效；
 *  2. 同地址重载（公共 load / 同址画质切换 / 错误重试）——地址相同也靠请求身份区分；
 *  3. destroy 中断——迟到的 loadedmetadata 不再 seek / play，无残留监听。
 * 另含 setId 换集与断点记忆协同的用例。
 *
 * jsdom 不实现媒体加载，这里手动派发 loadedmetadata 并定义 duration 来模拟
 * "元数据到达"；play/pause/load 原型方法被 mock，避免 jsdom not-implemented 噪声。
 */

let host: HTMLDivElement;
let players: SweetPlayer[] = [];

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  host = document.createElement('div');
  document.body.appendChild(host);
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  players = [];
});

afterEach(() => {
  for (const player of players) player.destroy();
  players = [];
  host.remove();
  vi.restoreAllMocks();
});

function createPlayer(overrides: Partial<SweetPlayerOptions> = {}): SweetPlayer {
  const player = new SweetPlayer({
    container: host,
    src: '/primary.mp4',
    persist: false,
    ...overrides,
  });
  players.push(player);
  return player;
}

/** 模拟浏览器拿到元数据：给出时长并派发 loadedmetadata */
function emitLoadedMetadata(video: HTMLVideoElement, duration = 600): void {
  Object.defineProperty(video, 'duration', { configurable: true, value: duration });
  video.dispatchEvent(new Event('loadedmetadata'));
}

/** jsdom 的 paused 是只读原型 getter（恒 true），测试里直接定义实例属性模拟播放/暂停态 */
function setPaused(video: HTMLVideoElement, paused: boolean): void {
  Object.defineProperty(video, 'paused', { configurable: true, value: paused });
}

/** 打开设置面板 → 画质子菜单 */
function openQualitySubmenu(player: SweetPlayer): void {
  player.container.querySelector<HTMLElement>('.sp-settings .sp-btn')!.click();
  player.container.querySelector<HTMLElement>('.sp-settings-row[data-key="quality"]')!.click();
}

function clickQualityItem(player: SweetPlayer, label: string): void {
  const items = [...player.container.querySelectorAll<HTMLElement>('.sp-settings-sub .sp-menu-item')];
  const item = items.find((el) => el.textContent?.trim() === label);
  if (!item) {
    throw new Error(`画质项 "${label}" 不存在，实际: ${items.map((i) => i.textContent).join(' | ')}`);
  }
  item.click();
}

/** 完整模拟一次"设置 → 画质 → 选档"的 UI 切换 */
function switchQuality(player: SweetPlayer, label: string): void {
  openQualitySubmenu(player);
  clickQualityItem(player, label);
}

/** 触发视频原生 error，让错误蒙层出现并返回重试按钮 */
function showErrorRetryButton(video: HTMLVideoElement): HTMLElement {
  video.dispatchEvent(new Event('error'));
  const btn = host.querySelector<HTMLElement>('.sp-state .sp-state-btn');
  if (!btn) throw new Error('错误蒙层重试按钮未出现');
  return btn;
}

describe('场景 1：连续两次切换，以最后一次为准', () => {
  it('两次画质切换到不同地址：只有最后一次请求恢复位置并续播', () => {
    const player = createPlayer({
      src: '/episode.mp4',
      qualities: [
        { label: '标清 480P', value: '480', src: '/q-480.mp4' },
        { label: '高清 1080P', value: '1080', src: '/q-1080.mp4' },
      ],
    });
    const video = player.video;
    emitLoadedMetadata(video, 600); // 初始源 metadata 到达，消费初始链路
    vi.mocked(HTMLMediaElement.prototype.play).mockClear();

    // 模拟正在播放、看到 100s
    video.currentTime = 100;
    video.dispatchEvent(new Event('timeupdate'));
    setPaused(video, false);

    // 第一次切换 → /q-480.mp4，恢复目标 100s
    switchQuality(player, '标清 480P');
    expect(video.getAttribute('src')).toBe('/q-480.mp4');

    // 连续第二次切换：第一次的 metadata 尚未到达；位置推进到 220s
    video.currentTime = 220;
    switchQuality(player, '高清 1080P');
    expect(video.getAttribute('src')).toBe('/q-1080.mp4');

    // 最新源的 metadata 到达
    emitLoadedMetadata(video, 600);

    // 最后一次请求（220s）生效；第一次请求（100s）已随代际作废，不得写入
    expect(video.currentTime).toBe(220);
    // 只有最新一次恢复动作调用 play（旧监听在新请求开始时已 abort 移除）
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);
  });

  it('连续快速切换且 currentTime 被上一次换源重置为 0 时，用最近观测位置保留进度与暂停态', () => {
    const player = createPlayer({
      src: '/episode.mp4',
      qualities: [
        { label: '档位 A', value: 'a', src: '/a.mp4' },
        { label: '档位 B', value: 'b', src: '/b.mp4' },
      ],
    });
    const video = player.video;
    emitLoadedMetadata(video, 600);
    vi.mocked(HTMLMediaElement.prototype.play).mockClear();

    // 播放到 300s，timeupdate 记录最近位置
    video.currentTime = 300;
    video.dispatchEvent(new Event('timeupdate'));
    setPaused(video, true); // 用户处于暂停态切换画质

    switchQuality(player, '档位 A'); // 第一次捕获 live=300、paused=true
    // 真实浏览器换源后新 metadata 到达前 currentTime 被重置为 0
    video.currentTime = 0;
    switchQuality(player, '档位 B'); // 第二次不能读被重置的 0，应兜底到 300
    expect(video.getAttribute('src')).toBe('/b.mp4');

    emitLoadedMetadata(video, 600);

    expect(video.currentTime).toBe(300);
    // 暂停状态必须保留：恢复后不得自动 play
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  });
});

describe('场景 2：同一地址重复加载，只有最新一次请求生效', () => {
  it('公共 load 重复加载同一地址：load 作废前一次画质恢复请求，旧请求不 seek/续播', () => {
    const player = createPlayer({
      src: '/episode.mp4',
      qualities: [{ label: '同址高清', value: 'same', src: '/same.mp4' }],
    });
    const video = player.video;
    emitLoadedMetadata(video, 600);
    vi.mocked(HTMLMediaElement.prototype.play).mockClear();

    video.currentTime = 100;
    setPaused(video, false);
    switchQuality(player, '同址高清');
    expect(video.getAttribute('src')).toBe('/same.mp4');

    // 同一地址被公共 load 再次加载（业务手动 reload / 包装层 effect 重跑）
    player.load('/same.mp4');
    // 模拟换源后元素位置被重置
    video.currentTime = 0;

    emitLoadedMetadata(video, 600);

    // 旧画质请求目标是 100s，且新旧地址字符串完全相同——
    // 旧实现只比 currentSrc 地址，无法识别这是过期请求，会误跳回 100 并续播；
    // 现在请求身份（seq）在 load 时已作废它
    expect(video.currentTime).toBe(0);
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  });

  it('同一地址连续两次画质切换：只有最后一次的目标位置生效', () => {
    const player = createPlayer({
      src: '/episode.mp4',
      qualities: [
        { label: '档位 A', value: 'a', src: '/same.mp4' },
        { label: '档位 B', value: 'b', src: '/same.mp4' },
      ],
    });
    const video = player.video;
    emitLoadedMetadata(video, 600);
    vi.mocked(HTMLMediaElement.prototype.play).mockClear();
    setPaused(video, false);

    video.currentTime = 100;
    switchQuality(player, '档位 A');
    video.currentTime = 200;
    switchQuality(player, '档位 B');
    expect(video.getAttribute('src')).toBe('/same.mp4');

    emitLoadedMetadata(video, 600);

    expect(video.currentTime).toBe(200);
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);
  });

  it('错误重试（reload 同地址）连续两次：最后一次重试的恢复生效', () => {
    const player = createPlayer({ src: '/broken.mp4' });
    const video = player.video;
    Object.defineProperty(video, 'duration', { configurable: true, value: 600 });
    vi.mocked(HTMLMediaElement.prototype.play).mockClear();
    setPaused(video, false);

    // 第一次错误 → 蒙层重试按钮
    const retry1 = showErrorRetryButton(video);
    video.currentTime = 100;
    retry1.click(); // → reloadAndRestore(100, false) → media.reload() 同一地址

    // 第一次重试的 metadata 未到，再次出错 → 新蒙层 / 新重试按钮
    const retry2 = showErrorRetryButton(video);
    video.currentTime = 200;
    retry2.click(); // → 新请求身份，作废第一次重试

    emitLoadedMetadata(video, 600);

    expect(video.currentTime).toBe(200);
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);
  });
});

describe('场景 3：destroy 中断，无残留监听或延迟 seek', () => {
  it('destroy 中断 restore() 挂起的延迟 seek：迟到的 loadedmetadata 不再写入', () => {
    const player = createPlayer({ src: '/episode.mp4', id: 'ep-destroy-restore' });
    const video = player.video;
    Object.defineProperty(video, 'duration', { configurable: true, value: 600 });
    expect(video.readyState).toBe(0); // jsdom 初始无元数据 → restore 走等待分支

    player.restore({ time: 300 });
    expect(video.currentTime).toBe(0);

    player.destroy();
    // destroy 后 metadata 迟到（监听本应被 abort 移除）
    video.dispatchEvent(new Event('loadedmetadata'));

    expect(video.currentTime).toBe(0);
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  });

  it('destroy 中断挂起的画质切换恢复：metadata 迟到不 seek、不 play', () => {
    const player = createPlayer({
      src: '/episode.mp4',
      qualities: [{ label: 'HD', value: 'hd', src: '/hd.mp4' }],
    });
    const video = player.video;
    emitLoadedMetadata(video, 600);
    vi.mocked(HTMLMediaElement.prototype.play).mockClear();

    video.currentTime = 120;
    setPaused(video, false);
    switchQuality(player, 'HD');
    video.currentTime = 0; // 模拟换源重置

    player.destroy();
    video.dispatchEvent(new Event('loadedmetadata'));

    expect(video.currentTime).toBe(0);
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  });

  it('destroy 后残余媒体事件不再触发进度写入', () => {
    const onSaveProgress = vi.fn();
    const player = createPlayer({ src: '/episode.mp4', id: 'ep-destroy-save', onSaveProgress });
    const video = player.video;
    Object.defineProperty(video, 'duration', { configurable: true, value: 600 });
    video.currentTime = 100;
    video.dispatchEvent(new Event('pause'));
    expect(onSaveProgress).toHaveBeenLastCalledWith('ep-destroy-save', 100);

    player.destroy();
    const callsAfterDestroy = onSaveProgress.mock.calls.length;

    // 模拟 destroy 后迟到 / 残留的媒体事件
    video.dispatchEvent(new Event('loadedmetadata'));
    video.dispatchEvent(new Event('seeked'));
    video.dispatchEvent(new Event('pause'));
    window.dispatchEvent(new Event('pagehide'));

    expect(onSaveProgress.mock.calls.length).toBe(callsAfterDestroy);
  });
});

describe('断点记忆与 setId 换源协同', () => {
  it('setId 切换前先保存旧进度，且写入目标是旧 id', () => {
    const onSaveProgress = vi.fn();
    const player = createPlayer({ src: '/ep1.mp4', id: 'ep1', onSaveProgress });
    const video = player.video;
    Object.defineProperty(video, 'duration', { configurable: true, value: 600 });

    video.currentTime = 230;
    video.dispatchEvent(new Event('pause')); // 暂停即落盘
    expect(onSaveProgress).toHaveBeenLastCalledWith('ep1', 230);

    // 切换到 ep2：setId 内部必须先用旧媒体 currentTime 保存旧 id
    player.setId('ep2');
    expect(onSaveProgress).toHaveBeenLastCalledWith('ep1', 230);
    expect(onSaveProgress).not.toHaveBeenCalledWith('ep2', expect.anything());

    // 新 id 的保存链路正常工作
    video.currentTime = 50;
    video.dispatchEvent(new Event('pause'));
    expect(onSaveProgress).toHaveBeenLastCalledWith('ep2', 50);
  });

  it('setId + load 后，新 id 的断点恢复在新源上生效', () => {
    saveProgress('ep1', 230);
    saveProgress('ep2', 420);
    const player = createPlayer({ src: '/ep1.mp4', id: 'ep1' });
    const video = player.video;

    // ep1 初始 metadata → 恢复 230
    emitLoadedMetadata(video, 600);
    expect(video.currentTime).toBe(230);

    // 又看了 10s 后换集：setId 把 ep1 进度存为 240，再 load ep2
    video.currentTime = 240;
    player.setId('ep2');
    player.load('/ep2.mp4');

    // ep2 metadata → 恢复 ep2 自己的 420，而不是 ep1 的 240/230
    emitLoadedMetadata(video, 600);
    expect(video.currentTime).toBe(420);
  });

  it('旧 id 挂起的恢复未触发时就 setId：旧恢复不得在新源上执行', () => {
    saveProgress('ep1', 230);
    // ep2 无记录
    const player = createPlayer({ src: '/ep1.mp4', id: 'ep1' });
    const video = player.video;
    Object.defineProperty(video, 'duration', { configurable: true, value: 600 });

    // 刻意不派发 ep1 的 loadedmetadata：旧 id 的恢复监听仍挂起
    player.setId('ep2');
    player.load('/ep2.mp4');
    emitLoadedMetadata(video, 600);

    // ep2 没有保存进度 → 保持 0；若旧 ep1 恢复残留，会误跳到 230
    expect(video.currentTime).toBe(0);
  });

  it('setId 与同地址换源叠加：旧画质恢复请求即使地址相同也被作废', () => {
    const player = createPlayer({
      src: '/episode.mp4',
      id: 'ep1',
      qualities: [{ label: 'HD', value: 'hd', src: '/shared.mp4' }],
    });
    const video = player.video;
    emitLoadedMetadata(video, 600); // 消费初始 id 恢复链路（无存储记录）
    vi.mocked(HTMLMediaElement.prototype.play).mockClear();

    video.currentTime = 100;
    setPaused(video, false);
    switchQuality(player, 'HD'); // 挂起请求 R：/shared.mp4 @100 续播
    video.currentTime = 0;

    // 换集且新集地址恰好等于画质源地址——旧的地址校验无法区分
    player.setId('ep2');
    player.load('/shared.mp4');

    emitLoadedMetadata(video, 600);

    // R 已被 setId 与 load 双重作废：不得跳回 100，不得续播
    expect(video.currentTime).toBe(0);
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  });
});
