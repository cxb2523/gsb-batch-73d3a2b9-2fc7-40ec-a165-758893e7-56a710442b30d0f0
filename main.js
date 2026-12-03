// Variables which the user can edit via dat.GUI
let springs = new function() {
  this.numSamples = 65;
  this.nodesPerLine = 150;
  this.springHeight = 14;
  this.springPhase = 13;
}

let spiral = new function() {
  this.inOutScale = 1.8;
  this.phase = 5.7;
}

let segments = new function() {
  this.segBrightness = 34;
  this.segBaseRadius = 40;
}

//The presets loaded into dat GUI.
const presetJSON = {
  "preset": "Segments Only",
  "remembered": {
    "Default": {
      "0": {
        "numSamples": 65,
        "nodesPerLine": 150,
        "springPhase": 13,
        "springHeight": 14
      },
      "1": {
        "inOutScale": 1.599332944113884,
        "phase": 5.186617184989917
      },
      "2": {
        "segBrightness": 37.146978910639895,
        "segBaseRadius": 40
      }
    },
    "Triangles": {
      "0": {
        "numSamples": 65,
        "nodesPerLine": 150,
        "springPhase": 100,
        "springHeight": 37.775509121533496
      },
      "1": {
        "inOutScale": 0.5102239600941513,
        "phase": 20.81918149097012
      },
      "2": {
        "segBrightness": 37.146978910639895,
        "segBaseRadius": 48.148079759324055
      }
    },
    "Flower": {
      "0": {
        "numSamples": 219.01266597081658,
        "nodesPerLine": 144.96275848037894,
        "springPhase": 83.36825087263828,
        "springHeight": 18.171547409178306
      },
      "1": {
        "inOutScale": 0.6191348584961245,
        "phase": 31.061206381095083
      },
      "2": {
        "segBrightness": 0,
        "segBaseRadius": 0
      }
    },
    "Segments Only": {
      "0": {
        "numSamples": 256,
        "nodesPerLine": 1,
        "springPhase": 0.1,
        "springHeight": 1
      },
      "1": {
        "inOutScale": 0.1,
        "phase": 1
      },
      "2": {
        "segBrightness": 50.34829992906089,
        "segBaseRadius": 49.24818984419248
      }
    }
  },
  "closed": true,
  "folders": {
    "Springs": {
      "preset": "Default",
      "closed": true,
      "folders": {}
    },
    "Spiral": {
      "preset": "Default",
      "closed": true,
      "folders": {}
    },
    "Segments": {
      "preset": "Default",
      "closed": true,
      "folders": {}
    }
  }
}

let gui = new dat.GUI({
  load: presetJSON,
  preset: 'Default'
});

gui.remember(springs);
gui.remember(spiral);
gui.remember(segments);

//Creating the folder structure to display all the GUI elements.
let f1 = gui.addFolder('Springs');
let numSamplesController = f1.add(springs,'numSamples',0,256).name("Number");
let nodesPerLineController = f1.add(springs,'nodesPerLine',1,300).name("Smoothness");
f1.add(springs,'springPhase',0.1,100).name("Springiness");
f1.add(springs,'springHeight',1,100).name("Height");

let f2 = gui.addFolder('Spiral');
f2.add(spiral,'inOutScale',0.1,10).name("Move In/Out");
f2.add(spiral,'phase',1,50).name("Phase");

let f3 = gui.addFolder('Segments');
let segBrightnessController = f3.add(segments,'segBrightness',0,100).name("Brightness");
let segBaseRadiusController = f3.add(segments,'segBaseRadius',0,100).name("Radius");

// Diagnostic counters, also used by tests/verify.html.
const stats = {
  mediaElementSourcesCreated: 0,
  chainBuilds: 0,
  chainTeardowns: 0,
  connectCalls: 0,
  disconnectCalls: 0,
  visualRebuilds: 0,
  disposedGeometries: 0,
  disposedMaterials: 0,
  framesRendered: 0
};

// ---------------------------------------------------------------------------
// WebAudioAPI — re-entrant audio analysis chain.
//
// Invariant: at any moment there is exactly ONE active chain
//   mediaElementSource -> analyser -> audioContext.destination
// for the single <audio> element. A MediaElementAudioSourceNode can only be
// created once per media element (a second createMediaElementSource call
// throws InvalidStateError), so the node is cached and reused; only its
// connections are torn down and rebuilt when a new file is chosen.
// ---------------------------------------------------------------------------
let audioContext = null;
let analyser = null;
let mediaElementSource = null;
let soundDataArray; // stays undefined until the first successful file load
let chainConnected = false;

