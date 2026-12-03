import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  THREE,
  createGraph,
  nextUpdate,
  isDisposed,
  allLiveResourcesIntact,
  liveResources,
  countByType,
  objectsOfType
} from './helpers.mjs';

// ---------------------------------------------------------------------------
// 1. Incremental node/link add & remove on repeated graphData replacement
// ---------------------------------------------------------------------------
test('graphData replacement adds/removes nodes and links incrementally', async () => {
  const { graph, scene } = await createGraph();

  graph.graphData({
    nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
    links: [{ source: 'a', target: 'b' }, { source: 'b', target: 'c' }]
  });
  await nextUpdate();

  assert.equal(objectsOfType(scene, 'node').length, 3);
  assert.equal(objectsOfType(scene, 'link').length, 2);

  // Keep node objects by reference; drop one node and one link.
  const nodes = graph.graphData().nodes;
  const [keepLink] = graph.graphData().links;
  const survivingNode = nodes.find(n => n.id === 'a');
  const survivingNodeObj = survivingNode.__threeObj;

  graph.graphData({
    nodes: nodes.filter(n => n.id !== 'c'),
    links: [keepLink]
  });
  await nextUpdate();

  assert.equal(objectsOfType(scene, 'node').length, 2, 'one node object removed');
  assert.equal(objectsOfType(scene, 'link').length, 1, 'one link object removed');

  // Surviving node keeps its three object (identity-based digest, not full teardown)
  assert.equal(survivingNode.__threeObj, survivingNodeObj, 'surviving node object reused');
  assert.ok(scene.children.includes(survivingNodeObj), 'surviving object still in scene');

  // Add a brand new node and link.
  graph.graphData({
    nodes: [...graph.graphData().nodes, { id: 'd' }],
    links: [...graph.graphData().links, { source: 'a', target: 'd' }]
  });
  await nextUpdate();
  assert.equal(objectsOfType(scene, 'node').length, 3);
  assert.equal(objectsOfType(scene, 'link').length, 2);

  assert.ok(allLiveResourcesIntact(scene), 'no disposed resource referenced by scene');
});

// ---------------------------------------------------------------------------
// 2. nodeVisibility / linkVisibility filtering: leave scene and rebuild on restore
// ---------------------------------------------------------------------------
test('visibility toggles detach objects and rebuild them with current styles', async () => {
  const { graph, scene } = await createGraph();
  graph.nodeColor(n => n.color);
  graph.graphData({
    nodes: [
      { id: 'a', color: '#ff0000' },
      { id: 'b', color: '#00ff00' }
    ],
    links: [{ source: 'a', target: 'b', color: '#0000ff' }]
  });
  await nextUpdate();
  assert.equal(objectsOfType(scene, 'node').length, 2);
  assert.equal(objectsOfType(scene, 'link').length, 1);

  // Hide node b and the only link.
  graph.nodeVisibility(n => n.id !== 'b');
  graph.linkVisibility(() => false);
  await nextUpdate();
  assert.equal(objectsOfType(scene, 'node').length, 1);
  assert.equal(objectsOfType(scene, 'link').length, 0, 'hidden link leaves the scene');
  assert.ok(!scene.children.some(o => o.__data && o.__data.id === 'b'), 'hidden node detached');

  // Restyle while hidden, then make visible again: rebuilt object must use the new style.
  graph.nodeColor(() => '#123456');
  graph.nodeVisibility(() => true);
  graph.linkVisibility(() => true);
  await nextUpdate();
  assert.equal(objectsOfType(scene, 'node').length, 2, 'node rebuilt on re-show');
  assert.equal(objectsOfType(scene, 'link').length, 1, 'link rebuilt on re-show');

  const rebuiltB = scene.children.find(o => o.__graphObjType === 'node' && o.__data.id === 'b');
  assert.equal(rebuiltB.material.color.getHexString(), '123456', 'rebuilt node uses current color');
  assert.ok(allLiveResourcesIntact(scene));
});

