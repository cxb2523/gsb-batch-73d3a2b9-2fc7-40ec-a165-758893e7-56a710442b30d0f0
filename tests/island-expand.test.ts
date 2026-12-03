/**
 * 扩岛贯通链路测试：核心状态 → 场景组装 → 渲染地形 → 相机聚焦 → 交互再校验。
 * 全部为不依赖 DOM 的纯逻辑测试（render 层的 TerrainCache 同样可在 Node 验证）。
 */
import { describe, expect, it } from 'vitest';
import { makeGame, NOW } from './helpers';
import { buildTerrain, isFishable, islandSize, terrainAt } from '../src/core/island';
import { canPlace, expandIsland, placeBuilding } from '../src/core/build';
import { buyBuilding } from '../src/core/economy';
import { buildingDef } from '../src/core/registry';
import { sceneFromState, type RenderScene } from '../src/render/renderer';
import { TerrainCache, terrainKey } from '../src/render/terrain-cache';
import {
  CameraFocusGate, revalidateAfterExpand, type EditState, type HoverTile, type WalkTarget,
} from '../src/game/island-sync';

/** 把存档推进到可扩岛状态并完成一次扩建，返回扩建后的 state */
function expandedGame(): ReturnType<typeof makeGame> {
  const state = makeGame();
  state.player.level = 10;
  state.player.coins = 100_000;
  const result = expandIsland(state, NOW);
  expect(result.ok).toBe(true);
  expect(state.islandTier).toBe(2);
  return state;
}

/** 找一个 tier1 是草地、扩建到 tier2 后变成水的格（扩岛确实会改变旧格地形） */
function findGrassToWaterFlip(seed = 12345): { x: number; y: number } {
  const before = buildTerrain(seed, 1);
  const after = buildTerrain(seed, 2);
  for (let y = 0; y < before.length; y++) {
    for (let x = 0; x < before.length; x++) {
      if (before[y][x] === 'grass' && after[y][x] === 'water') return { x, y };
    }
  }
  // 个别随机种子没有翻转格时换种子找，保证测试稳定
  for (let s = 1; s < 200; s++) {
    const b = buildTerrain(s, 1);
    const a = buildTerrain(s, 2);
    for (let y = 0; y < b.length; y++) {
      for (let x = 0; x < b.length; x++) {
        if (b[y][x] === 'grass' && a[y][x] === 'water') return { x, y };
      }
    }
  }
  throw new Error('no grass->water flip found');
}

/**
 * 找一个扩建后不再能放小屋的旧草地格。
 * 非路径建筑只能放在草地上：扩建把旧草地外推成沙滩/海水后 canPlace 即为 false，
 * 这正是“编辑态扩建后非法摆放被取消”的现实触发条件。
 */
function findUnplaceableGrassFlip(
  state: ReturnType<typeof makeGame>,
): { x: number; y: number } {
  const before = buildTerrain(state.seed, 1);
  for (let y = 0; y < before.length; y++) {
    for (let x = 0; x < before.length; x++) {
      if (before[y][x] === 'grass' && !canPlace(state, 'bld_hut', x, y)) {
        return { x, y };
      }
    }
  }
  throw new Error(`no unplaceable grass flip found for seed ${state.seed}`);
}

