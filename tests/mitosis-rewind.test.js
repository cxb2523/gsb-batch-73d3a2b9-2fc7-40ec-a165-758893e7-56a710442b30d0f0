/* =====================================================================
   tests/mitosis-rewind.test.js —— 本地可运行的验证脚本（零依赖）
   运行：  node tests/mitosis-rewind.test.js
   （Windows 若 node 不在 PATH，请用完整路径，例如：
     "/c/Program Files/nodejs/node.exe" tests/mitosis-rewind.test.js）

   思路（与项目复盘里"测试跑真实代码、不跑简化模型"一致）：
   把 js/engine.js + mechanics/mitosis.js + characters/drcell.js +
   characters/fangyuan.js 原样拼在一起，在一个 Node vm 沙箱里执行
   （只给最小 DOM / localStorage 桩，让引擎能加载、不真的画东西）。
   测试直接调用真实引擎函数：hurt()（= 细胞掉血/分裂入口）、
   cicadaRewind()（= 春秋蝉全场回溯）、mechSnapState() / mechRewind()
   （= 机制 × 回溯契约）。没有任何"测试专用"的复制逻辑。

   覆盖需求：
     A. 菌落跨过一档分裂后立即回溯 → 累计掉血、已用分裂次数回到快照；
        快照后才分裂出的细胞被抹掉，总血量守恒。
     B. 回溯后继续受伤，仍能按新的档位正常分裂。
     C. 回溯拉回的血量不会重触发已用掉的分裂档位。
     D. 分裂子细胞共用母细胞的菌落引用（不存在第二份 colony 对象）。
     E. 分裂上限 maxSplits / 并存细胞上限 cap 仍按 mechParams 生效。
     F. 方源自身成长（maxHp / dmgMult 按真实时间）不被回溯抹掉。
   ===================================================================== */
'use strict';
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

// ---- 最小 DOM 桩：只为了让 engine.js 顶部那些 UI 绑定能执行，不渲染 ----
const noop = () => {};
const ctxStub = new Proxy({}, {
  get(t, p) { if (p === 'measureText') return () => ({ width: 0 }); return t[p] !== undefined ? t[p] : noop; },
  set(t, p, v) { t[p] = v; return true; },
});
function makeEl() {
  return {
    style: {}, dataset: {}, textContent: '', value: '', checked: false, disabled: false,
    width: 900, height: 700,
    getContext: () => ctxStub,
    appendChild: noop, setAttribute: noop, addEventListener: noop, removeChild: noop,
    onclick: null,
  };
}
const sandbox = {
  console,
  document: {
    querySelector: () => makeEl(),
    querySelectorAll: () => [],
    createElement: () => makeEl(),
    addEventListener: noop,
    documentElement: makeEl(),
    getElementById: () => makeEl(),
    body: makeEl(),
  },
  localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
  performance: { now: () => 0 },
  requestAnimationFrame: () => 0,
  cancelAnimationFrame: noop,
  setTimeout: noop,
};
sandbox.window = sandbox;

// ---- 被验证的真实源码（顺序与 index.html 加载器一致：引擎 → 机制 → 角色）----
const SRC = [
  'js/engine.js',
  'mechanics/mitosis.js',
  'characters/drcell.js',
  'characters/fangyuan.js',
].map(f => fs.readFileSync(path.join(ROOT, f), 'utf8')).join('\n;\n');