const MAX_SOUND_VALUE = 256;

// Disconnects every node of the previous round's analysis chain.
// Never throws: disconnect() on an unconnected node would raise.
function teardownAudioChain() {
  if (mediaElementSource) {
    try { mediaElementSource.disconnect(); stats.disconnectCalls++; } catch (e) { /* already disconnected */ }
  }
  if (analyser) {
    try { analyser.disconnect(); stats.disconnectCalls++; } catch (e) { /* already disconnected */ }
  }
  chainConnected = false;
  stats.chainTeardowns++;
}

// (Re)builds the analysis chain for the given <audio> element.
// On failure nothing from the previous round is touched, so the previously
// playing file and its soundDataArray remain fully usable.
function ensureAudioChain(soundElement) {
  if (!audioContext) {
    audioContext = new (window.AudioContext || window.webkitAudioContext)();
    analyser = audioContext.createAnalyser();
    analyser.fftSize = 1024; //128, 256, 512, 1024 and 2048 are valid values.
    soundDataArray = new Uint8Array(analyser.frequencyBinCount);
  }

  if (!mediaElementSource) {
    // Exactly one source node per media element for the page's lifetime.
    mediaElementSource = audioContext.createMediaElementSource(soundElement);
    stats.mediaElementSourcesCreated++;
  }

  // Release the previous round's connections before wiring the new chain.
  teardownAudioChain();

  mediaElementSource.connect(analyser);
  stats.connectCalls++;
  analyser.connect(audioContext.destination);
  stats.connectCalls++;
  chainConnected = true;
  stats.chainBuilds++;
}

// Shared by the <input type=file> change handler and the test harness.
// Returns true when the new file was accepted; false on any failure,
// in which case the previous playback/analysis state is untouched.
function handleAudioFile(file) {
  const sound = document.getElementById("sound");

  // Build the chain BEFORE swapping the media URL. If this throws (e.g.
  // audio hardware unavailable), soundDataArray and playback stay as they were.
  try {
    ensureAudioChain(sound);
  } catch (err) {
    console.error("Audio chain rebuild failed; keeping previous playback state:", err);
    return false;
  }

  const previousUrl = (sound.src && sound.src.indexOf("blob:") === 0) ? sound.src : null;
  const objectUrl = URL.createObjectURL(file);
  sound.src = objectUrl;
  sound.controls = true;

  sound.addEventListener("error", function onError() {
    sound.removeEventListener("error", onError);
    // New file is unplayable: roll the element back to the previous file.
    if (previousUrl) {
      sound.src = previousUrl;
      sound.play().catch(function () { /* user can press play manually */ });
    }
    URL.revokeObjectURL(objectUrl);
  }, { once: true });

  sound.addEventListener("loadeddata", function onLoaded() {
    sound.removeEventListener("loadeddata", onLoaded);
    // New file decodes fine — the old blob is no longer needed.
    if (previousUrl) URL.revokeObjectURL(previousUrl);
  }, { once: true });

  if (audioContext.state === "suspended") {
    audioContext.resume().catch(function () { /* autoplay policy: play() below will surface the error */ });
  }
  sound.play().catch(function (err) {
    console.error("Audio playback failed:", err);
  });
  return true;
}

//When the user chooses audio to visualise, this function is called.
const audioInputEl = document.getElementById("audioInput");
audioInputEl.addEventListener("change", function () {
  // A cancelled picker fires change with no files — leave everything alone.
  if (!this.files || this.files.length === 0) {
    return;
  }
  handleAudioFile(this.files[0]);
  // Reset so selecting the SAME file again still fires "change".
  this.value = "";
});

//Returns the overall average sound of the soundDataArray, normalized between 0 and 1;
function getAverageOfDataArray(soundDataArray){
  if (!soundDataArray || soundDataArray.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < soundDataArray.length; i++){
    sum += soundDataArray[i];
  }
  let average = sum / soundDataArray.length;
  return average / MAX_SOUND_VALUE;
}

//Returns the average of a small sample of the array. Index declares which sample you want, ideal for iteration.
function getSampleOfSoundData(index, noSampleSections, soundDataArray){
  if (!soundDataArray || soundDataArray.length === 0 || noSampleSections <= 0) return 0;
  let sampleSize = Math.floor((soundDataArray.length/2) / noSampleSections);
  if (sampleSize <= 0) return 0;
  //Note division by 2. I think I accidently initalize the soundDataArray as twice as long as it needs to be?
  let minBound = index * sampleSize;
  let maxBound = (index + 1) * sampleSize;
  let sum = 0;

  for (let i = minBound; i < maxBound; i++){
    sum += soundDataArray[i];
  }
  let average = sum / sampleSize;

  return average / MAX_SOUND_VALUE;
}

