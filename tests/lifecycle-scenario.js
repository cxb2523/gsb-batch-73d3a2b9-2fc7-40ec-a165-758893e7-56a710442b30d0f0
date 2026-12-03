/**
 * Browser-side lifecycle verification scenario for the viewport culling /
 * container subtree mount-unmount consistency fix.
 *
 * This module imports the REAL application modules (state store, render
 * coordinator, commands, component renderers) and drives the exact same
 * event paths used by the editor:
 *   - CreateCommand / DeleteCommand / undo() -> objects-changed events
 *   - updateView()                              -> view-changed -> culling
 *   - addPage() / selectPage()                  -> page-changed -> clear+cull
 *   - deleteSelection()                         -> the keyboard/context-menu delete path
 *
 * It is framework-free and runs inside a real browser; every assertion is
 * based on actual mounted DOM nodes and the render module's cache.
 *
 * The result is returned as a plain object and also published on
 * window.__VERIFICATION_RESULT__ by the harness page.
 */

import {
  state,
  getObjects,
  getObjectById,
  setSelection,
  updateObjectProperties,
  updateView,
  addPage,
  selectPage
} from '../scripts/state.js';
import {
  initRenderCoordinator,
  executeViewportCulling,
  getElementCacheIds,
  isObjectCached,
  getRenderCacheAudit
} from '../scripts/render.js';
import { executeCommand, CreateCommand, undo } from '../scripts/history.js';
import { deleteSelection } from '../scripts/contextmenu.js';
import { groupSelection, ungroupSelection } from '../scripts/group.js';

// Self-register the component renderers used by the scenario (same modules
// that scripts/app.js imports for the real editor).
import '../components/group.js';
import '../components/rectangle.js';
import '../components/text.js';
import '../components/button.js';

const GID = 'verify-group-1';
const C_RECT = 'verify-child-rect';
const C_TEXT = 'verify-child-text';
const STANDALONE = 'verify-standalone';
const HIDDEN_TOP = 'verify-hidden-top';

const SPREAD_NEAR = 'verify-spread-near';
const SPREAD_FAR_RIGHT = 'verify-spread-far-right';
const SPREAD_FAR_BOTTOM = 'verify-spread-far-bottom';

function canvasLayer() {
  return document.getElementById('canvas-objects-layer');
}

function componentCountInLayer(id) {
  return canvasLayer().querySelectorAll(`.wc-component[data-id="${id}"]`).length;
}

function canvasComponentIds() {
  return Array.from(
    canvasLayer().querySelectorAll('.wc-component[data-id]')
  ).map((node) => node.getAttribute('data-id'));
}

function cacheIds() {
  return getElementCacheIds();
}

function makeBaseObjects() {
  const group = {
    id: GID,
    type: 'group',
    name: 'Verify Group',
    x: 120,
    y: 120,
    width: 320,
    height: 220,
    rotation: 0,
    fill: 'transparent',
    opacity: 1,
    border: null,
    borderRadius: 0,
    parentId: null,
    childIds: [C_RECT, C_TEXT],
    constraints: {},
    metadata: {}
  };

  const childRect = {
    id: C_RECT,
    type: 'rectangle',
    name: 'Child Rect',
    x: 160,
    y: 160,
    width: 120,
    height: 80,
    rotation: 0,
    fill: '#ffffff',
    opacity: 1,
    border: { color: '#475569', width: 1, style: 'solid' },
    borderRadius: 4,
    parentId: GID,
    childIds: null,
    constraints: {},
    metadata: {}
  };

  const childText = {
    id: C_TEXT,
    type: 'text',
    name: 'Child Text',
    x: 170,
    y: 262,
    width: 240,
    height: 40,
    rotation: 0,
    text: 'Group child text',
    fill: 'transparent',
    opacity: 1,
    border: null,
    borderRadius: 0,
    parentId: GID,
    childIds: null,
    constraints: { fontSize: 16, fontFamily: 'system-ui', textAlign: 'left', lineHeight: 1.4, fontWeight: 'regular' },
    metadata: {}
  };

  const standalone = {
    id: STANDALONE,
    type: 'rectangle',
    name: 'Standalone',
    x: 900,
    y: 600,
    width: 160,
    height: 100,
    rotation: 0,
    fill: '#f8fafc',
    opacity: 1,
    border: { color: '#334155', width: 1, style: 'solid' },
    borderRadius: 6,
    parentId: null,
    childIds: null,
    constraints: {},
    metadata: {}
  };

  return [group, childRect, childText, standalone];
}