// ---- 测试主体：与引擎处于同一脚本作用域，可直接访问内部变量/函数 ----
const TEST = String.raw`
(function(){
  const drcellHero = ROSTER.find(c => c.id === 'drcell');
  const fyHero     = ROSTER.find(c => c.id === 'fangyuan');
  if(!drcellHero || !fyHero) throw new Error('角色未注册：drcell / fangyuan');

  let checks = 0;
  const assert = (cond, msg) => { checks++; if(!cond) throw new Error('断言失败：' + msg); };
  const eq    = (a, b, msg) => assert(a === b, msg + '（实际 ' + a + '，期望 ' + b + '）');
  const close = (a, b, msg, eps) => assert(Math.abs(a - b) <= (eps || 1e-6),
                                           msg + '（实际 ' + a + '，期望 ' + b + '）');

  function reset(){
    fighters = []; projectiles = []; swords = []; explosions = []; meteors = [];
    bullets = []; bolts = []; pendingSpawns = []; pendingPrunes = []; battleT = 0;
  }
  function newColony(){ const c = new Fighter(drcellHero, 'L', 300, 300); fighters.push(c); return c; }
  // 完全复刻 characters/fangyuan.js tickAlways 的快照结构
  function snap(){ return { t: battleT, rewind: true,
    list: fighters.map(u => ({ u, x:u.x, y:u.y, hp:u.hp, shield:u.shield, mech:mechSnapState(u) })) }; }
  // 引擎在 update() 里把 pendingSpawns / pendingPrunes 统一并入/移出 fighters；这里手动等价
  function flush(){ if(pendingSpawns.length){ for(const u of pendingSpawns) fighters.push(u); pendingSpawns = []; }
                    applyPendingPrunes(); }
  const colonyCells = col => fighters.filter(u => u.colony === col);
  const aliveCells  = col => fighters.filter(u => u.alive() && u.colony === col);
  const totalHp     = col => aliveCells(col).reduce((s, u) => s + u.hp, 0);

  // 通过真实春秋蝉回溯函数把战场拉回 snapObj 时刻
  function rewindTo(fy, snapObj, back){
    fy.sk.hist = [snapObj];
    fy.sk.uses = 0;
    battleT = snapObj.t + back + 0.01;      // 历史足够深，才能放出来
    const ok = cicadaRewind(fy, fyHero.skill);
    assert(ok, '春秋蝉回溯应成功发动');
    flush();
  }

  console.log('T1  菌落跨过一档分裂后回溯：进度回退 + 血量守恒');
  reset();
  const c = newColony();
  const col = c.colony;
  eq(col.step, 0.20 * c.maxHp, '档位 step = splitFrac × 初始血量');
  eq(col.maxSplits, c.mechP.maxSplits, 'maxSplits 取自 mechParams');
  hurt(c, 40);                                              // 单项伤害走真实入口
  eq(c.hp, 240, '受伤 40 后血量'); eq(col.dmg, 40, '菌落累计掉血 40'); eq(col.splitsUsed, 0, '尚未跨档');
  hurt(c, 4); eq(col.splitsUsed, 0, '44 < 56，仍未跨档');
  const s0 = snap(); const total0 = totalHp(col); eq(total0, 236, '快照时刻总血量（280 - 44）');
  hurt(c, 14); flush();                                     // 44+14=58 ≥ 56 → 恰好跨一档
  eq(col.splitsUsed, 1, '跨档后已用分裂次数 1');
  eq(aliveCells(col).length, 2, '分裂出 2 个细胞');
  eq(totalHp(col), 222, '分裂瞬间总血量守恒（280 - 58）');

  const fy = new Fighter(fyHero, 'L', 60, 60); fighters.push(fy);
  rewindTo(fy, s0, 5);
  eq(col.dmg, 44, '回溯后累计掉血回到快照值');
  eq(col.splitsUsed, 0, '回溯后已用分裂次数回到快照值');
  eq(aliveCells(col).length, 1, '快照后才分裂出的细胞被抹掉');
  eq(colonyCells(col).length, 1, '战场上只剩原细胞');
  eq(totalHp(col), 236, '回溯后总血量与快照守恒');
  eq(c.hp, 236, '被拉回血量的正是原细胞本身');

  console.log('T2  回溯后继续受伤，仍按（回退后的）档位正常分裂');
  hurt(c, 12); flush();                                     // 44+12=56 → 再次跨档
  eq(col.splitsUsed, 1, '回溯使该档重新可用，受新伤害后正常分裂');
  eq(aliveCells(col).length, 2, '分裂再次发生');
  eq(totalHp(col), 224, '新伤害后总血量 = 236 - 12');

  console.log('T3  回溯拉回血量不会重触发已用档位，下一档仍可正常分裂');
  reset();
  const c2 = newColony(); const col2 = c2.colony;
  hurt(c2, 60); flush();                                    // 跨第 1 档
  eq(col2.splitsUsed, 1, '一次分裂'); eq(aliveCells(col2).length, 2, '两个细胞');
  const s1 = snap(); const total1 = totalHp(col2); eq(total1, 220, 's1 总血量');
  // 再打一次，跨第 2 档（112）
  const big = aliveCells(col2).sort((a, b) => b.hp - a.hp)[0];
  hurt(big, 60); flush();
  eq(col2.splitsUsed, 2, '跨第 2 档'); eq(aliveCells(col2).length, 3, '三个细胞');
  rewindTo(fy, s1, 5);
  eq(col2.dmg, 60, '累计掉血回到 s1'); eq(col2.splitsUsed, 1, '已用分裂次数回到 s1');
  eq(aliveCells(col2).length, 2, '第 3 个细胞被抹掉');
  eq(totalHp(col2), 220, '总血量回到 s1');
  // 小额伤害：60+10=70 < 112，不得触发任何新分裂
  hurt(aliveCells(col2)[0], 10); flush();
  eq(col2.splitsUsed, 1, '小额伤害不重触发已用档位');
  eq(aliveCells(col2).length, 2, '细胞数不变');
  eq(totalHp(col2), 210, '仅掉 10 血，守恒');
  // 再补到跨第 2 档：70+52=122 ≥ 112 → 正常分裂
  hurt(aliveCells(col2)[0], 52); flush();
  eq(col2.splitsUsed, 2, '新伤害跨第 2 档后正常分裂');
  eq(aliveCells(col2).length, 3, '三个细胞');
  eq(totalHp(col2), 158, '总血量守恒（220 - 10 - 52）');

  console.log('T4  分裂子细胞共用母细胞的菌落引用，不各自新建');
  const refs = new Set(aliveCells(col2).map(u => u.colony));
  eq(refs.size, 1, '同一菌落只有一份 colony 对象');
  for(const u of aliveCells(col2)) eq(u.colony, col2, '每个细胞都指向同一个 colony');

  console.log('T5  分裂上限 / 并存细胞上限仍按 mechParams 生效');
  reset();
  const c5 = newColony(); const col5 = c5.colony; const p5 = c5.mechP;
  eq(col5.maxSplits, p5.maxSplits, 'maxSplits = mechParams.maxSplits');
  eq(col5.step, p5.splitFrac * c5.maxHp, 'step 按 splitFrac × 初始血量');
  for(let i = 0; i < 20; i++){
    const alive = aliveCells(col5); if(!alive.length) break;
    hurt(alive.sort((a, b) => b.hp - a.hp)[0], 60); flush();
  }
  eq(col5.splitsUsed, p5.maxSplits, '分裂次数恰好封顶 maxSplits');
  assert(aliveCells(col5).length <= p5.cap, '并存细胞数不超过 cap');
  assert(col5.splitsUsed <= p5.maxSplits, 'splitsUsed 不超过 maxSplits');

  console.log('T6  方源自身成长不被回溯抹掉');
  reset();
  const fy2 = new Fighter(fyHero, 'L', 120, 120); fighters.push(fy2);
  fy2.sk.t = 999;                                          // 防止 tick 里自动施法
  battleT = 0;  SKILLS.chronoCicada.tick(fy2, 0.016, fy2.c.skill);
  eq(Math.round(fy2.maxHp), 150, 't=0 时 maxHp 为基准值');
  battleT = 10; SKILLS.chronoCicada.tick(fy2, 0.016, fy2.c.skill);
  const grown = fy2.maxHp;
  close(fy2.dmgMult, 1.5, 't=10 时每秒 +5% 全属性', 1e-3);
  assert(grown > 150, 'maxHp 已成长');
  const sF = { t: 0, list: [{ u: fy2, x: fy2.x, y: fy2.y, hp: 150, shield: 0, mech: mechSnapState(fy2) }] };
  fy2.sk.hist = [sF]; fy2.sk.uses = 0;
  battleT = 10.01;
  const ok = cicadaRewind(fy2, fy2.c.skill); assert(ok, '回溯应成功');
  eq(fy2.maxHp, grown, '回溯后 maxHp 未被抹掉');
  close(fy2.dmgMult, 1.5, '回溯后 dmgMult 未被抹掉', 1e-3);
  fy2.sk.t = 999; battleT = 10.02; SKILLS.chronoCicada.tick(fy2, 0.016, fy2.c.skill);
  assert(fy2.maxHp > grown, '回溯后成长继续按真实时间累积');

  console.log('T7  真实引擎整局对战：回溯期间菌落记账始终自洽');
  reset();
  headless = true;                                          // 跳过正式结算，避免比赛中途结束
  const dc7 = new Fighter(drcellHero, 'R', 700, 300);
  const fy3 = new Fighter(fyHero,     'L', 200, 300);
  fighters.push(dc7, fy3);
  const col7 = dc7.colony, base7 = col7.maxHp;
  let rewinds7 = 0, err7 = 0;
  const steps = Math.ceil(25 / 0.016);
  for(let i = 0; i < steps; i++){
    const u0 = fy3.sk.uses || 0;
    update(0.016);                                          // 跑真实 update：物理/伤害/分裂/春秋蝉
    if((fy3.sk.uses || 0) > u0) rewinds7++;
    // 不变量：场上全部菌落细胞血量之和 + 菌落累计掉血 = 初始总血（分裂守恒、伤害记账）
    const sum = fighters.filter(u => u.colony === col7).reduce((s, u) => s + u.hp, 0);
    const err = Math.abs(sum + col7.dmg - base7);
    if(err > err7) err7 = err;
    if(err > 1e-6)
      throw new Error('第 ' + i + ' 帧菌落记账不自洽：sum=' + sum + ', dmg=' + col7.dmg +
                      ', 期望 ' + base7);
    assert(col7.splitsUsed <= col7.maxSplits, '运行中分裂次数不超上限');
    assert(fighters.filter(u => u.alive() && u.colony === col7).length <= dc7.mechP.cap,
           '运行中并存细胞数不超 cap');
  }
  headless = false;
  assert(rewinds7 >= 1, '整局中春秋蝉确实发动过回溯（否则本用例没覆盖到）');
  console.log('   模拟 25s，触发回溯 ' + rewinds7 + ' 次，记账最大误差 ' + err7.toExponential(2));

  console.log('\n全部通过：' + checks + ' 项断言 ✓');
})();
`;

try {
  vm.runInNewContext(SRC + '\n;\n' + TEST, sandbox, { filename: 'game-bundle.js' });
} catch (e) {
  console.error('\n测试失败：\n' + (e && e.stack ? e.stack : e));
  process.exitCode = 1;
}