// ---------------------------------------------------------------------------
// 3. Shared default sphere geometry/material: removing one node must not break the other
// ---------------------------------------------------------------------------
test('shared node geometry & material survive removal of a co-owner', async () => {
  const { graph, scene } = await createGraph();
  graph.graphData({
    nodes: [
      { id: 'a', color: 'red', val: 2 },
      { id: 'b', color: 'red', val: 2 },
      { id: 'c', color: 'blue', val: 2 }
    ],
    links: []
  });
  await nextUpdate();

  const nodeA = scene.children.find(o => o.__data && o.__data.id === 'a');
  const nodeB = scene.children.find(o => o.__data && o.__data.id === 'b');
  const nodeC = scene.children.find(o => o.__data && o.__data.id === 'c');

  assert.equal(nodeA.material, nodeB.material, 'red nodes share a material');
  assert.equal(nodeA.geometry, nodeB.geometry, 'equal-size nodes share a geometry');
  assert.notEqual(nodeA.material, nodeC.material, 'different colors use different materials');

  const sharedMaterial = nodeA.material;
  const sharedGeometry = nodeA.geometry;

  graph.graphData({
    nodes: [
      { id: 'a', color: 'red', val: 2 },
      { id: 'c', color: 'blue', val: 2 }
    ],
    links: []
  });
  await nextUpdate();

  assert.ok(!isDisposed(sharedMaterial), 'shared red material NOT disposed (still owned by a)');
  assert.ok(!isDisposed(sharedGeometry), 'shared sphere geometry NOT disposed (still owned by a)');
  assert.equal(nodeA.material, sharedMaterial);
  assert.equal(nodeA.geometry, sharedGeometry);
  assert.ok(allLiveResourcesIntact(scene));

  // Drop both red nodes, leaving only the blue node: the red material now has
  // no owner and must be released. The sphere geometry is keyed by value and
  // still owned by node c (same val), so it must remain alive here.
  graph.graphData({
    nodes: [{ id: 'c', color: 'blue', val: 2 }],
    links: []
  });
  await nextUpdate();
  assert.ok(isDisposed(sharedMaterial), 'material disposed once its last owner is gone');
  assert.ok(!isDisposed(sharedGeometry), 'geometry retained while node c still uses that size');
  assert.ok(allLiveResourcesIntact(scene), 'remaining node still intact');

  // Removing the last node referencing that geometry size releases it too.
  graph.graphData({ nodes: [], links: [] });
  await nextUpdate();
  assert.ok(isDisposed(sharedGeometry), 'geometry disposed once its last owner is gone');
  assert.ok(allLiveResourcesIntact(scene));
});

// ---------------------------------------------------------------------------
// 4. Shared default cylinder/line materials across links, incl. style changes
// ---------------------------------------------------------------------------
test('shared link materials are reference counted through style changes and removal', async () => {
  const { graph, scene } = await createGraph();
  graph.linkWidth(1); // cylinder meshes
  graph.graphData({
    nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
    links: [
      { source: 'a', target: 'b', color: 'orange' },
      { source: 'b', target: 'c', color: 'orange' }
    ]
  });
  await nextUpdate();
  // tick once so the line meshes get their cylinder geometry attached
  graph.tickFrame();

  const linkObjs = objectsOfType(scene, 'link');
  assert.equal(linkObjs.length, 2);
  const line0 = linkObjs[0].children.length ? linkObjs[0].children[0] : linkObjs[0];
  const line1 = linkObjs[1].children.length ? linkObjs[1].children[0] : linkObjs[1];
  assert.equal(line0.material, line1.material, 'same-color links share material');
  const sharedMat = line0.material;

  // Recolor only the first link: its old shared material must stay alive for link 2.
  const data = graph.graphData();
  data.links[0].color = 'purple';
  graph.graphData({ nodes: data.nodes, links: data.links });
  await nextUpdate();

  assert.ok(!isDisposed(sharedMat), 'old shared material survives while link 2 uses it');
  assert.ok(allLiveResourcesIntact(scene));

  // Remove link 2: now the orange material has no owner and is released.
  graph.graphData({ nodes: data.nodes, links: [data.links[0]] });
  await nextUpdate();
  assert.ok(isDisposed(sharedMat), 'orphaned material disposed after last owner removed');
  assert.ok(allLiveResourcesIntact(scene));
});

