// Local verification harness for the machine hot-swap behavior of BeatEngine.
// Run:  npm run test:hot-swap
//
// It drives the real BeatEngine with a mocked mixer / AudioContext and checks:
//  1. Switching machines while playing keeps playing and re-aligns to beat ~0.
//  2. Switching while stopped stays stopped and schedules nothing.
//  3. Old machine observers (bpm/keyNote) and old instrument players are disposed.
//  4. Old machine's BPM offset (audioTimeDelta) is not carried into the new machine.
//  5. Beat index is recomputed from the new machine's audio time (Salsa 8 beats,
//     Merengue 4 beats with /2 divider).
//  6. Clearing the machine while playing does not leave timers running.

const { observable } = require('mobx');
const { BeatEngine } = require('../temp-build/beat-engine');

// ---- browser global stubs -------------------------------------------------
const rafQueue = new Map();
let nextRafId = 1;
global.window = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id),
};
global.requestAnimationFrame = (fn) => {
  const id = nextRafId++;
  rafQueue.set(id, fn);
  return id;
};
global.cancelAnimationFrame = (id) => {
  rafQueue.delete(id);
};

function pumpAnimationFrames() {
  // process one generation of frames (beatTick re-queues itself each frame)
  const frames = Array.from(rafQueue.values());
  rafQueue.clear();
  frames.forEach((fn) => fn());
}

// ---- mocked audio ----------------------------------------------------------
class MockSource {
  constructor() {
    this.stopped = false;
    this.startedAt = null;
  }
  connect() {}
  start(when) {
    this.startedAt = when;
  }
  stop() {
    this.stopped = true;
  }
  addEventListener() {}
}

class MockContext {
  constructor() {
    this.currentTime = 0;
    this.destination = {};
  }
  createGain() {
    return { connect() {}, gain: { value: 1 } };
  }
  createBufferSource() {
    return new MockSource();
  }
  resume() {}
}

class MockMixer {
  constructor() {
    this.ready = true;
    this.context = new MockContext();
    this.zeroTime = null;
    this.playedNotes = []; // { sampleName, when, startTime, source, player }
  }
  init() {}
  play(sampleName, player, when, velocity) {
    const source = this.context.createBufferSource();
    if (this.zeroTime === null) {
      this.zeroTime = this.context.currentTime;
    }
    const startTime = this.zeroTime + when;
    source.start(startTime);
    player.registerSample(source, startTime);
    this.playedNotes.push({ sampleName, when, startTime, source, player });
  }
  reset() {
    this.zeroTime = null;
  }
  getCurrentTime() {
    return this.zeroTime == null ? 0 : this.context.currentTime - this.zeroTime;
  }
}

// ---- machines ---------------------------------------------------------------
function makeInstrument(id, programLength) {
  return {
    id,
    title: id,
    enabled: true,
    activeProgram: 0,
    programs: [
      {
        title: 'main',
        length: programLength,
        notes: [{ index: 0, pitch: 0 }],
      },
    ],
    respectsClave: false,
    pitchOffset: 0,
    keyedInstrument: false,
    playBothHands: false,
    leftHandPitchOffset: 0,
    volume: 1,
  };
}

function makeSalsa() {
  return observable({
    bpm: 180,
    keyNote: 0,
    flavor: 'Salsa',
    instruments: [makeInstrument('clave', 16)],
  });
}

function makeMerengue() {
  return observable({
    bpm: 200,
    keyNote: 3,
    flavor: 'Merengue',
    instruments: [makeInstrument('guira', 8)],
  });
}

// ---- assertions --------------------------------------------------------------
let failures = 0;
function check(label, cond) {
  if (cond) {
    console.log(`  ok   - ${label}`);
  } else {
    failures++;
    console.log(`  FAIL - ${label}`);
  }
}