// ---------------------------------------------------------------------------
// THREE js scene setup.
// ---------------------------------------------------------------------------
let scene = new THREE.Scene();
let camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.1, 1000);
let controls = new THREE.OrbitControls(camera);
controls.dampingFactor = 0.1;
controls.rotateSpeed = 0.005;
controls.target = new THREE.Vector3(0,10,0);
controls.enableDamping = true;
controls.enableKeys = false;
controls.enablePan = false;
controls.maxDistance = 400;

let renderer = new THREE.WebGLRenderer();
renderer.setSize( window.innerWidth, window.innerHeight );
document.body.appendChild( renderer.domElement );

camera.position.z = 0;
camera.position.y = 60;
controls.update();

// The skybox is created once and never participates in visual rebuilds.
createSkybox();

//Makes a subtle grey background.
function createSkybox(){
  let sphereBox = new THREE.SphereGeometry( 500, 32, 32 );
  let sphereMaterial = new THREE.MeshBasicMaterial( {color: 0x111111, side: THREE.DoubleSide} );
  let sphere = new THREE.Mesh( sphereBox, sphereMaterial );
  sphere.name = "skybox";
  scene.add( sphere );
}

// The currently mounted visual: a Group plus every geometry/material/mesh it
// owns. Animation frames may only ever touch this single, complete object.
let currentVisual = null;
let rebuildScheduled = false;

// GUI values can be fractional (presets such as "Flower") or zero (slider
// minimum). Everything downstream needs positive integer sample counts.
function resolveVisualConfig() {
  return {
    numSamples: Math.max(1, Math.min(256, Math.round(springs.numSamples))),
    nodesPerLine: Math.max(1, Math.min(300, Math.round(springs.nodesPerLine))),
    springPhase: springs.springPhase,
    springHeight: springs.springHeight,
    inOutScale: spiral.inOutScale,
    spiralPhase: spiral.phase,
    segBrightness: Math.max(0, Math.min(100, segments.segBrightness)),
    segBaseRadius: Math.max(0, Math.min(100, segments.segBaseRadius))
  };
}

//A small mathematical function to give X and Z coords of a spiral.
function getSpiralPosition(axis, i, cfg){
  let t = 1.5 + i*Math.PI*cfg.spiralPhase/(cfg.numSamples);
  //1.5 is an offset to stop a spiral being created at 0,0.
  if (axis == "X"){
    return t * cfg.inOutScale * Math.cos(t);
  } else {
    return t * cfg.inOutScale * Math.sin(t);
  }
}

//Returns a rainbow spectrum when iterated through with i, going from 0 to maxValue, with brightness as specified.
function getRainbowColour(i, maxValue, brightness){
  return new THREE.Color("hsl("+(i*359)/maxValue+", 100%, "+String(Math.floor(brightness))+"%)");
}