describe('扩建后地形与场景/渲染更新', () => {
  it('扩建后 sceneFromState 携带新 tier，渲染地形缓存按 tier 失效重建', () => {
    const state = expandedGame();

    // 场景组装看到的是新 tier
    const scene: RenderScene = sceneFromState(state);
    expect(scene.islandTier).toBe(2);
    expect(scene.seed).toBe(state.seed);

    // 渲染器地形缓存：同 seed+tier 复用同一引用
    const cache = new TerrainCache();
    const t1 = cache.get(state.seed, 1);
    const t1Again = cache.get(state.seed, 1);
    expect(t1Again).toBe(t1);
    expect(t1.length).toBe(islandSize(1));
    expect(cache.currentKey()).toBe(terrainKey(state.seed, 1));

    // tier 变化必须失效重建，不能继续画旧地形
    const t2 = cache.get(state.seed, 2);
    expect(t2).not.toBe(t1);
    expect(t2.length).toBe(islandSize(2));
    expect(cache.size()).toBe(islandSize(2));
    expect(cache.currentKey()).toBe(terrainKey(state.seed, 2));
    // 新缓存的尺寸与扩建后的场景一致（新扩出的地块进入可绘制范围）
    expect(t2.length).toBeGreaterThan(t1.length);

    // 同 seed 同 tier 再次取仍复用
    expect(cache.get(state.seed, 2)).toBe(t2);
  });

  it('不同 seed 即使 tier 相同也不复用', () => {
    const cache = new TerrainCache();
    const a = cache.get(111, 1);
    const b = cache.get(222, 1);
    expect(b).not.toBe(a);
    expect(cache.currentKey()).toBe(terrainKey(222, 1));
  });

  it('扩建后新尺寸内的格可通过 terrainAt 查询，旧尺寸外不再是越界水', () => {
    const state = expandedGame();
    const newSize = islandSize(2);
    const oldSize = islandSize(1);
    expect(newSize).toBeGreaterThan(oldSize);
    // 新扩出的坐标现在落在网格内（返回具体地形而不是越界 water）
    const edge = terrainAt(state, newSize - 2, newSize - 2);
    expect(['grass', 'sand', 'water']).toContain(edge);
  });
});

describe('相机聚焦闸门：tier 未变时不重复聚焦', () => {
  it('同一 (seed, tier) 只放行一次，扩岛放行一次，手动平移/缩放不被覆盖', () => {
    const gate = new CameraFocusGate();
    const seed = 777;

    // 首次观察需要聚焦（对应 App 构造时的居中）
    expect(gate.observe(seed, 1)).toBe(true);
    expect(gate.currentKey()).toBe(terrainKey(seed, 1));
    // tier 未变：主循环每帧 observe 都返回 false → 不重复聚焦
    expect(gate.observe(seed, 1)).toBe(false);
    expect(gate.observe(seed, 1)).toBe(false);

    // 玩家手动平移/缩放只改相机参数，不改 terrainKey，依旧不触发聚焦
    expect(gate.observe(seed, 1)).toBe(false);

    // 扩岛后 tier 变化：放行且仅放行一次重新对准新岛中心
    expect(gate.observe(seed, 2)).toBe(true);
    expect(gate.currentKey()).toBe(terrainKey(seed, 2));
    expect(gate.observe(seed, 2)).toBe(false);
    expect(gate.observe(seed, 2)).toBe(false);

    // 再扩一级同样只聚焦一次
    expect(gate.observe(seed, 3)).toBe(true);
    expect(gate.observe(seed, 3)).toBe(false);
  });

  it('扩建失败（tier 未变）不会触发重新聚焦', () => {
    const gate = new CameraFocusGate();
    const state = makeGame(); // 等级/金币不足，扩建失败
    gate.observe(state.seed, state.islandTier);
    const result = expandIsland(state, NOW);
    expect(result.ok).toBe(false);
    expect(state.islandTier).toBe(1);
    expect(gate.observe(state.seed, state.islandTier)).toBe(false);
  });
});

