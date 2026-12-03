// Page-side test kit and scenario list for tests/e2e.test.mjs.
//
// The kit is injected into the page once per scenario. It drives the real
// game (drag input mode needs no pointer lock) and steps the simulation in
// fixed ticks, so checks do not depend on the frame rate of a software-rendered
// headless browser.

export async function installSniperTestKit(page) {
  await page.evaluate(() => {
    const game = () => window.__game;
    const STEP = 1 / 60;

    const kit = {
      // Start a mission with drag aiming, which works without pointer lock.
      // The render loop is stopped so the check alone advances the simulation.
      begin() {
        const g = game();
        g.renderer.setAnimationLoop(null);
        g.controls.mode = 'drag';
        g.controls.locked = false;
        g.startMission();
        g.controls.mode = 'drag';
        g.controls.locked = false;
        g.controls.toggleScope(true);
        // Deterministic shots: no wind, targets standing still.
        g.wind.speed = 0;
        g.wind.target = 0;
        g.wind.timer = 1e9;
        for (const t of g.targets.targets) t.pauseT = 1e9;
        // The render loop is stopped, so refresh world matrices before any
        // aiming or raycast reads them.
        g.scene.updateMatrixWorld(true);
        return kit.snap();
      },
      // Put the crosshair on a living target's chest, compensating for drop.
      aimAt(pred = (t) => !t.hostile) {
        const g = game();
        const target = g.targets.targets.find(pred);
        if (!target) throw new Error('target not found');
        // Keep targets still so a shot's precomputed impact point stays valid.
        for (const t of g.targets.targets) {
          t.pauseT = 1e9;
          t.moving = false;
          t.panic = 0;
          t.alert = 0;
        }
        const cam = g.camera;
        cam.position.copy(g.controls.pos);
        // Refresh target world matrices before reading chest/hitbox positions.
        g.scene.updateMatrixWorld(true);
        const chest = target.chestWorld();
        const dist = chest.distanceTo(cam.position);
        const aim = chest.clone();
        aim.y += 0.5 * 9.81 * (dist / 700) ** 2; // ballistic drop
        const d = aim.sub(cam.position).normalize();
        g.controls.pitch = Math.asin(d.y);
        g.controls.yaw = Math.atan2(-d.x, -d.z);
        g.controls.swayAmp = 0;
        g.controls.sway.set(0, 0);
        g.controls.recoil = 0;
        g.controls.recoilYaw = 0;
        g.controls.apply();
        return { name: target.name, distance: dist };
      },
      aimAtSky() {
        const g = game();
        g.controls.pitch = 0.34;
        g.controls.yaw = 0;
        g.controls.apply();
      },
      fire() {
        game().weapon.tryFire();
      },
      // Press Escape through the game's real key handler (drag mode pauses on
      // Escape without pointer lock), then resume through the pause button
      // action. This is the path a player takes.
      pressEscape() {
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape' }));
      },
      resume() {
        game().resume(true);
      },
      // Record every settlement (resolveShot call) so duplicates and late
      // settlements are visible.
      watchSettlements() {
        const g = game();
        g.__settlements = [];
        g.__origResolve = g.resolveShot.bind(g);
        g.resolveShot = (shot) => {
          g.__settlements.push({ state: g.state, target: shot.target ? shot.target.name : null });
          g.__origResolve(shot);
        };
      },
      // Advance the simulation by exactly `seconds` regardless of real time.
      tick(seconds) {
        const g = game();
        let left = Math.max(0, seconds);
        while (left > 1e-9) {
          const dt = Math.min(STEP, left);
          left -= dt;
          g.frameTick(dt);
        }
        return kit.snap();
      },
      // Step until a condition holds.
      tickUntil(pred, seconds = 6, label = 'condition') {
        const g = game();
        for (let t = 0; t < seconds; t += STEP) {
          if (pred(g)) return t;
          g.frameTick(STEP);
        }
        throw new Error(`timed out stepping for ${label} (${seconds} s of game time)`);
      },
      snap() {
        const g = game();
        return {
          state: g.state,
          score: g.mission.score,
          kills: g.mission.kills,
          civHits: g.mission.civHits,
          shots: g.mission.shots,
          timeLeft: g.mission.timeLeft,
          inFlight: g.flight.length,
          settlements: g.__settlements ? g.__settlements.length : 0,
          feed: document.getElementById('feed').children.length,
        };
      },
    };
    window.__sniper = kit;
  });
}

