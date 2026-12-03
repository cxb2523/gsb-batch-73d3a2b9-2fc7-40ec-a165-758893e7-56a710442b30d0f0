/**
 * 渲染层地形缓存：以 (seed, islandTier) 为键复用同一份地形网格。
 *
 * 与 core/island 的生成缓存不同，这里记录“当前正在画的是哪座岛”：
 * 同 seed 同 tier 直接复用，seed 或 tier 任一变化都必须失效重建，
 * 绝不能在扩岛后继续画旧 tier 的网格。
 * 本模块不依赖 DOM，可在 Node 测试中直接验证。
 */
import { buildTerrain, islandSize } from '../core/island';
import type { Terrain } from '../core/types';

export function terrainKey(seed: number, tier: number): string {
  return `${seed}:${tier}`;
}

export class TerrainCache {
  private key: string | null = null;
  private terrain: Terrain[][] = [];

  /**
   * 取得 (seed, tier) 对应的地形；与当前缓存一致时复用同一引用，
   * 键变化（含 tier 提升）时重建并替换旧地形。
   */
  get(seed: number, tier: number): Terrain[][] {
    const key = terrainKey(seed, tier);
    if (this.key === key && this.terrain.length > 0) return this.terrain;
    this.terrain = buildTerrain(seed, tier);
    this.key = key;
    return this.terrain;
  }

  /** 当前缓存对应的键（测试用） */
  currentKey(): string | null {
    return this.key;
  }

  /** 当前缓存地形边长；未初始化返回 0 */
  size(): number {
    return this.terrain.length;
  }

  /** 边长期望（便于外部做裁剪边界） */
  static sizeOf(tier: number): number {
    return islandSize(tier);
  }
}