// === Scenario 1: switch while playing ======================================
console.log('Scenario 1: switch Salsa -> Merengue while playing');
{
  const mixer = new MockMixer();
  const engine = new BeatEngine(mixer);
  const salsa = makeSalsa();
  engine.machine = salsa;
  engine.play();
  pumpAnimationFrames();

  // let the music play for a while: 3 seconds at 180bpm => 9 beats
  mixer.context.currentTime = 3.0;
  pumpAnimationFrames();
  const beatBefore = engine.beat;
  check('engine is playing before switch', engine.playing);
  check('beat advanced while playing', beatBefore > 8 && beatBefore < 10);

  // simulate a BPM offset accumulated on the old machine (user dragged slider)
  salsa.bpm = 220;
  mixer.context.currentTime = 4.0;
  pumpAnimationFrames();

  const notesBeforeSwitch = mixer.playedNotes.length;
  check('old machine scheduled notes', notesBeforeSwitch > 0);
  const oldPlayers = Array.from(engine.instrumentPlayers.values());
  const oldSources = mixer.playedNotes.map((n) => ({ source: n.source, startTime: n.startTime }));

  // --- the hot swap ---
  const merengue = makeMerengue();
  engine.machine = merengue;
  pumpAnimationFrames();

  check('still playing after switch', engine.playing);
  check('beat re-aligned near 0 of new machine', engine.beat >= 0 && engine.beat < 1);
  check('sample index restarted', engine.nextSampleIndex >= 0 && engine.nextSampleIndex <= 64);
  check('no old BPM offset carried over (audioTimeDelta reset)', engine.audioTimeDelta === 0);
  check('old instrument players disposed', oldPlayers.every((p) => !engine.instrumentPlayers.has(p.instrument)));
  check(
    'old scheduled-but-not-played sources stopped',
    oldSources.filter((s) => s.startTime >= 4.0).every((s) => s.source.stopped),
  );

  // new machine scheduled with its own timing: 200bpm merengue => beatTime = 60/200/2
  const newNotes = mixer.playedNotes.slice(notesBeforeSwitch);
  check('new machine scheduled notes', newNotes.length > 0);
  const newSampleTime = 60 / 200 / 2 / 2; // beatTime / 2
  const oldSampleTime = 60 / 220 / 2; // old machine at dragged 220bpm salsa
  const secondNote = newNotes.find((n) => n.when > 0);
  check(
    'new notes use new machine timing (program length 8)',
    secondNote && Math.abs(secondNote.when - 8 * newSampleTime) < 1e-6,
  );
  check(
    'new timing is not a multiple of the old machine timing',
    secondNote && Math.abs(secondNote.when / oldSampleTime - Math.round(secondNote.when / oldSampleTime)) > 1e-6,
  );

  // old machine observers must be gone: mutating old machine must not reschedule
  const countBeforeOldMutate = mixer.playedNotes.length;
  salsa.bpm = 90;
  salsa.keyNote = 5;
  pumpAnimationFrames();
  check('old machine bpm/keyNote observers disposed', mixer.playedNotes.length === countBeforeOldMutate);

  // new machine observers work: bpm change keeps playing and reschedules
  merengue.bpm = 240;
  pumpAnimationFrames();
  check('new machine bpm observer active', mixer.playedNotes.length > countBeforeOldMutate);
  check('still playing after new machine bpm change', engine.playing);

  // beat indicator math: merengue -> 4 beats, divider 2
  mixer.context.currentTime += 60 / 240 / 2; // one merengue beat at new tempo
  pumpAnimationFrames();
  const beatCount = 4;
  const beatDivider = 2;
  const beatIndex = Math.round(0.5 + ((engine.beat / beatDivider) % beatCount));
  check('merengue beat indicator within 1..4', beatIndex >= 1 && beatIndex <= 4);

  engine.stop();
}

// === Scenario 2: switch while stopped =======================================
console.log('Scenario 2: switch while stopped');
{
  const mixer = new MockMixer();
  const engine = new BeatEngine(mixer);
  engine.machine = makeSalsa();
  check('engine stopped initially', !engine.playing);

  engine.machine = makeMerengue();
  pumpAnimationFrames();
  check('still stopped after switch', !engine.playing);
  check('nothing scheduled while stopped', mixer.playedNotes.length === 0);
  check('no reschedule timer pending', engine.interval == null);

  engine.stop();
}

// === Scenario 3: salsa beat math (8 beats, divider 1) =======================
console.log('Scenario 3: salsa beat indicator math');
{
  const mixer = new MockMixer();
  const engine = new BeatEngine(mixer);
  engine.machine = makeSalsa(); // 180 bpm => beatTime = 1/3 s
  engine.play();
  pumpAnimationFrames();
  mixer.context.currentTime = 7 * (60 / 180) + 0.01; // just past beat 7
  pumpAnimationFrames();
  const beatIndex = Math.round(0.5 + ((engine.beat / 1) % 8));
  check('salsa beat 7 lights indicator 8', beatIndex === 8);
  engine.stop();
  check('beat reset to 0 on stop', engine.beat === 0);
}

// === Scenario 4: clearing the machine while playing =========================
console.log('Scenario 4: clearing the machine while playing');
{
  const mixer = new MockMixer();
  const engine = new BeatEngine(mixer);
  engine.machine = makeSalsa();
  engine.play();
  pumpAnimationFrames();
  check('engine playing', engine.playing);

  engine.machine = null; // e.g. machine unloaded mid-playback
  pumpAnimationFrames();
  check('no longer playing after machine cleared', !engine.playing);
  check('no reschedule timer pending', engine.interval == null);
  check('no animation frame pending', engine.animationFrameRequest == null);

  // a new machine can still be assigned afterwards
  engine.machine = makeMerengue();
  check('stopped after assigning new machine (was not playing)', !engine.playing);
  engine.play();
  pumpAnimationFrames();
  check('can play again with the new machine', engine.playing && mixer.playedNotes.length > 0);
  engine.stop();
}

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