// Builds a complete, self-consistent set of visuals for cfg.
// Throwing here (e.g. context loss) leaves the scene untouched because the
// returned object is only swapped in by the caller after success.
function buildVisualObjects(cfg) {
  const group = new THREE.Group();
  const springMaterialArray = [];
  const springGeometryArray = [];
  const springsArray = [];
  const segmentGeometryArray = [];
  const segmentMaterialArray = [];
  const segmentsArray = [];

  try {
    for (let i = 0; i < cfg.numSamples; i++){
      segmentGeometryArray.push(new THREE.CircleGeometry(cfg.segBaseRadius, 64, i*2*Math.PI/cfg.numSamples, 2*Math.PI/cfg.numSamples));
      springGeometryArray.push(new THREE.Geometry()); //Vertices are added iteratively.

      springMaterialArray.push(new THREE.LineBasicMaterial({
        color: getRainbowColour(i, cfg.numSamples, 50)
      }));

      segmentMaterialArray.push(new THREE.MeshBasicMaterial( {
        color: getRainbowColour(i, cfg.numSamples, cfg.segBrightness),
        side: THREE.DoubleSide
      }));

      let XBaseline = getSpiralPosition("X", i, cfg);
      let ZBaseline = getSpiralPosition("Z", i, cfg);
      //The height (y value) of the vertices is determined by audio data, so we don't have to worry about it here.
      for (let j = 0; j < cfg.nodesPerLine; j++){
        springGeometryArray[i].vertices.push(new THREE.Vector3(XBaseline, 0, ZBaseline));
      }

      //Combine together the geometry and material to create the mesh, store this in the global array.
      let springLine = new THREE.Line(springGeometryArray[i], springMaterialArray[i]);
      let segmentMesh = new THREE.Mesh(segmentGeometryArray[i], segmentMaterialArray[i]);
      segmentMesh.rotateX( Math.PI / 2 ); //A circle is initally created in the wrong plane, so we rotate it here.
      group.add(springLine);
      group.add(segmentMesh);
      springsArray.push(springLine);
      segmentsArray.push(segmentMesh);
    }
  } catch (err) {
    // Don't leak GPU resources from a half-built visual on failure.
    springGeometryArray.forEach(function (g) { g.dispose(); stats.disposedGeometries++; });
    segmentGeometryArray.forEach(function (g) { g.dispose(); stats.disposedGeometries++; });
    springMaterialArray.forEach(function (m) { m.dispose(); stats.disposedMaterials++; });
    segmentMaterialArray.forEach(function (m) { m.dispose(); stats.disposedMaterials++; });
    throw err;
  }

  return {
    group: group,
    config: cfg,
    springMaterialArray: springMaterialArray,
    springGeometryArray: springGeometryArray,
    springsArray: springsArray,
    segmentGeometryArray: segmentGeometryArray,
    segmentMaterialArray: segmentMaterialArray,
    segmentsArray: segmentsArray
  };
}

// Releases GPU resources held by a visual that has left the scene.
function disposeVisualObjects(visual) {
  visual.springGeometryArray.forEach(function (g) { g.dispose(); stats.disposedGeometries++; });
  visual.segmentGeometryArray.forEach(function (g) { g.dispose(); stats.disposedGeometries++; });
  visual.springMaterialArray.forEach(function (m) { m.dispose(); stats.disposedMaterials++; });
  visual.segmentMaterialArray.forEach(function (m) { m.dispose(); stats.disposedMaterials++; });
}

// Clean rebuild: build the whole new visual first, then atomically swap it in
// and only afterwards remove + dispose the previous one. requestAnimationFrame
// callbacks run between tasks, never inside this function, so no frame can see
// a half-cleared scene or arrays that don't match springs.numSamples.
function rebuildVisuals() {
  const cfg = resolveVisualConfig();
  const next = buildVisualObjects(cfg); // throws -> currentVisual stays intact
  const previous = currentVisual;

  scene.add(next.group);
  currentVisual = next;

  if (previous) {
    scene.remove(previous.group);
    disposeVisualObjects(previous);
  }
  stats.visualRebuilds++;
}

// dat.GUI fires one onChange per changed controller; applying a preset fires
// several in a row. Coalesce them into one rebuild on the next task so
// rapid preset switching can never interleave partial rebuilds. A macrotask
// (setTimeout 0) is used rather than a microtask so the rebuild is also
// serviced under headless virtual-time test runs.
function scheduleVisualRebuild() {
  if (rebuildScheduled) return;
  rebuildScheduled = true;
  setTimeout(function () {
    rebuildScheduled = false;
    rebuildVisuals();
  }, 0);
}

//Declaring the controllers which trigger reset of the visualisers arrays.
numSamplesController.onChange(function () { scheduleVisualRebuild(); });
nodesPerLineController.onChange(function () { scheduleVisualRebuild(); });
segBrightnessController.onChange(function () { scheduleVisualRebuild(); });
segBaseRadiusController.onChange(function () { scheduleVisualRebuild(); });

// Initial, fully consistent visual.
rebuildVisuals();