// ---------------------------------------------------------------------------
// 5. Custom shared nodeThreeObject resources (geometry/material shared by design)
// ---------------------------------------------------------------------------
test('user-provided shared node object resources are not disposed prematurely', async () => {
  const { graph, scene } = await createGraph();

  const sharedGeometry = new THREE.BoxGeometry(2, 2, 2);
  const sharedMaterial = new THREE.MeshLambertMaterial({ color: 0x00ff00 });
  // Accessor returns the SAME geometry/material pair for every node (distinct object wrappers).
  graph.nodeThreeObject(() => new THREE.Mesh(sharedGeometry, sharedMaterial));

  graph.graphData({ nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], links: [] });
  await nextUpdate();
  const nodeObjs = objectsOfType(scene, 'node');
  assert.equal(nodeObjs.length, 3);
  assert.ok(nodeObjs.every(o => o.geometry === sharedGeometry && o.material === sharedMaterial));

  graph.graphData({ nodes: [{ id: 'a' }], links: [] });
  await nextUpdate();
  assert.ok(!isDisposed(sharedGeometry), 'shared custom geometry stays alive');
  assert.ok(!isDisposed(sharedMaterial), 'shared custom material stays alive');
  assert.ok(allLiveResourcesIntact(scene));
});

// ---------------------------------------------------------------------------
// 6. Shared custom linkMaterial is not destroyed while a visible link uses it
// ---------------------------------------------------------------------------
test('shared custom linkMaterial is reference counted', async () => {
  const { graph, scene } = await createGraph();
  const sharedMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  graph.linkMaterial(() => sharedMat);
  graph.graphData({
    nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
    links: [{ source: 'a', target: 'b' }, { source: 'b', target: 'c' }]
  });
  await nextUpdate();
  assert.equal(objectsOfType(scene, 'link').length, 2);

  graph.graphData({
    nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
    links: [{ source: 'a', target: 'b' }]
  });
  await nextUpdate();
  assert.ok(!isDisposed(sharedMat), 'shared link material survives co-owner removal');
  assert.ok(allLiveResourcesIntact(scene));
});

// ---------------------------------------------------------------------------
// 7. Cyclic directional particles & arrows are removed with their link
// ---------------------------------------------------------------------------
test('cyclic particle groups and arrows are cleaned up with their link', async () => {
  const { graph, scene } = await createGraph();
  graph.linkDirectionalParticles(2);
  graph.linkDirectionalArrowLength(4);
  graph.graphData({
    nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
    links: [{ source: 'a', target: 'b' }, { source: 'b', target: 'c' }]
  });
  await nextUpdate();

  assert.equal(objectsOfType(scene, 'photons').length, 2);
  assert.equal(objectsOfType(scene, 'arrow').length, 2);
  const photonMeshesBefore = countByType(scene);
  assert.equal((photonMeshesBefore.photons || 0), 2);

  graph.graphData({
    nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
    links: [{ source: 'b', target: 'c' }]
  });
  await nextUpdate();

  assert.equal(objectsOfType(scene, 'photons').length, 1, 'one cyclic photon group removed');
  assert.equal(objectsOfType(scene, 'arrow').length, 1, 'one arrow removed');
  assert.ok(!scene.children.some(o => o.__linkThreeObjType === 'photons' && o.children.length === 0),
    'no empty photon group left behind');
  assert.ok(allLiveResourcesIntact(scene));

  // Hiding a link also removes its particles and arrows.
  graph.linkVisibility(() => false);
  await nextUpdate();
  assert.equal(objectsOfType(scene, 'photons').length, 0);
  assert.equal(objectsOfType(scene, 'arrow').length, 0);
  assert.ok(allLiveResourcesIntact(scene));
});