function makeHiddenTop() {
  return {
    id: HIDDEN_TOP,
    type: 'rectangle',
    name: 'Hidden Top',
    x: 520,
    y: 520,
    width: 140,
    height: 90,
    rotation: 0,
    fill: '#fde68a',
    opacity: 1,
    border: { color: '#92400e', width: 1, style: 'solid' },
    borderRadius: 4,
    parentId: null,
    childIds: null,
    constraints: {},
    metadata: {}
  };
}

function makeSpreadObjects() {
  return [
    {
      id: SPREAD_NEAR, type: 'rectangle', name: 'Spread Near',
      x: 40, y: 40, width: 100, height: 60, rotation: 0,
      fill: '#dcfce7', opacity: 1, border: { color: '#166534', width: 1, style: 'solid' },
      borderRadius: 2, parentId: null, childIds: null, constraints: {}, metadata: {}
    },
    {
      id: SPREAD_FAR_RIGHT, type: 'rectangle', name: 'Spread Far Right',
      x: 3200, y: 40, width: 200, height: 60, rotation: 0,
      fill: '#dbeafe', opacity: 1, border: { color: '#1e40af', width: 1, style: 'solid' },
      borderRadius: 2, parentId: null, childIds: null, constraints: {}, metadata: {}
    },
    {
      id: SPREAD_FAR_BOTTOM, type: 'rectangle', name: 'Spread Far Bottom',
      x: 40, y: 3200, width: 100, height: 200, rotation: 0,
      fill: '#fce7f3', opacity: 1, border: { color: '#9d174d', width: 1, style: 'solid' },
      borderRadius: 2, parentId: null, childIds: null, constraints: {}, metadata: {}
    }
  ];
}

/**
 * Runs the full A1-A6 acceptance scenario in the current page.
 * @returns {Promise<{ok:boolean, checks:Array, audits:Array}>}
 */