describe('扩建后行走目标与悬停格按新地形再判定', () => {
  it('行走目标落入新水域则取消，合法陆地目标保留', () => {
    const state = expandedGame();
    const flip = findGrassToWaterFlip(state.seed);
    // 前置条件：该格扩建后确实是水
    expect(terrainAt(state, flip.x, flip.y)).toBe('water');

    const walk: WalkTarget = { x: flip.x, y: flip.y, cb: () => {} };
    const result = revalidateAfterExpand(state, walk, null, { placing: null, movingUid: null, active: false });
    expect(result.walkCancelled).toBe(true);

    // 岛上中心仍是草地：合法目标保留
    const c = Math.floor(islandSize(1) / 2);
    expect(terrainAt(state, c, c)).toBe('grass');
    const safeWalk: WalkTarget = { x: c, y: c, cb: () => {} };
    const ok = revalidateAfterExpand(state, safeWalk, null, { placing: null, movingUid: null, active: false });
    expect(ok.walkCancelled).toBe(false);
  });

  it('悬停格变为不可钓鱼的水域则清空，可钓鱼/陆地悬停保留', () => {
    const state = expandedGame();

    // 扩建后岛外深水格：是水且不可钓鱼 → 悬停非法
    const size = islandSize(2);
    const deepWater = { tx: 0, ty: 0 };
    expect(terrainAt(state, deepWater.tx, deepWater.ty)).toBe('water');
    expect(isFishable(state, deepWater.tx, deepWater.ty)).toBe(false);
    const r1 = revalidateAfterExpand(
      state, null, deepWater, { placing: null, movingUid: null, active: false },
    );
    expect(r1.hoverCleared).toBe(true);

    // 陆地中心悬停保留
    const c = Math.floor(islandSize(1) / 2);
    const goodHover: HoverTile = { tx: c, ty: c };
    const r2 = revalidateAfterExpand(state, null, goodHover, { placing: null, movingUid: null, active: false });
    expect(r2.hoverCleared).toBe(false);

    // 岸边可钓鱼水格同样保留（钓鱼落点合法）
    let fishable: HoverTile | null = null;
    for (let y = 0; y < size && !fishable; y++) {
      for (let x = 0; x < size && !fishable; x++) {
        if (isFishable(state, x, y)) fishable = { tx: x, ty: y };
      }
    }
    expect(fishable).not.toBeNull();
    const r3 = revalidateAfterExpand(state, null, fishable!, { placing: null, movingUid: null, active: false });
    expect(r3.hoverCleared).toBe(false);
  });
});

describe('编辑态扩建后非法摆放被取消并退款', () => {
  it('摆放中的建筑在新地形下非法 → 取消并按购买价退款', () => {
    const state = expandedGame();
    const spot = findUnplaceableGrassFlip(state);
    expect(buyBuilding(state, 'bld_hut').ok).toBe(true);
    const coinsAfterBuy = state.player.coins;
    const edit: EditState = { placing: 'bld_hut', movingUid: null, active: true };
    const hover: HoverTile = { tx: spot.x, ty: spot.y };
    // 前置条件：新地形下该格确实不能放小屋
    expect(canPlace(state, 'bld_hut', spot.x, spot.y)).toBe(false);

    const result = revalidateAfterExpand(state, null, hover, edit);
    expect(result.placingCancelled).toBe('bld_hut');
    expect(edit.placing).toBeNull();
    expect(edit.active).toBe(true); // 仅取消本次摆放，编辑模式本身保持开启
    // 沿用现有取消逻辑：全额退还购买款
    expect(state.player.coins).toBe(coinsAfterBuy + buildingDef('bld_hut').price);
  });

  it('摆放中的建筑在新地形下仍合法 → 保留不退款', () => {
    const state = expandedGame();
    expect(buyBuilding(state, 'bld_hut').ok).toBe(true);
    const coins = state.player.coins;
    const c = Math.floor(islandSize(1) / 2);
    const edit: EditState = { placing: 'bld_hut', movingUid: null, active: true };

    const result = revalidateAfterExpand(state, null, { tx: c, ty: c }, edit);
    expect(result.placingCancelled).toBeNull();
    expect(edit.placing).toBe('bld_hut');
    expect(state.player.coins).toBe(coins);
  });

  it('移动建筑在新地形下非法 → 取消移动（建筑留在原位，不退款）', () => {
    const state = expandedGame();
    const c = Math.floor(islandSize(1) / 2);
    // 中心放一间小屋，模拟玩家正在移动它，悬停到扩建后已不能放建筑的旧草地
    expect(placeBuilding(state, 'bld_hut', c, c).ok).toBe(true);
    const uid = state.placements[0].uid;
    const coins = state.player.coins;
    const spot = findUnplaceableGrassFlip(state);
    expect(canPlace(state, 'bld_hut', spot.x, spot.y, uid)).toBe(false);
    const edit: EditState = { placing: null, movingUid: uid, active: true };

    const result = revalidateAfterExpand(state, null, { tx: spot.x, ty: spot.y }, edit);
    expect(result.movingCancelledUid).toBe(uid);
    expect(edit.movingUid).toBeNull();
    // 建筑本身仍在原位，移动取消不涉及退款
    expect(state.placements.some((p) => p.uid === uid)).toBe(true);
    expect(state.player.coins).toBe(coins);
  });
});