// ---------------------------------------------------------------------------
// 8. emitParticle single-hop groups: expiry, link removal, and no leftover groups
// ---------------------------------------------------------------------------
test('single-hop emitted particles and their groups are fully cleaned up', async () => {
  const { graph, scene } = await createGraph();
  graph.linkDirectionalParticleSpeed(0.5); // expires after 2 ticks
  const link = { source: 'a', target: 'b' };
  graph.graphData({
    nodes: [{ id: 'a' }, { id: 'b' }],
    links: [link]
  });
  await nextUpdate();

  graph.emitParticle(link);
  await nextUpdate();
  let hopGroups = objectsOfType(scene, 'singleHopPhotons');
  assert.equal(hopGroups.length, 1, 'single-hop group added to scene');
  assert.equal(hopGroups[0].children.length, 1);

  // Drive the animation until the particle finishes its single hop.
  for (let i = 0; i < 5; i++) graph.tickFrame();
  assert.equal(objectsOfType(scene, 'singleHopPhotons').length, 0,
    'empty single-hop group removed from scene after particle expiry');
  assert.equal(link.__singleHopPhotonsObj, undefined, 'link reference to hop group cleared');

  // Re-emit, then remove the link: the group must leave with it.
  graph.emitParticle(link);
  await nextUpdate();
  assert.equal(objectsOfType(scene, 'singleHopPhotons').length, 1);
  graph.graphData({ nodes: [{ id: 'a' }, { id: 'b' }], links: [] });
  await nextUpdate();
  assert.equal(objectsOfType(scene, 'singleHopPhotons').length, 0,
    'single-hop group removed together with its link');
  assert.ok(allLiveResourcesIntact(scene));
});

// ---------------------------------------------------------------------------
// 9. tickFrame keeps advancing layout and particle animation after syncs
// ---------------------------------------------------------------------------
test('tickFrame advances layout and particles after data replacement', async () => {
  const { graph, scene } = await createGraph();
  graph.linkDirectionalParticles(1).linkDirectionalParticleSpeed(0.1);
  graph.graphData({
    nodes: [{ id: 'a' }, { id: 'b' }],
    links: [{ source: 'a', target: 'b' }]
  });
  await nextUpdate();

  const node = scene.children.find(o => o.__graphObjType === 'node');
  const posBefore = { x: node.position.x, y: node.position.y };
  // Run several engine ticks.
  for (let i = 0; i < 10; i++) graph.tickFrame();
  const moved = node.position.x !== posBefore.x || node.position.y !== posBefore.y;
  assert.ok(moved, 'force layout keeps ticking (node position changed)');

  const photonGroup = objectsOfType(scene, 'photons')[0];
  assert.ok(photonGroup && photonGroup.children.length >= 1);
  const photon = photonGroup.children[0];
  const p0 = { ...photon.position };
  for (let i = 0; i < 5; i++) graph.tickFrame();
  assert.ok(
    photon.position.x !== p0.x || photon.position.y !== p0.y || photon.position.z !== p0.z,
    'cyclic particle animation keeps advancing'
  );

  // Replace data mid-flight and confirm tickFrame still works without errors.
  graph.graphData({
    nodes: [{ id: 'x' }, { id: 'y' }, { id: 'z' }],
    links: [{ source: 'x', target: 'y' }, { source: 'y', target: 'z' }]
  });
  await nextUpdate();
  assert.doesNotThrow(() => {
    for (let i = 0; i < 10; i++) graph.tickFrame();
  });
  assert.ok(allLiveResourcesIntact(scene));
});

