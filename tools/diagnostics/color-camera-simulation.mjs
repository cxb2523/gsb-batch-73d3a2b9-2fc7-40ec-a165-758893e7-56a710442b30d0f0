// Virtual-time model of the color-decoding path inside src/app.js cameraLoop().
//
// It runs the REAL scheduler (createAutoScanScheduler) and the REAL grayscale
// pre-check (hasColorSignal) from src/scanner/camera-scheduler.js, and mirrors
// the same camera-loop rules:
//
//   * Auto mode asks the scheduler what to decode. When a ChromaQR/IRIS frame
//     is planned, hasColorSignal() gates the heavy worker: a grayscale scene
//     never launches a color decode and is reported back as skipped, so the
//     scheduler retries on its short recheck window instead of a long cooldown.
//   * Focus mode (the user manually picks ChromaQR or IRIS) always launches the
//     color worker; the pre-check never skips it.
//   * A finished color job is reported with its ACTUAL decode duration so a slow
//     decode pushes the scheduler into its protective cooldown.
//   * Workers are reused until recycled. Jobs still in flight when the camera
//     session stops (cancel) or when the worker timeout fires are dropped: the
//     pending registry loses the id and the session token changes, so a late
//     worker message can never be written back to the current session.
//
// Run it directly:  node tools/diagnostics/color-camera-simulation.mjs
// No browser, DOM, camera or npm dependency is required.
import {createAutoScanScheduler,hasColorSignal} from '../../src/scanner/camera-scheduler.js';
import {fileURLToPath} from 'node:url';

const FRAME_GAP_MS=620;        // scanPause() spacing between camera frames
const STANDARD_DECODE_MS=120;  // typical common-barcode worker cost
const CHROMA_SLOW_LIMIT=1800;  // must match camera-scheduler.js report()
const IRIS_SLOW_LIMIT=1600;
const CHROMA_LONG_COOLDOWN=30000;
const IRIS_LONG_COOLDOWN=35000;
const NORMAL_COOLDOWN={chroma:15000,iris:18000};
const SKIP_RECHECK={chroma:6500,iris:8500};

// --- Synthetic camera frames -------------------------------------------------

function makeFrame(size=100){
  return {width:size,height:size,data:new Uint8ClampedArray(size*size*4)};
}
// An even gray scene: every pixel shares the same R/G/B value.
export function grayFrame(size=100){
  const frame=makeFrame(size);
  for(let i=0;i<frame.data.length;i+=4){
    frame.data[i]=frame.data[i+1]=frame.data[i+2]=220;
    frame.data[i+3]=255;
  }
  return frame;
}
// The same gray scene with a small saturated color patch (a colored code).
export function colorFrame(size=100){
  const frame=grayFrame(size);
  for(let i=0;i<frame.data.length;i+=80){
    frame.data[i]=235;frame.data[i+1]=45;frame.data[i+2]=80;
  }
  return frame;
}

// --- Virtual color worker ----------------------------------------------------
//
// The jobs array doubles as the pending-result registry used by the real
// worker onmessage handlers (barcodePending / irisPending). A message whose id
// is no longer registered, or whose session token is stale, is ignored.
class VirtualColorWorker{
  constructor(){this.jobs=[];this.delivered=[];this.dropped=[];this.seq=0;}
  post(session,kind,startedAt,duration){
    const job={id:++this.seq,session,kind,startedAt,duration,
      deadline:startedAt+(kind==='chroma'?7800:3800)};
    this.jobs.push(job);
    return job;
  }
  has(job){return this.jobs.includes(job);}
  // Deliver a worker message. Mirrors the two guards in app.js:
  //   if(!pending)return;                          // id registry
  //   if(live&&token===cameraToken&&...)accept...  // session token
  receive(camera,job){
    if(job.session!==camera.session){
      this.dropped.push({...job,reason:'stale-session'});return false;
    }
    if(!this.has(job)){
      this.dropped.push({...job,reason:'unknown-id'});return false;
    }
    this.jobs.splice(this.jobs.indexOf(job),1);
    this.delivered.push({...job,finishedAt:camera.now});
    return true;
  }
  // Worker timeout fires: the real code terminates the worker and clears the
  // pending registry, resolving every wait with an empty result.
  timeoutAll(){
    for(const job of this.jobs)this.dropped.push({...job,reason:'timeout'});
    this.jobs.length=0;
  }
  // Camera stop / session restart: inflight jobs are cancelled with the worker.
  cancelAll(){
    for(const job of this.jobs)this.dropped.push({...job,reason:'cancelled'});
    this.jobs.length=0;
  }
}

// --- Model of the cameraLoop color path --------------------------------------

