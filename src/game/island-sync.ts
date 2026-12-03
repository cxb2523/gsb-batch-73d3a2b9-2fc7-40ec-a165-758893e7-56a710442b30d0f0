/**
 * 扩岛（islandTier 提升）后的再校验：纯逻辑、不依赖 DOM，可在 Node 中完整测试。
 *
 * 扩岛会改变地形（边长外扩、个别旧格还可能从陆地变成水），因此必须让
 * “核心状态 → 场景组装 → 渲染 → 相机”这条链路重新对齐：
 *  - 正在进行的行走目标：落点按新地形重判，落入水中则取消；
 *  - 悬停格：非编辑态下落点非法（水且不可钓鱼）则清空；
 *  - 编辑摆放/移动：按新地形重新校验，非法则取消（摆放沿用购买退款逻辑）；
 *  - 相机：通过 FocusGate 保证每次扩岛只重新聚焦一次，之后的手动平移/缩放不被覆盖。
 */
import type { GameState } from '../core/types';
import { isFishable, isLand, terrainAt } from '../core/island';
import { canPlace } from '../core/build';
import { refundBuilding } from '../core/economy';
import { terrainKey } from '../render/terrain-cache';

export interface WalkTarget {
  x: number;
  y: number;
  cb: (() => void) | null;
}

export interface HoverTile {
  tx: number;
  ty: number;
}

export interface EditState {
  /** 摆放新建筑（已付费，取消需退款） */
  placing: string | null;
  /** 移动已有摆放 */
  movingUid: number | null;
  active: boolean;
}

export interface RevalidationResult {
  /** 行走目标是否被取消（新地形下落点非法） */
  walkCancelled: boolean;
  /** 悬停格是否被清空 */
  hoverCleared: boolean;
  /** 摆放被取消并退款的建筑 defId */
  placingCancelled: string | null;
  /** 移动建筑被取消的 uid（建筑本身保留在原位） */
  movingCancelledUid: number | null;
}

/**
 * 扩岛后对暂存交互状态做一次再校验，直接就地修改传入的对象。
 * 编辑摆放非法时沿用现有“取消 + 退款”逻辑（refundBuilding）。
 */
export function revalidateAfterExpand(
  state: GameState,
  walkTarget: WalkTarget | null,
  hover: HoverTile | null,
  edit: EditState,
): RevalidationResult {
  const result: RevalidationResult = {
    walkCancelled: false,
    hoverCleared: false,
    placingCancelled: null,
    movingCancelledUid: null,
  };

  // 1) 正在进行的行走目标：目标格按新地形重判，落水则取消（回调不再触发）。
  //    这里只给出判定结果，由调用方清空自己的 walkTarget 引用。
  if (walkTarget && !isLand(state, Math.round(walkTarget.x), Math.round(walkTarget.y))) {
    result.walkCancelled = true;
  }

  // 2) 悬停格：按新地形重判（注意保留原始 hover 引用供第 3 步编辑校验使用）
  if (hover) {
    if (edit.placing) {
      if (!canPlace(state, edit.placing, hover.tx, hover.ty)) {
        result.hoverCleared = true;
      }
    } else if (edit.movingUid !== null) {
      if (!canPlace(state, placementDefId(state, edit.movingUid), hover.tx, hover.ty, edit.movingUid)) {
        result.hoverCleared = true;
      }
    } else if (
      terrainAt(state, hover.tx, hover.ty) === 'water' &&
      !isFishable(state, hover.tx, hover.ty)
    ) {
      result.hoverCleared = true;
    }
  }

  // 3) 编辑态：摆放/移动按新地形重新校验。
  //    鼠标已离开画布（无悬停格）时不立即取消 —— 没有可判定的落点，
  //    下一次 pointermove 会随新悬停格重新校验；有悬停格且非法才取消。
  if (edit.placing && hover) {
    const defId = edit.placing;
    if (!canPlace(state, defId, hover.tx, hover.ty)) {
      refundBuilding(state, defId);
      edit.placing = null;
      result.placingCancelled = defId;
    }
  }
  if (edit.movingUid !== null && hover) {
    const uid = edit.movingUid;
    if (!canPlace(state, placementDefId(state, uid), hover.tx, hover.ty, uid)) {
      edit.movingUid = null;
      result.movingCancelledUid = uid;
    }
  }

  return result;
}

function placementDefId(state: GameState, uid: number): string {
  const pl = state.placements.find((p) => p.uid === uid);
  return pl ? pl.defId : '';
}

/**
 * 相机聚焦闸门：同一座岛（同 seed+tier）只允许重新聚焦一次。
 * 扩岛导致 terrainKey 变化时放行一次；之后玩家手动平移/缩放只改相机参数，
 * 键不变，observe 返回 false，主循环不会再覆盖玩家视角。
 */
export class CameraFocusGate {
  private lastKey: string | null = null;

  /** 首次观察到某座岛时也视为需要聚焦（返回 true 并记住键） */
  observe(seed: number, tier: number): boolean {
    const key = terrainKey(seed, tier);
    if (this.lastKey === key) return false;
    this.lastKey = key;
    return true;
  }

  /** 当前记住的地形键（测试用） */
  currentKey(): string | null {
    return this.lastKey;
  }
}
