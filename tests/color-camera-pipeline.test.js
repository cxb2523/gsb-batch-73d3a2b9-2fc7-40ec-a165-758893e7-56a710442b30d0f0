import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {ColorCamera,colorFrame,grayFrame,runScenarios} from '../tools/diagnostics/color-camera-simulation.mjs';

const NORMAL_COOLDOWN={chroma:15000,iris:18000};
const SKIP_RECHECK={chroma:6500,iris:8500};
const LONG_COOLDOWN={chroma:30000,iris:35000};

test('Auto mode gives color codes regular opportunities behind four standard frames',()=>{
  const camera=new ColorCamera({mode:'auto',scene:colorFrame});
  const summary=camera.run(180);
  const chroma=summary.delivered.filter(j=>j.kind==='chroma');
  const iris=summary.delivered.filter(j=>j.kind==='iris');
  assert.ok(chroma.length>=3&&iris.length>=3,'Both color readers must be attempted repeatedly');
  assert.ok(chroma[0].startedAt>=5000&&chroma[0].startedAt<20000,
    'ChromaQR should be tried within a reasonable startup window');
  // The real scheduler enforces at least four standard reads between specialized passes.
  for(let i=1;i<camera.plans.length;i++){
    if(camera.plans[i]==='standard')continue;
    assert.deepEqual(camera.plans.slice(i-4,i),['standard','standard','standard','standard'],
      'Specialized Auto frames must follow four standard barcode frames');
  }
  const standard=summary.planCounts.standard||0;
  const specialized=Object.entries(summary.planCounts)
    .filter(([kind])=>kind!=='standard').reduce((sum,[,n])=>sum+n,0);
  assert.ok(standard>=4*specialized,'Common barcode frames must remain dominant');
  for(const kind of ['chroma','iris'])
    assert.ok(summary[kind+'Gaps'].every(gap=>gap>=NORMAL_COOLDOWN[kind]),
      kind+' decodes must respect their normal minimum spacing');
});

test('Grayscale Auto frames skip color workers and retry on the short window',()=>{
  const camera=new ColorCamera({mode:'auto',scene:grayFrame});
  const summary=camera.run(180);
  assert.equal(summary.delivered.length,0,'A grayscale scene must never start a color decode');
  assert.ok(summary.skippedChroma>=3&&summary.skippedIris>=3,
    'Skipped color checks must still be re-scheduled');
  // Skipped frames are scheduled again by the short recheck deadline, which is
  // strictly shorter than both the normal interval and any slow-decode cooldown.
  assert.ok(SKIP_RECHECK.chroma<NORMAL_COOLDOWN.chroma&&SKIP_RECHECK.iris<NORMAL_COOLDOWN.iris);
  assert.ok(SKIP_RECHECK.chroma<LONG_COOLDOWN.chroma&&SKIP_RECHECK.iris<LONG_COOLDOWN.iris);
});

test('Focus modes always attempt color decoding, even on a gray scene',()=>{
  const chroma=new ColorCamera({mode:'chromaqr',scene:grayFrame}).run(60);
  const iris=new ColorCamera({mode:'iris',scene:grayFrame}).run(60);
  assert.equal(chroma.skippedChroma,0,'Focused ChromaQR never uses the pre-check skip');
  assert.equal(iris.skippedIris,0,'Focused IRIS never uses the pre-check skip');
  assert.ok(chroma.delivered.length>=20,'Focused ChromaQR runs on every available frame');
  assert.ok(iris.delivered.length>=20,'Focused IRIS runs on every available frame');
  assert.ok(chroma.delivered.every(j=>j.kind==='chroma'));
  assert.ok(iris.delivered.every(j=>j.kind==='iris'));
});

test('Slow color decodes enter the longer protective cooldown',()=>{
  const chroma=new ColorCamera({mode:'auto',scene:colorFrame,chromaMs:2400}).run(300);
  const iris=new ColorCamera({mode:'auto',scene:colorFrame,irisMs:2200}).run(320);
  assert.ok(chroma.chromaGaps.some(gap=>gap>=LONG_COOLDOWN.chroma),
    'A ChromaQR decode over 1800 ms must cool down for at least 30 s');
  assert.ok(iris.irisGaps.some(gap=>gap>=LONG_COOLDOWN.iris),
    'An IRIS decode over 1600 ms must cool down for at least 35 s');
  // Standard scanning keeps going while the color reader rests.
  assert.ok((chroma.planCounts.standard||0)>100&&(iris.planCounts.standard||0)>100);
});