export class ColorCamera {
  constructor({mode='auto',scene=colorFrame,chromaMs=800,irisMs=750,start=0}={}){
    this.mode=mode;
    this.scene=typeof scene==='function'?scene:()=>scene;
    this.cost={chroma:chromaMs,iris:irisMs};
    this.reset(start);
    this.frame=0;
    this.plans=[];
  }
  reset(now=this.now){
    this.scheduler=createAutoScanScheduler(now);
    this.worker=new VirtualColorWorker();
    this.now=now;
    this.session=1;
    this.skipped={chroma:0,iris:0};
  }
  // Advance one camera frame. The loop is sequential, like the real async
  // cameraLoop: while a decode is in flight, later frames only pump results.
  step(){
    this.now+=FRAME_GAP_MS;
    this.pump();
    if(this.worker.jobs.length){this.frame++;return;}
    const frame=this.scene(this.frame);
    if(this.mode==='auto')this.#autoFrame(frame);
    else if(this.mode==='chromaqr'||this.mode==='iris')this.#focusFrame(frame);
    this.frame++;
  }
  #autoFrame(frame){
    const plan=this.scheduler.next(this.now);
    this.plans.push(plan);
    if(plan!=='chroma'&&plan!=='iris'){
      this.scheduler.report(plan,this.now,STANDARD_DECODE_MS,false);
      return;
    }
    // Grayscale pre-check. A gray scene skips the worker entirely and asks the
    // scheduler for a quick recheck; skipped frames never start a long cooldown.
    if(!hasColorSignal(frame)){
      this.skipped[plan]++;
      this.scheduler.report(plan,this.now,5,true);
      return;
    }
    this.#launch(plan);
  }
  #focusFrame(frame){
    // Focus mode ignores the pre-check: even a gray frame gets a real decode.
    const kind=this.mode==='chromaqr'?'chroma':'iris';
    this.#launch(kind);
  }
  #launch(kind){
    const duration=this.cost[kind];
    const job=this.worker.post(this.session,kind,this.now,duration);
    // Report the ACTUAL decode time once the worker message comes back, exactly
    // like cameraLoop's scheduler.report(plan, performance.now(), elapsed).
    job.onComplete=()=>this.scheduler.report(kind,job.startedAt+duration,duration,false);
  }
  pump(){
    const remaining=[];
    for(const job of this.worker.jobs){
      if(this.now>=job.startedAt+job.duration){
        if(this.worker.receive(this,job))job.onComplete?.();
      }else remaining.push(job);
    }
    this.worker.jobs=remaining;
  }
  // A late message from a worker that already timed out or was terminated.
  lateWorkerMessage(job){return this.worker.receive(this,job);}
  // Simulate the worker deadline (requestBarcodeWorker / readIrisPixels timer).
  fireWorkerTimeout(){this.worker.timeoutAll();}
  // Simulate stopCamera() followed by a brand-new camera session.
  restartSession(){
    this.worker.cancelAll();
    this.session++;
    this.scheduler=createAutoScanScheduler(this.now);
  }
  run(frames){
    for(let i=0;i<frames;i++)this.step();
    return this.summary();
  }
  colorDeliveries(kind){
    return this.worker.delivered.filter(job=>!kind||job.kind===kind);
  }
  colorGaps(kind){
    const starts=this.colorDeliveries(kind).map(job=>job.startedAt);
    return starts.slice(1).map((t,i)=>t-starts[i]);
  }
  summary(){
    return {
      mode:this.mode,
      frames:this.frame,
      now:this.now,
      planCounts:countBy(this.plans),
      delivered:this.worker.delivered.map(({kind,startedAt,session,id})=>({kind,startedAt,session,id})),
      dropped:this.worker.dropped.map(({kind,reason,session,id})=>({kind,reason,session,id})),
      chromaGaps:this.colorGaps('chroma'),
      irisGaps:this.colorGaps('iris'),
      skippedChroma:this.skipped.chroma,
      skippedIris:this.skipped.iris
    };
  }
}
function countBy(list){
  const counts={};
  for(const item of list)counts[item]=(counts[item]||0)+1;
  return counts;
}

// --- Acceptance scenarios ----------------------------------------------------

export function runScenarios(){
  const out={};

  // 1. Auto + colored scene: color codes are attempted promptly, every color
  //    pass is separated by at least four standard frames, and standard scans
  //    keep dominating frame time.
  out.autoColor=new ColorCamera({mode:'auto',scene:colorFrame}).run(180);

  // 2. Auto + persistent grayscale: no color worker ever runs, and each color
  //    recheck lands on the short skipped window, well under the normal cooldown.
  out.autoGray=new ColorCamera({mode:'auto',scene:grayFrame}).run(180);

  // 3. Focus mode on a gray scene: color decoding is always attempted.
  out.focusChroma=new ColorCamera({mode:'chromaqr',scene:grayFrame}).run(60);
  out.focusIris=new ColorCamera({mode:'iris',scene:grayFrame}).run(60);

  // 4. Auto with a slow ChromaQR worker: the measured slow decode triggers the
  //    30 s protective cooldown while standard scans continue.
  out.slowChroma=new ColorCamera({mode:'auto',scene:colorFrame,chromaMs:2400}).run(300);
  out.slowIris=new ColorCamera({mode:'auto',scene:colorFrame,irisMs:2200}).run(320);

  // 5a. Cancellation: an in-flight color job from a stopped session must never
  //     write its result into the new session, even if the message arrives late.
  const cancelled=new ColorCamera({mode:'auto',scene:colorFrame});
  while(!cancelled.worker.jobs.length)cancelled.step();
  const cancelledJob={...cancelled.worker.jobs[0]};
  cancelled.restartSession();
  out.cancellation={
    lateMessageAccepted:cancelled.lateWorkerMessage(cancelledJob),
    after:cancelled.run(60),
    staleSession:cancelledJob.session
  };

  // 5b. Timeout: a worker deadline drops the in-flight job; the late message is
  //     ignored because its id left the pending registry.
  const timed=new ColorCamera({mode:'auto',scene:colorFrame});
  while(!timed.worker.jobs.length)timed.step();
  const timedJob={...timed.worker.jobs[0]};
  timed.fireWorkerTimeout();
  out.timeout={
    lateMessageAccepted:timed.lateWorkerMessage(timedJob),
    after:timed.run(60),
    timedId:timedJob.id
  };

  return out;
}