const run = (page, fn) => page.evaluate(fn);

export const CHECKS = [
  {
    name: 'pause freezes the round; resume settles it exactly once',
    async run(page) {
      return run(page, async () => {
        const t = window.__sniper;
        const g = window.__game;
        t.begin();
        t.aimAt();
        t.watchSettlements();
        t.fire();
        const fired = t.snap();
        if (fired.inFlight !== 1) throw new Error(`expected 1 round in flight, got ${fired.inFlight}`);
        const roundTime = g.flight.rounds[0].timeLeft;

        // Pause with the real Escape handler, then advance a lot of game time.
        // Paused time must not consume the round or settle it.
        t.pressEscape();
        const during = t.tick(1.5);
        const roundLeft = g.flight.rounds[0]?.timeLeft ?? 0;
        if (g.state !== 'paused') throw new Error(`expected paused, got ${g.state}`);
        if (during.settlements !== 0) throw new Error('a round settled while paused');
        if (during.inFlight !== 1) throw new Error('the round was consumed while paused');
        if (during.civHits !== 0 || during.score !== 0) throw new Error('score changed while paused');
        if (Math.abs(during.timeLeft - fired.timeLeft) > 1e-6) throw new Error('mission clock advanced while paused');
        if (Math.abs(roundLeft - roundTime) > 1e-6) throw new Error('round flight time advanced while paused');

        // Resume: the round only needs its remaining flight time.
        t.resume();
        t.tick(roundTime - 0.05);
        const nearly = t.snap();
        if (nearly.settlements !== 0) throw new Error('the round settled before its remaining flight time elapsed');
        const landed = t.tickUntil((gg) => gg.flight.length === 0, 2, 'the round to land');
        const after = t.snap();
        if (after.settlements !== 1) throw new Error(`expected exactly 1 settlement, got ${after.settlements}`);
        if (after.civHits !== 1) throw new Error(`expected 1 civilian hit, got ${after.civHits}`);
        if (after.score !== -1500) throw new Error(`expected -1500 score, got ${after.score}`);

        // Settling again later must not duplicate the hit.
        t.tick(2);
        const later = t.snap();
        if (later.settlements !== 1 || later.civHits !== 1 || later.score !== -1500) {
          throw new Error('the round settled more than once');
        }
        return { fired, during, nearly, after, later, landedAfter: landed };
      });
    },
  },
  {
    name: 'a mission that ends mid-flight freezes score and kills',
    async run(page) {
      return run(page, async () => {
        const t = window.__sniper;
        const g = window.__game;
        t.begin();
        t.aimAt();
        t.watchSettlements();
        t.fire();
        if (g.flight.length !== 1) throw new Error('round not in flight before ending');

        // Time runs out while the round is still airborne.
        g.mission.timeLeft = 0;
        t.tickUntil((gg) => gg.state === 'ending', 1, 'the ending state');
        const atEnd = t.snap();
        if (atEnd.inFlight !== 0) throw new Error('rounds were not dropped when the mission ended');

        t.tickUntil((gg) => gg.state === 'results', 5, 'the results screen');
        const after = t.snap();
        if (after.settlements !== 0) throw new Error('a round settled after the mission ended');
        if (after.score !== atEnd.score || after.civHits !== atEnd.civHits || after.kills !== atEnd.kills) {
          throw new Error('score or kills changed after the mission ended');
        }
        const shownScore = Number(document.getElementById('res-score').textContent.replace(/,/g, ''));
        if (shownScore !== atEnd.score) throw new Error('results screen score disagrees with the frozen score');
        return { atEnd, after, shownScore };
      });
    },
  },
  {
    name: 'reaching the civilian limit ends the mission without further settlement',
    async run(page) {
      return run(page, async () => {
        const t = window.__sniper;
        const g = window.__game;
        t.begin();
        t.watchSettlements();

        // First civilian hit settles normally.
        t.aimAt();
        t.fire();
        t.tickUntil((gg) => gg.flight.length === 0, 4, 'the first round to land');
        const first = t.snap();
        if (first.civHits !== 1) throw new Error(`expected 1 civilian hit, got ${first.civHits}`);
        if (g.state !== 'playing') throw new Error(`expected playing, got ${g.state}`);

        // Let the bolt cycle finish before the next shot.
        t.tickUntil(() => g.weapon.state === 'ready', 2, 'the bolt cycle');

        // Second civilian hit lands and trips the limit, ending the mission.
        // (The first civilian is already down, so aim at the other one.)
        const secondTarget = g.targets.targets.find((x) => !x.hostile && x.alive);
        if (!secondTarget) throw new Error('no second civilian available');
        t.aimAt((x) => x === secondTarget);
        t.fire();
        if (g.flight.length !== 1) throw new Error('second round not in flight');
        t.tickUntil((gg) => gg.state !== 'playing', 4, 'the civilian-limit ending');
        const atEnd = t.snap();
        if (atEnd.settlements !== 2) throw new Error(`expected 2 settlements, got ${atEnd.settlements}`);
        if (atEnd.civHits !== 2) throw new Error(`expected 2 civilian hits, got ${atEnd.civHits}`);

        t.tick(2.5);
        const after = t.snap();
        if (after.settlements !== 2) throw new Error('a round settled after the mission ended');
        if (after.civHits !== atEnd.civHits || after.score !== atEnd.score || after.kills !== atEnd.kills) {
          throw new Error('score, kills or civilian hits changed after the mission ended');
        }
        return { first, atEnd, after };
      });
    },
  },
  {
    name: 'restarting mid-flight starts a clean mission',
    async run(page) {
      return run(page, async () => {
        const t = window.__sniper;
        const g = window.__game;
        t.begin();
        t.aimAt();
        t.watchSettlements();

        // Fire, then restart the way the pause-screen button does.
        t.fire();
        const fired = t.snap();
        g.pause();
        g.startMission();
        g.controls.mode = 'drag';
        g.controls.locked = false;
        g.controls.toggleScope(true);

        const restarted = t.snap();
        if (restarted.inFlight !== 0) throw new Error('the old round survived the restart');
        if (restarted.score !== 0 || restarted.kills !== 0 || restarted.civHits !== 0 || restarted.shots !== 0) {
          throw new Error(`new mission not reset: ${JSON.stringify(restarted)}`);
        }

        t.tick(1.5); // would have been well past the old flight time
        const after = t.snap();
        if (after.inFlight !== 0 || after.settlements !== 0) throw new Error('the previous round settled into the new mission');
        if (after.score !== 0 || after.kills !== 0 || after.civHits !== 0) throw new Error('new mission score changed');
        if (after.feed !== 0) throw new Error('a delayed hit notice leaked into the new mission');
        if (g.state !== 'playing') throw new Error(`expected playing after restart, got ${g.state}`);
        return { fired, restarted, after };
      });
    },
  },
  {
    name: 'out-of-ammo is not called while the last round is in the air',
    async run(page) {
      return run(page, async () => {
        const t = window.__sniper;
        const g = window.__game;
        t.begin();
        t.aimAtSky();
        g.weapon.mag = 1;
        g.weapon.reserve = 0;
        t.fire();
        const fired = t.snap();
        const roundTime = g.flight.rounds[0].timeLeft;

        // Advance most of the flight time: magazine empty on paper, round still up.
        t.tick(roundTime * 0.8);
        const flying = t.snap();
        if (g.state !== 'playing') throw new Error(`mission ended while the last round was airborne (${g.state})`);
        if (flying.inFlight !== 1) throw new Error('the round already landed before the check');

        t.tickUntil((gg) => gg.state !== 'playing', 4, 'the out-of-ammo ending');
        if (!/Out of ammunition/.test(g.pendingEnd?.reason || '')) {
          throw new Error(`expected an out-of-ammo ending, got "${g.pendingEnd?.reason}"`);
        }
        const ended = t.snap();
        if (ended.shots !== 1) throw new Error('unexpected shot count');
        return { fired, flying, ended, roundTime };
      });
    },
  },
];