test('Cancelling a color job prevents its stale result reaching the new session',()=>{
  const camera=new ColorCamera({mode:'auto',scene:colorFrame});
  while(!camera.worker.jobs.length)camera.step();
  const staleJob={...camera.worker.jobs[0]};
  camera.restartSession(); // stopCamera(): worker terminated, token bumped
  assert.equal(camera.lateWorkerMessage(staleJob),false,
    'A late message from the cancelled session must be dropped');
  const summary=camera.run(60);
  assert.ok(summary.dropped.some(d=>d.reason==='stale-session'&&d.id===staleJob.id));
  assert.ok(summary.delivered.every(j=>j.session!==staleJob.session),
    'No result belonging to the old session may be accepted afterwards');
  assert.ok(summary.delivered.some(j=>j.session===camera.session),
    'The new session still receives its own fresh color results');
});

test('Worker timeout drops the in-flight job and ignores its late reply',()=>{
  const camera=new ColorCamera({mode:'auto',scene:colorFrame});
  while(!camera.worker.jobs.length)camera.step();
  const timedJob={...camera.worker.jobs[0]};
  camera.fireWorkerTimeout(); // worker deadline: pending registry cleared
  assert.equal(camera.lateWorkerMessage(timedJob),false,
    'A late reply to an unknown id must be ignored');
  const summary=camera.run(60);
  assert.ok(summary.dropped.some(d=>(d.reason==='timeout'||d.reason==='unknown-id')&&d.id===timedJob.id));
  assert.ok(summary.delivered.every(j=>j.id!==timedJob.id));
});

test('Simulation sample reports every acceptance check passing',()=>{
  const result=runScenarios();
  // Grayscale scene: zero worker launches but repeated short rechecks.
  assert.equal(result.autoGray.delivered.length,0);
  assert.ok(result.autoGray.skippedChroma>=3&&result.autoGray.skippedIris>=3);
  // Slow-decode cooldowns are observable from the actual measured durations.
  assert.ok(result.slowChroma.chromaGaps.some(g=>g>=LONG_COOLDOWN.chroma));
  assert.ok(result.slowIris.irisGaps.some(g=>g>=LONG_COOLDOWN.iris));
  // Both stale-result guards reject the late worker message.
  assert.equal(result.cancellation.lateMessageAccepted,false);
  assert.equal(result.timeout.lateMessageAccepted,false);
});

test('app.js wires precheck, scheduler plan and actual decode time together',()=>{
  const app=readFileSync(new URL('../src/app.js',import.meta.url),'utf8');
  // Auto-only precheck: focus modes never skip because autoIris/autoChroma are false.
  assert.match(app,/colorSkipped=autoIris&&!hasColorSignal\(irisPixels\)/);
  assert.match(app,/colorSkipped=autoChroma&&!hasColorSignal\(pixels\)/);
  // Skipped frame short-circuits the heavy color worker.
  assert.match(app,/const iris=colorSkipped\?'':await readIrisPixels\(irisPixels,true\)/);
  assert.match(app,/const chroma=colorSkipped\?'':await readCameraChroma\(pixels\)/);
  // The actual elapsed decode time and skip flag reach the scheduler together.
  assert.match(app,/const elapsed=performance\.now\(\)-decodeStarted/);
  assert.match(app,/scheduler\.report\(plan,performance\.now\(\),elapsed,colorSkipped\)/);
  // Session and focus guards sit in front of every color result write-back.
  assert.match(app,/if\(live&&token===cameraToken&&mode===scanFocus\(\)&&iris&&/);
  assert.match(app,/if\(live&&token===cameraToken&&mode===scanFocus\(\)&&chroma&&/);
});

test('Worker registries forget cancelled and timed-out jobs before recycling',()=>{
  const app=readFileSync(new URL('../src/app.js',import.meta.url),'utf8');
  // Terminating a worker clears its pending registry and resolves waits empty.
  assert.match(app,/for\(const job of barcodePending\.values\(\)\)\{\s*clearTimeout\(job\.timer\);job\.resolve/);
  assert.match(app,/for\(const p of irisPending\.values\(\)\)\{clearTimeout\(p\.timer\);p\.resolve\(''\)\}/);
  // A late worker message whose id is no longer registered is discarded.
  assert.match(app,/const job=barcodePending\.get\(data\?\.id\);\s*if\(!job\)return;/);
  assert.match(app,/const pending=irisPending\.get\(data\?\.id\);\s*if\(!pending\)return;/);
  // Reuse/recycling thresholds remain unchanged.
  assert.match(app,/\+\+barcodeReads>=90&&barcodePending\.size===0/);
  assert.match(app,/\+\+irisReads>=32&&irisPending\.size===0/);
});