//Code to animate the visualisation begins.
function updateMeshes(){
  const visual = currentVisual;
  if (!visual) return; // no visual mounted (e.g. rebuild failed): nothing safe to touch
  const cfg = visual.config;

  let volumeBoost = 0; //VolumeBoost is used to speed up the segments spinning.
  if (soundDataArray) {
    volumeBoost = getAverageOfDataArray(soundDataArray);
  }

  // Iterate over the ACTUAL mounted array lengths, never over the raw GUI
  // numbers, and bound every index by the arrays that back it.
  const count = Math.min(
    visual.springsArray.length,
    visual.segmentsArray.length,
    cfg.numSamples
  );

  for (let i = 0; i < count; i++){
    let sampleLevel = 1;

    //Carefully access the soundDataArray, as it doesn't exist until the user selects a sound file.
    if (soundDataArray) {
      sampleLevel = getSampleOfSoundData(i, count, soundDataArray);
    }

    //Update the springs.
    const geometry = visual.springsArray[i].geometry;
    const vertexCount = Math.min(geometry.vertices.length, cfg.nodesPerLine);
    const XBaseline = getSpiralPosition("X", i, cfg);
    const ZBaseline = getSpiralPosition("Z", i, cfg);

    for (let j = 0; j < vertexCount; j++){
      //Wave factor is a simple trig representation of a circle. You could make this any lissajous figure.
      //It's the amount the line point is offset by from the center line in the middle in of the spring.
      let waveFactorOne = Math.sin(Math.PI*cfg.springPhase*(j/cfg.nodesPerLine)) - 0.5;
      let waveFactorTwo = Math.cos(Math.PI*cfg.springPhase*(j/cfg.nodesPerLine)) - 0.5;

      geometry.vertices[j].set(
        XBaseline+waveFactorOne,
        sampleLevel*cfg.springHeight*(j/cfg.nodesPerLine),
        ZBaseline+waveFactorTwo
      );
    }
    geometry.verticesNeedUpdate = true;
    //This line is vital for animation of updated geometries.

    //Update the segments.
    visual.segmentsArray[i].scale.set(0.01+sampleLevel,0.01+sampleLevel,1);
    visual.segmentsArray[i].rotateZ(0.003+0.01*volumeBoost);
    //In this case, we have transformed on the mesh directly, so it knows to update already.
  }
}

function renderFrame() {
  controls.update();
  //Update the soundDataArray with the new wave frequency.
  if (soundDataArray && analyser){
    analyser.getByteFrequencyData(soundDataArray);
  }
  updateMeshes();
  renderer.render(scene, camera);
  stats.framesRendered++;
}

function animate() {
  requestAnimationFrame(animate);
  renderFrame();
}

animate();

// Test/verification API used by tests/verify.html and manual console checks.
window.visualizerTest = {
  // File handling -----------------------------------------------------------
  selectFile: function (file) { return handleAudioFile(file); },
  cancelSelection: function () {
    const input = document.getElementById("audioInput");
    input.value = "";
    input.dispatchEvent(new Event("change"));
  },
  // Preset handling ---------------------------------------------------------
  // Applies the same parameter bundles the dat.GUI presets use, then lets the
  // coalesced rebuild run (the real GUI onChange path does exactly this).
  applyPresetBundle: function (bundle) {
    if (bundle[0]) Object.assign(springs, bundle[0]);
    if (bundle[1]) Object.assign(spiral, bundle[1]);
    if (bundle[2]) Object.assign(segments, bundle[2]);
    scheduleVisualRebuild();
  },
  rebuildNow: rebuildVisuals,
  flushRebuild: function () { return new Promise(function (resolve) { setTimeout(resolve, 5); }); },
  nextFrames: function (n) {
    return new Promise(function (resolve) {
      function tick() {
        if (--n <= 0) resolve(); else requestAnimationFrame(tick);
      }
      requestAnimationFrame(tick);
    });
  },
  getState: function () {
    const v = currentVisual;
    return {
      rawNumSamples: springs.numSamples,
      effectiveNumSamples: v ? v.config.numSamples : 0,
      effectiveNodesPerLine: v ? v.config.nodesPerLine : 0,
      springsCount: v ? v.springsArray.length : 0,
      segmentsCount: v ? v.segmentsArray.length : 0,
      groupChildren: v ? v.group.children.length : 0,
      mountedVisualGroups: scene.children.filter(function (c) { return c.type === "Group"; }).length,
      skyboxPresent: scene.children.some(function (c) { return c.name === "skybox"; }),
      soundDataArrayDefined: typeof soundDataArray !== "undefined",
      soundDataArrayLength: soundDataArray ? soundDataArray.length : 0,
      sourceCreated: stats.mediaElementSourcesCreated === 1,
      mediaElementSourcesCreated: stats.mediaElementSourcesCreated,
      chainConnected: chainConnected,
      chainBuilds: stats.chainBuilds,
      connectCalls: stats.connectCalls,
      disconnectCalls: stats.disconnectCalls,
      visualRebuilds: stats.visualRebuilds,
      disposedGeometries: stats.disposedGeometries,
      disposedMaterials: stats.disposedMaterials,
      framesRendered: stats.framesRendered
    };
  },
  presetJSON: presetJSON
};