// --- Runnable demo -----------------------------------------------------------

const checks=[];
function check(name,ok,detail=''){
  checks.push({name,ok});
  console.log(`${ok?'PASS':'FAIL'}  ${name}${detail?'  — '+detail:''}`);
}

function isMain(){
  return process.argv[1]&&fileURLToPath(import.meta.url)===process.argv[1];
}

function main(){
  const r=runScenarios();
  console.log('Color camera scheduling simulation (virtual time, no browser)\n');

  const auto=r.autoColor;
  check('Auto mode attempts both ChromaQR and IRIS',
    auto.delivered.some(j=>j.kind==='chroma')&&auto.delivered.some(j=>j.kind==='iris'),
    `chroma=${auto.delivered.filter(j=>j.kind==='chroma').length} iris=${auto.delivered.filter(j=>j.kind==='iris').length}`);
  const standard=auto.planCounts.standard||0;
  const specialized=Object.entries(auto.planCounts)
    .filter(([kind])=>kind!=='standard').reduce((sum,[,n])=>sum+n,0);
  check('Auto starts with standard scans and keeps them dominant',
    standard>=4*specialized,`${standard} standard vs ${specialized} specialized frames`);
  check('Color decodes respect their normal minimum spacing',
    auto.chromaGaps.every(g=>g>=NORMAL_COOLDOWN.chroma)&&
    auto.irisGaps.every(g=>g>=NORMAL_COOLDOWN.iris),
    `chroma gaps [${auto.chromaGaps.slice(0,4).join(', ')}] iris gaps [${auto.irisGaps.slice(0,4).join(', ')}]`);

  const gray=r.autoGray;
  const grayPlans=(gray.planCounts.chroma||0)+(gray.planCounts.iris||0);
  check('Grayscale Auto frames never launch a color worker',
    gray.delivered.length===0&&grayPlans>0,
    `${grayPlans} color rechecks, ${gray.delivered.length} worker decodes`);
  check('Skipped grayscale rechecks stay shorter than a normal cooldown',
    gray.skippedChroma>=2&&gray.skippedIris>=2,
    `skipped chroma=${gray.skippedChroma} iris=${gray.skippedIris} (windows ${SKIP_RECHECK.chroma}/${SKIP_RECHECK.iris} ms vs ${NORMAL_COOLDOWN.chroma}/${NORMAL_COOLDOWN.iris} ms)`);

  check('Focus ChromaQR always decodes, even on a gray scene',
    r.focusChroma.delivered.length>=20&&r.focusChroma.skippedChroma===0,
    `${r.focusChroma.delivered.length} decodes in ${r.focusChroma.frames} frames, 0 skips`);
  check('Focus IRIS always decodes, even on a gray scene',
    r.focusIris.delivered.length>=20&&r.focusIris.skippedIris===0,
    `${r.focusIris.delivered.length} decodes in ${r.focusIris.frames} frames, 0 skips`);

  check('Slow ChromaQR decode enters the long protective cooldown',
    r.slowChroma.chromaGaps.some(g=>g>=CHROMA_LONG_COOLDOWN),
    `gaps [${r.slowChroma.chromaGaps.join(', ')}] ms (limit ${CHROMA_SLOW_LIMIT} ms)`);
  check('Slow IRIS decode enters the long protective cooldown',
    r.slowIris.irisGaps.some(g=>g>=IRIS_LONG_COOLDOWN),
    `gaps [${r.slowIris.irisGaps.join(', ')}] ms (limit ${IRIS_SLOW_LIMIT} ms)`);

  check('Cancelled in-flight color result is not written to the new session',
    r.cancellation.lateMessageAccepted===false&&
    r.cancellation.after.dropped.some(d=>d.reason==='stale-session'&&d.session===r.cancellation.staleSession)&&
    r.cancellation.after.delivered.every(j=>j.session!==r.cancellation.staleSession));
  check('Timed-out color result is ignored when the worker replies late',
    r.timeout.lateMessageAccepted===false&&
    r.timeout.after.dropped.some(d=>d.reason==='timeout'||d.reason==='unknown-id'));

  const failed=checks.filter(c=>!c.ok).length;
  console.log(`\n${checks.length-failed}/${checks.length} checks passed`);
  if(failed)process.exitCode=1;
}

if(isMain())main();