// ---------------------------------------------------------------------------
// 10. Full graphData swap (all-new object references) rebuilds and releases old resources
// ---------------------------------------------------------------------------
test('full graphData swap rebuilds scene and releases exclusively-owned old resources', async () => {
  const { graph, scene } = await createGraph();
  graph.graphData({
    nodes: [{ id: 'a', color: 'red', val: 1 }, { id: 'b', color: 'red', val: 1 }],
    links: [{ source: 'a', target: 'b' }]
  });
  await nextUpdate();
  const oldResources = liveResources(scene);
  assert.ok(oldResources.geometries.size > 0);
  const oldLineGeometry = [...oldResources.geometries].find(g => g.type === 'BufferGeometry');
  const oldNodeMaterial = [...oldResources.materials].find(m => m.type === 'MeshLambertMaterial');
  const oldSphereGeometry = [...oldResources.geometries].find(g => g.type === 'SphereGeometry');

  // Completely fresh references (typical remote data refresh). Change both
  // color and node value so every old geometry/material becomes orphaned.
  graph.graphData({
    nodes: [
      { id: 'a', color: 'teal', val: 8 },
      { id: 'b', color: 'teal', val: 8 },
      { id: 'c', color: 'teal', val: 8 }
    ],
    links: [{ source: 'a', target: 'b' }, { source: 'b', target: 'c' }]
  });
  await nextUpdate();

  assert.equal(objectsOfType(scene, 'node').length, 3);
  assert.equal(objectsOfType(scene, 'link').length, 2);

  // Every old resource lost all its owners in this swap and must be released.
  for (const g of oldResources.geometries) {
    assert.ok(isDisposed(g), `old ${g.type} released after full swap`);
  }
  for (const m of oldResources.materials) {
    assert.ok(isDisposed(m), `old ${m.type} released after full swap`);
  }
  assert.ok(isDisposed(oldLineGeometry), 'per-link line geometry released');
  assert.ok(isDisposed(oldNodeMaterial), 'old-color node material released');
  assert.ok(isDisposed(oldSphereGeometry), 'old-size sphere geometry released');
  assert.ok(allLiveResourcesIntact(scene), 'no live object references a disposed resource');
});

test('reused node geometry survives a swap when the same size is retained', async () => {
  const { graph, scene } = await createGraph();
  graph.graphData({ nodes: [{ id: 'a', val: 3 }], links: [] });
  await nextUpdate();
  const sphere = scene.children.find(o => o.__graphObjType === 'node').geometry;

  // Same id + same value: identity digest reuses node a's object/geometry.
  graph.graphData({ nodes: [{ id: 'a', val: 3 }, { id: 'b', val: 3 }], links: [] });
  await nextUpdate();
  const nodes = objectsOfType(scene, 'node');
  assert.equal(nodes.length, 2);
  assert.ok(!isDisposed(sphere), 'reused sphere geometry is not disposed');
  // The surviving node keeps its exact geometry instance.
  const nodeA = scene.children.find(o => o.__data && o.__data.id === 'a');
  assert.equal(nodeA.geometry, sphere, 'surviving node retains its geometry instance');
  // Every visible geometry is alive (no black/broken objects).
  assert.ok(allLiveResourcesIntact(scene));
});

// ---------------------------------------------------------------------------
// 11. Custom single-hop particle object sharing: a co-owner's expiry must not
//     release resources still used by a live particle.
// ---------------------------------------------------------------------------
test('shared custom particle resources survive while another particle still uses them', async () => {
  const { graph, scene } = await createGraph();

  const sharedGeo = new THREE.SphereGeometry(0.4, 6, 6);
  const sharedMat = new THREE.MeshLambertMaterial({ color: 0xff00ff });
  graph.linkDirectionalParticleThreeObject(() => new THREE.Mesh(sharedGeo, sharedMat));

  const fastLink = { source: 'a', target: 'b' };
  const slowLink = { source: 'b', target: 'c' };
  graph.graphData({ nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], links: [fastLink, slowLink] });
  await nextUpdate();

  // First particle expires in one tick; second barely moves.
  graph.linkDirectionalParticleSpeed(l => (l === fastLink ? 2 : 0.01));
  graph.emitParticle(fastLink);
  graph.emitParticle(slowLink);
  await nextUpdate();
  assert.equal(objectsOfType(scene, 'singleHopPhotons').length, 2);

  graph.tickFrame(); // fast particle overshoots and is removed; slow one keeps going

  assert.equal(objectsOfType(scene, 'singleHopPhotons').length, 1, 'fast particle group removed');
  assert.ok(!isDisposed(sharedGeo), 'shared geometry kept alive by the surviving particle');
  assert.ok(!isDisposed(sharedMat), 'shared material kept alive by the surviving particle');
  assert.ok(allLiveResourcesIntact(scene));

  // Once the surviving particle also expires, resources are finally released.
  graph.linkDirectionalParticleSpeed(2);
  graph.tickFrame();
  assert.equal(objectsOfType(scene, 'singleHopPhotons').length, 0);
  assert.ok(isDisposed(sharedGeo) && isDisposed(sharedMat), 'resources released at last owner expiry');
});