export async function runLifecycleChecks() {
  const checks = [];
  const audits = [];

  function check(id, name, condition, detail = '') {
    const ok = Boolean(condition);
    checks.push({ id, name, ok, detail: detail === undefined ? '' : String(detail) });
    if (!ok) {
      // Surface failures immediately in the console as well.
      console.error(`[lifecycle-verify] FAIL ${id}: ${name}`, detail);
    }
    return ok;
  }

  function audit(label) {
    const result = getRenderCacheAudit();
    audits.push({ label, ...result });
    check(
      `audit:${label}`,
      `缓存/DOM 一致性审计（${label}）`,
      result.ok,
      result.ok ? `cache=${result.cacheSize} dom=${result.domComponentCount}` : result.problems.join('; ')
    );
    return result;
  }

  function assertSubtreeMountedOnce(label) {
    check(`${label}:group-count`, `[${label}] 分组根元素在 DOM 中恰好 1 个`, componentCountInLayer(GID) === 1,
      `count=${componentCountInLayer(GID)}`);
    check(`${label}:rect-count`, `[${label}] 子矩形在 DOM 中恰好 1 个`, componentCountInLayer(C_RECT) === 1,
      `count=${componentCountInLayer(C_RECT)}`);
    check(`${label}:text-count`, `[${label}] 子文本在 DOM 中恰好 1 个`, componentCountInLayer(C_TEXT) === 1,
      `count=${componentCountInLayer(C_TEXT)}`);
    check(`${label}:cache-has-all`, `[${label}] 父与子 id 均在缓存中`,
      [GID, C_RECT, C_TEXT].every(isObjectCached),
      `cache=[${cacheIds().join(',')}]`);
    const groupEl = canvasLayer().querySelector(`.wc-component[data-id="${GID}"]`);
    check(`${label}:nesting`, `[${label}] 子元素挂载在分组根节点内部`,
      Boolean(groupEl && groupEl.querySelector(`.wc-component[data-id="${C_RECT}"]`) &&
        groupEl.querySelector(`.wc-component[data-id="${C_TEXT}"]`)),
      'children not nested inside group root');
  }

  function assertSubtreeAbsent(label) {
    check(`${label}:dom-absent`, `[${label}] 分组及子元素均不在画布 DOM 中`,
      [GID, C_RECT, C_TEXT].every((id) => componentCountInLayer(id) === 0),
      `counts=${[GID, C_RECT, C_TEXT].map((id) => `${id}:${componentCountInLayer(id)}`).join(',')}`);
    check(`${label}:cache-absent`, `[${label}] 缓存中无分组/子元素条目（无孤儿）`,
      [GID, C_RECT, C_TEXT].every((id) => !isObjectCached(id)),
      `cache=[${cacheIds().join(',')}]`);
  }

  try {
    // The harness page provides a real laid-out viewport shell.
    const viewport = document.getElementById('canvas-scroll-container');
    check('env:viewport', '验证页存在真实布局的视口容器', Boolean(viewport),
      viewport ? `client=${viewport.clientWidth}x${viewport.clientHeight}` : 'missing');

    // Subscribe the real render coordinator (same wiring as scripts/app.js).
    initRenderCoordinator();

    // Reset the in-memory store to a deterministic single empty page even if
    // the host page happened to share state with another run.
    state.pages = [{ id: 'page-default', name: 'Page 1', objects: [] }];
    state.activePageId = 'page-default';
    state.selection = [];
    state.view = { zoom: 1.0, panX: 0, panY: 0 };
    executeViewportCulling();

    // ---------------------------------------------------------------------
    // Setup: a group with two children + one standalone top-level object.
    // ---------------------------------------------------------------------
    executeCommand(new CreateCommand(makeBaseObjects()));
    executeViewportCulling();

    assertSubtreeMountedOnce('initial');
    check('initial:standalone-mounted', '初始视口内的独立顶层对象已挂载',
      componentCountInLayer(STANDALONE) === 1 && isObjectCached(STANDALONE),
      `dom=${componentCountInLayer(STANDALONE)} cached=${isObjectCached(STANDALONE)}`);
    audit('initial-mounted');

    // ---------------------------------------------------------------------
    // A1: pan the group completely out of the viewport.
    // Viewport is 1280x800; culling buffer is 200 canvas units.
    // panX=-2400 -> canvas visible interval starts at 2200; group spans 120..440.
    // ---------------------------------------------------------------------
    updateView({ zoom: 1, panX: -2400, panY: 0 });
    assertSubtreeAbsent('A1-panned-out');
    check('A1:standalone-also-culled', '远处独立对象同样被裁剪卸载',
      componentCountInLayer(STANDALONE) === 0 && !isObjectCached(STANDALONE),
      `dom=${componentCountInLayer(STANDALONE)} cached=${isObjectCached(STANDALONE)}`);
    audit('A1-culled-out');

    // ---------------------------------------------------------------------
    // While the subtree is culled, mutate a child's state through the real
    // state update path (nested modify -> patchObject must not resurrect or
    // patch stale detached nodes).
    // ---------------------------------------------------------------------
    let mutateThrew = false;
    try {
      updateObjectProperties({ [C_TEXT]: { text: 'UPDATED while offscreen' } });
    } catch (err) {
      mutateThrew = true;
      console.error('[lifecycle-verify] mutate-while-culled threw', err);
    }
    check('A1:mutate-while-culled', '离屏期间修改子对象状态不抛异常', !mutateThrew);
    check('A1:mutation-applied-to-state', '离屏期间子对象状态已更新',
      getObjectById(C_TEXT) && getObjectById(C_TEXT).text === 'UPDATED while offscreen');
    audit('A1-after-nested-modify');

    // ---------------------------------------------------------------------
    // A2: pan back -> the whole subtree must be rebuilt from current state,
    // exactly once per id, with no stale/duplicate nodes.
    // ---------------------------------------------------------------------
    updateView({ zoom: 1, panX: 0, panY: 0 });
    assertSubtreeMountedOnce('A2-panned-back');
    // The text component root itself carries both `wc-component` and `wc-text`.
    const rebuiltTextEl = canvasLayer().querySelector(`.wc-component[data-id="${C_TEXT}"]`);
    const rebuiltText = rebuiltTextEl ? rebuiltTextEl.textContent || '' : '';
    check('A2:rebuilt-with-current-state', '重建后的子树反映离屏期间的最新状态',
      Boolean(rebuiltTextEl) && rebuiltText.includes('UPDATED while offscreen'),
      `text="${rebuiltTextEl ? rebuiltText.slice(0, 80) : '<missing>'}"`);
    audit('A2-rebuilt');

    // Explicit duplicate scan across the whole canvas layer.
    const allIds = canvasComponentIds();
    const duplicates = allIds.filter((id, i) => allIds.indexOf(id) !== i);
    check('A2:no-duplicate-nodes', '画布层内不存在任何重复 data-id 节点',
      duplicates.length === 0, `duplicates=[${Array.from(new Set(duplicates)).join(',')}]`);

    // ---------------------------------------------------------------------
    // A3: select the group and delete it through the real deleteSelection()
    // path (keyboard Delete / context menu). Parent + child cache entries
    // and DOM nodes must all be gone.
    // ---------------------------------------------------------------------
    setSelection([GID]);
    deleteSelection();

    check('A3:group-data-removed', '分组对象已从页面数据删除', !getObjectById(GID));
    assertSubtreeAbsent('A3-after-delete');
    audit('A3-after-delete');

    // Undo the delete via the real history path (same function the editor's
    // Ctrl+Z shortcut calls). The exported undo() performs the command but
    // does not return a boolean, so assert on the restored state/DOM below.
    undo();
    check('A3:undo-restores-group-data', '撤销删除后分组容器数据恢复', Boolean(getObjectById(GID)));
    executeViewportCulling();
    assertSubtreeMountedOnce('A3-undo-restored');
    audit('A3-after-undo');

    // ---------------------------------------------------------------------
    // A5: switch to a newly added page -> old page cache/DOM fully cleared;
    // switch back -> subtree rebuilds.
    // ---------------------------------------------------------------------
    const page1Id = state.activePageId;
    const page2Id = addPage('Verification Page 2');
    check('A5:new-page-active', '新页面成为活动页', state.activePageId === page2Id);
    check('A5:cache-cleared-on-switch', '切换页面后缓存被整体清空',
      cacheIds().length === 0, `cache=[${cacheIds().join(',')}]`);
    check('A5:dom-cleared-on-switch', '切换页面后画布层无任何组件节点',
      canvasComponentIds().length === 0, `dom=[${canvasComponentIds().join(',')}]`);
    audit('A5-page2-empty');

    selectPage(page1Id);
    check('A5:back-to-page1', '切回原页面', state.activePageId === page1Id);
    executeViewportCulling();
    assertSubtreeMountedOnce('A5-switch-back');
    audit('A5-switch-back');

    // ---------------------------------------------------------------------
    // A4: hidden top-level objects must never be mounted by culling, and
    // toggling hidden must reconcile mount/unmount.
    // ---------------------------------------------------------------------
    executeCommand(new CreateCommand([makeHiddenTop()]));
    executeViewportCulling();
    check('A4:hidden-seed-mounted-while-visible', '对照：显示状态的对象 initially 已挂载',
      componentCountInLayer(HIDDEN_TOP) === 1 && isObjectCached(HIDDEN_TOP));

    updateObjectProperties({ [HIDDEN_TOP]: { hidden: true } });
    check('A4:hidden-top-not-in-dom', 'hidden=true 的顶层对象不挂载到 DOM',
      componentCountInLayer(HIDDEN_TOP) === 0, `dom=${componentCountInLayer(HIDDEN_TOP)}`);
    check('A4:hidden-top-not-in-cache', 'hidden=true 的顶层对象无缓存条目',
      !isObjectCached(HIDDEN_TOP), `cache=[${cacheIds().join(',')}]`);
    audit('A4-hidden-top');

    updateObjectProperties({ [HIDDEN_TOP]: { hidden: false } });
    check('A4:unhidden-top-remounts', '取消隐藏后对象重新挂载',
      componentCountInLayer(HIDDEN_TOP) === 1 && isObjectCached(HIDDEN_TOP));

    // Hidden CONTAINER: culling must cascade the whole subtree out.
    updateObjectProperties({ [GID]: { hidden: true } });
    assertSubtreeAbsent('A4-hidden-group');
    audit('A4-hidden-group');
    updateObjectProperties({ [GID]: { hidden: false } });
    assertSubtreeMountedOnce('A4-group-unhidden');
    audit('A4-group-unhidden');

    // ---------------------------------------------------------------------
    // A6: spread top-level objects across canvas coordinates and verify
    // culling results under pan and zoom changes.
    // ---------------------------------------------------------------------
    executeCommand(new CreateCommand(makeSpreadObjects()));
    executeViewportCulling();

    // Viewport 1280x800, zoom 1, pan 0, buffer 200:
    //   visible canvas interval x[-200,1480], y[-200,1000].
    check('A6:near-mounted-at-z1', '缩放1/平移0：视口内近邻对象已挂载',
      componentCountInLayer(SPREAD_NEAR) === 1 && isObjectCached(SPREAD_NEAR));
    check('A6:far-right-culled-at-z1', '缩放1/平移0：x=3200 的远右对象被裁剪',
      componentCountInLayer(SPREAD_FAR_RIGHT) === 0 && !isObjectCached(SPREAD_FAR_RIGHT));
    check('A6:far-bottom-culled-at-z1', '缩放1/平移0：y=3200 的远下对象被裁剪',
      componentCountInLayer(SPREAD_FAR_BOTTOM) === 0 && !isObjectCached(SPREAD_FAR_BOTTOM));
    audit('A6-view-z1-p0');

    // Pan left by 2900 canvas px (panX=-2900): interval x[2700,4380],
    // so far-right (3200..3400) enters while near (40..140) leaves.
    updateView({ zoom: 1, panX: -2900, panY: 0 });
    check('A6:far-right-mounted-after-pan', '平移后远右对象进入视口并挂载',
      componentCountInLayer(SPREAD_FAR_RIGHT) === 1 && isObjectCached(SPREAD_FAR_RIGHT));
    check('A6:near-culled-after-pan', '平移后原近邻对象离开视口被卸载',
      componentCountInLayer(SPREAD_NEAR) === 0 && !isObjectCached(SPREAD_NEAR));
    check('A6:far-bottom-still-culled-after-pan-x', '仅水平平移不改变远下对象的纵向裁剪',
      componentCountInLayer(SPREAD_FAR_BOTTOM) === 0 && !isObjectCached(SPREAD_FAR_BOTTOM));
    audit('A6-view-pan');

    // Zoom out to 0.25 around origin (pan 0): intervals become
    // x[-800, 5920], y[-800, 4000] -> all spread objects intersect.
    updateView({ zoom: 0.25, panX: 0, panY: 0 });
    check('A6:all-spread-mounted-at-z025', '缩放至0.25后所有分散顶层对象均挂载',
      [SPREAD_NEAR, SPREAD_FAR_RIGHT, SPREAD_FAR_BOTTOM].every(
        (id) => componentCountInLayer(id) === 1 && isObjectCached(id)),
      `counts=${[SPREAD_NEAR, SPREAD_FAR_RIGHT, SPREAD_FAR_BOTTOM].map((id) => componentCountInLayer(id)).join(',')}`);
    audit('A6-view-zoom-out');

    // ---------------------------------------------------------------------
    // G7 (container transition): group two objects that are ALREADY mounted
    // as top-level nodes via the real groupSelection() path. The new group
    // subtree must replace (not duplicate) their old top-level DOM nodes;
    // ungrouping must cascade-clean the group cache and remount the children
    // as top-level roots.
    // ---------------------------------------------------------------------
    updateView({ zoom: 1, panX: 0, panY: 0 });
    const DUP_A = 'verify-dup-a';
    const DUP_B = 'verify-dup-b';
    executeCommand(new CreateCommand([
      {
        id: DUP_A, type: 'rectangle', name: 'Dup A',
        x: 1150, y: 120, width: 120, height: 80, rotation: 0,
        fill: '#e0e7ff', opacity: 1, border: { color: '#3730a3', width: 1, style: 'solid' },
        borderRadius: 4, parentId: null, childIds: null, constraints: {}, metadata: {}
      },
      {
        id: DUP_B, type: 'button', name: 'Dup B',
        x: 1150, y: 260, width: 120, height: 44, rotation: 0,
        text: 'Dup Button', fill: '#f8fafc', opacity: 1,
        border: { color: '#475569', width: 1, style: 'solid' }, borderRadius: 6,
        parentId: null, childIds: null,
        constraints: {}, metadata: {}
      }
    ]));
    executeViewportCulling();
    check('G7:pair-mounted-before-group', '分组前两个对象作为顶层节点各挂载 1 个',
      componentCountInLayer(DUP_A) === 1 && componentCountInLayer(DUP_B) === 1 &&
      isObjectCached(DUP_A) && isObjectCached(DUP_B),
      `counts=${componentCountInLayer(DUP_A)},${componentCountInLayer(DUP_B)}`);

    setSelection([DUP_A, DUP_B]);
    groupSelection();
    const dupGroup = getObjects().find(
      (o) => o.type === 'group' && Array.isArray(o.childIds) &&
        o.childIds.includes(DUP_A) && o.childIds.includes(DUP_B)
    );
    const DG = dupGroup ? dupGroup.id : null;
    check('G7:group-created', 'groupSelection 创建了含两个子对象的分组', Boolean(DG), `groupId=${DG}`);
    executeViewportCulling();

    check('G7:group-root-once', '分组后新分组根恰好 1 个', DG && componentCountInLayer(DG) === 1,
      `count=${DG ? componentCountInLayer(DG) : 'no-group'}`);
    check('G7:child-a-once-after-group', '分组后子 A 在 DOM 中仍恰好 1 个（旧顶层节点被替换）',
      componentCountInLayer(DUP_A) === 1, `count=${componentCountInLayer(DUP_A)}`);
    check('G7:child-b-once-after-group', '分组后子 B 在 DOM 中仍恰好 1 个（旧顶层节点被替换）',
      componentCountInLayer(DUP_B) === 1, `count=${componentCountInLayer(DUP_B)}`);
    const afterGroupIds = canvasComponentIds();
    const afterGroupDupes = afterGroupIds.filter((id, i) => afterGroupIds.indexOf(id) !== i);
    check('G7:no-duplicate-nodes-after-group', '分组动作未产生任何重复 data-id 节点',
      afterGroupDupes.length === 0, `duplicates=[${Array.from(new Set(afterGroupDupes)).join(',')}]`);
    check('G7:children-nested-in-group', '两个子节点位于新分组根内部',
      Boolean(DG && canvasLayer().querySelector(`.wc-component[data-id="${DG}"]`)
        ?.querySelector(`.wc-component[data-id="${DUP_A}"]`) &&
        canvasLayer().querySelector(`.wc-component[data-id="${DG}"]`)
          ?.querySelector(`.wc-component[data-id="${DUP_B}"]`)),
      'children not nested in new group');
    audit('G7-grouped-no-duplicates');

    // GroupCommand leaves the group selected; ungroup via the real action.
    ungroupSelection();
    check('G7:group-removed-after-ungroup', '取消分组后分组容器从数据与 DOM 移除',
      Boolean(DG) && !getObjectById(DG) && componentCountInLayer(DG) === 0 && !isObjectCached(DG));
    executeViewportCulling();
    check('G7:children-remounted-top-after-ungroup', '取消分组后两个子对象作为顶层节点重新挂载且各 1 个',
      componentCountInLayer(DUP_A) === 1 && componentCountInLayer(DUP_B) === 1 &&
      isObjectCached(DUP_A) && isObjectCached(DUP_B),
      `counts=${componentCountInLayer(DUP_A)},${componentCountInLayer(DUP_B)}`);
    check('G7:children-are-direct-layer-roots', '取消分组后子节点直接挂在画布层下（不再嵌套）',
      canvasLayer().querySelector(`.wc-component[data-id="${DUP_A}"]`)?.parentElement === canvasLayer() &&
      canvasLayer().querySelector(`.wc-component[data-id="${DUP_B}"]`)?.parentElement === canvasLayer(),
      'children not direct layer children');
    audit('G7-ungroup-remount');

    // Restore the default view and finish with a global invariant audit.
    updateView({ zoom: 1, panX: 0, panY: 0 });
    executeViewportCulling();
    const finalAudit = audit('final');

    const ok = checks.every((c) => c.ok) && finalAudit.ok;
    return {
      ok,
      finishedAt: new Date().toISOString(),
      viewport: viewport ? { width: viewport.clientWidth, height: viewport.clientHeight } : null,
      totalChecks: checks.length,
      passedChecks: checks.filter((c) => c.ok).length,
      checks,
      audits
    };
  } catch (err) {
    console.error('[lifecycle-verify] scenario fatal error', err);
    return {
      ok: false,
      finishedAt: new Date().toISOString(),
      fatalError: String(err && err.stack ? err.stack : err),
      totalChecks: checks.length,
      passedChecks: checks.filter((c) => c.ok).length,
      checks,
      audits
    };
  }
}
