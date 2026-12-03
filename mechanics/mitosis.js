/* =====================================================================
   mechanics/mitosis.js —— 有丝分裂（哈利的细胞博士用）
   可插拔机制示例：完全用引擎钩子实现，不改 engine.js。角色写 mechanic:'mitosis' 即可用。

   —— 设计（第二版）——
   旧版「受伤不掉血、每次挨打就分裂」的问题：伤害被完全吞掉，AoE 打中也只是触发分裂，
   于是萧炎这种群攻角色反而杀不死他。改成：

     · 细胞正常掉血（AoE / 爆发 / 近战都真能打）
     · 每当整个菌落累计掉血跨过一档（splitFrac × 初始血量），分裂一次
     · 分裂 = 把当前血最多的细胞对半分成两个（血量守恒，不凭空变强）
     · 分裂次数封顶 maxSplits —— 所以最多 maxSplits+1 个细胞
     · 血量太低的细胞不再分裂；掉光即死

   这样：整个菌落总血就是「初始血量」，谁把这 100 点磨完谁赢；AoE 一次打多个细胞
   → 清得快（克制他）；纯单体 → 得逐个点掉（他强）。有来有回，不再是 0%/100%。

   参数（角色在 mechParams 里给）：
     splitFrac 0.20  每累计掉「初始血量的 20%」就分裂一次
     maxSplits 4     最多分裂次数（0.20×5=100%，第5档就死了，故 4 次有效）
     cap       8     并存细胞数硬上限（保险，正常达不到）
     dieHp     2     血量低于此的细胞不再参与分裂
     repel     150   分裂时母子互相弹开的速度

   与全场回溯（春秋蝉）的契约：机制实现 snap(f,p) / rewind(snapList,all) 两个钩子，
   引擎的 mechSnapState / mechRewind 会调用它们，把菌落的累计掉血与已用分裂次数
   随细胞血量一起带回快照时刻；快照之后才分裂出的细胞由 rewind 撤销。
   ===================================================================== */

// 把某个菌落里血最多的细胞对半分裂出一个新细胞（血量守恒）
function mitosisSplit(col, p){
  const cells = fighters.filter(u => u.alive() && u.colony === col);
  if(!cells.length || cells.length >= (p.cap ?? 8)) return;
  cells.sort((a, b) => b.hp - a.hp);
  const m = cells[0];
  if(m.hp < (p.dieHp ?? 2)) return;           // 太少血，分了只是白送两个残血

  const h = m.hp / 2;
  m.hp = h;
  const u = new Fighter(m.c, m.team, m.x, m.y, col);   // 传入 col：子细胞直接共用母细胞的菌落引用
  u.hp = h;

  const a = Math.random() * 6.283, rp = p.repel ?? 150;
  m.vx = -Math.cos(a)*rp; m.vy = -Math.sin(a)*rp;
  u.vx =  Math.cos(a)*rp; u.vy =  Math.sin(a)*rp;
  u.x += Math.cos(a)*m.r; u.y += Math.sin(a)*m.r;
  spawnUnit(u);
}

registerMechanic('mitosis', {

  init(f, p){
    // 菌落共享状态：所有同源细胞引用同一个对象（分裂时通过 sharedColony 参数共享）
    f.colony = {
      dmg: 0,                                  // 整个菌落累计承受的伤害
      splitsUsed: 0,
      maxSplits: p.maxSplits ?? 4,
      maxHp: f.maxHp,                          // 菌落基准血量：档位 step 永远按它算
      step: (p.splitFrac ?? 0.20) * f.maxHp,   // 每跨一个 step 就分裂
    };
  },

  // 全场回溯契约（春秋蝉等调用）。没有下面这组钩子时，回溯只把单位血量拉回去，
  // 菌落的累计掉血 / 已用分裂次数却停在旧进度，于是回溯后继续按旧档位分裂，血量对不上。
  // snap 只读：返回该细胞所属菌落在快照时刻的进度。
  snap(f){
    return f.colony ? { dmg:f.colony.dmg, splitsUsed:f.colony.splitsUsed } : null;
  },

  // rewind：snapList = 回溯快照里的条目；all = 当前战场上全部单位（含快照后才分裂出的细胞）
  rewind(snapList, all){
    const seen = new Set();
    for(const r of snapList){
      const c = r.u.colony;
      if(!c || !r.mech || seen.has(c)) continue;      // 每个菌落只处理一次
      seen.add(c);
      // 快照时刻属于该菌落的细胞集合 + 当时的进度
      const keep = new Set();
      let base = null;
      for(const x of snapList){
        if(x.u.colony !== c) continue;
        keep.add(x.u);
        if(!base && x.mech) base = x.mech;
      }
      if(!base) continue;
      // 1) 累计掉血、已用分裂次数回到快照时刻；分裂上限/档位仍按 mechParams 现行值
      c.maxSplits  = (r.u.mechP.maxSplits ?? c.maxSplits);
      c.step       = (r.u.mechP.splitFrac ?? 0.20) * c.maxHp;
      c.dmg        = base.dmg;
      c.splitsUsed = base.splitsUsed;
      // 2) 快照后才分裂出来的细胞：回溯把它们抹掉，其贡献随菌落进度一起撤销
      //    （进度已在上面整块覆盖回快照值，这里移除单位本身）
      for(const u of all){
        if(u.colony === c && !keep.has(u)){ u.hp = 0; pruneUnit(u); }
      }
    }
  },

  // 受伤：正常掉血（AoE/爆发/近战都生效），并按累计掉血触发分裂
  onHurt(f, amt, p){
    if(f.markT > 0) amt *= f.markMul;                 // 保留苏铭·魔印放大，让他仍能克制
    if(recMode && amt >= 1) floaters.push({ x:f.x, y:f.y-f.r-4, v:amt, t:0.85 });
    f.hp -= amt;                                       // 真实掉血

    const col = f.colony;
    if(col){
      // 累计掉血与已用档位是成对记账的：回溯会把两者一起带回快照值（见 rewind）。
      // 这里只在新伤害把 dmg 推过「下一档」时才分裂——已用档位（splitsUsed）只增不减，
      // 所以被回溯拉回血量后再受小伤，也绝不会重触发已经用掉的那一档。
      col.dmg += amt;
      while(col.splitsUsed < col.maxSplits && col.dmg >= (col.splitsUsed + 1) * col.step){
        col.splitsUsed++;
        mitosisSplit(col, p);
      }
    }
    return true;   // 已接管掉血（含分裂），引擎不再重复扣血
  },

  draw(f, ctx, p){
    // 细胞膜微光：血越满越亮，一堆细胞里看得出谁厚
    const frac = Math.max(0, Math.min(1, f.hp / (f.maxHp || 100)));
    ctx.beginPath(); ctx.arc(f.x, f.y, f.r + 3, 0, 6.283);
    ctx.strokeStyle = `rgba(90,150,255,${0.22 + 0.5*frac})`;
    ctx.lineWidth = 2; ctx.stroke();
  },
});