// ---------------------------------------------------------------------------
// 13. refresh() rebuilds all objects without leaking or corrupting resources
// ---------------------------------------------------------------------------
test('refresh() flushes and rebuilds every object safely', async () => {
  const { graph, scene } = await createGraph();
  graph.graphData({
    nodes: [{ id: 'a', color: 'red' }, { id: 'b', color: 'red' }],
    links: [{ source: 'a', target: 'b' }]
  });
  await nextUpdate();
  const before = liveResources(scene);

  graph.refresh();
  await nextUpdate();

  assert.equal(objectsOfType(scene, 'node').length, 2);
  assert.equal(objectsOfType(scene, 'link').length, 1);
  // Old exclusively-held resources were released during the flush.
  for (const m of before.materials) assert.ok(isDisposed(m), 'old material released on refresh');
  assert.ok(allLiveResourcesIntact(scene), 'rebuilt scene has no disposed live resources');
});

// ---------------------------------------------------------------------------
// 14. tickFrame geometry rebuilds (cylinder/tube) do not leak across frames
// ---------------------------------------------------------------------------
test('tickFrame rebuilds per-frame tube geometries without leaking', async () => {
  const { graph, scene } = await createGraph();
  graph.linkWidth(1);                 // cylinder meshes
  graph.linkCurvature(0.5);           // curved => TubeGeometry rebuilt each tick
  graph.linkDirectionalArrowLength(3);
  graph.graphData({
    nodes: [{ id: 'a' }, { id: 'b' }],
    links: [{ source: 'a', target: 'b' }]
  });
  await nextUpdate();

  const linkObj = objectsOfType(scene, 'link')[0];
  const line = linkObj.children.length ? linkObj.children[0] : linkObj;

  const firstGeos = new Set();
  for (let i = 0; i < 5; i++) {
    graph.tickFrame();
    firstGeos.add(line.geometry);
  }
  // A new TubeGeometry is produced per tick while curved.
  assert.ok(firstGeos.size >= 2, 'tube geometry rebuilt across ticks');
  // All superseded geometries must have been released (no per-frame leak).
  const current = line.geometry;
  for (const g of firstGeos) {
    if (g !== current) assert.ok(isDisposed(g), 'superseded tube geometry disposed');
  }
  assert.ok(!isDisposed(current), 'current tube geometry alive');
  assert.ok(allLiveResourcesIntact(scene));
});

// ---------------------------------------------------------------------------
// 15. emitParticle on a hidden link must not add objects to the scene
// ---------------------------------------------------------------------------
test('emitParticle ignores links filtered out by linkVisibility', async () => {
  const { graph, scene } = await createGraph();
  const link = { source: 'a', target: 'b' };
  graph.graphData({ nodes: [{ id: 'a' }, { id: 'b' }], links: [link] });
  await nextUpdate();

  graph.linkVisibility(() => false);
  await nextUpdate();
  graph.emitParticle(link);
  await nextUpdate();
  assert.equal(objectsOfType(scene, 'singleHopPhotons').length, 0, 'no particle group for hidden link');

  // Once visible again, emission works and animates normally.
  graph.linkVisibility(true);
  await nextUpdate();
  graph.emitParticle(link);
  await nextUpdate();
  assert.equal(objectsOfType(scene, 'singleHopPhotons').length, 1);
  assert.ok(allLiveResourcesIntact(scene));
});
