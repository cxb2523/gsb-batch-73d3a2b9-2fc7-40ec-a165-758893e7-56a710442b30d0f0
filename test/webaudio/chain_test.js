/**
 * Tests for the authoritative audio-chain reconciliation
 * (src/webaudio/chain.js) together with the real base Node / Convolver
 * building blocks.
 *
 * A small connection-ledger fake AudioNode is used instead of sinon spies
 * only: it models the observable Web Audio graph (outgoing edge sets and
 * disconnect semantics), so the tests can assert the exact unique path and
 * prove that repeated toggles / reconciliations never add edges.
 */
const Base = require('../../src/webaudio/base-nodes.js')
const Chain = require('../../src/webaudio/chain.js')
const BouncingBoulder = require('../../src/webaudio/bouncing-boulder.js')
const LittleScreamer = require('../../src/webaudio/little-screamer.js')

const { BaseNode, Node, Input, Output, Convolver, Distortion } = Base

/* ------------------------------------------------------------------ */
/* Faithful in-memory Web Audio graph                                  */
/* ------------------------------------------------------------------ */

function LedgerNode(type) {
  const node = {
    _type: type || 'AudioNode',
    _out: Object.create(null), // destination id -> destination node
    _in: Object.create(null),
    connectCalls: 0,
    disconnectCalls: 0
  }

  node.connect = function(dest) {
    node.connectCalls++
    if (dest) {
      node._out[dest._ledgerId] = dest
      if (dest._in) {
        dest._in[node._ledgerId] = node
      }
    }
    return dest
  }

  node.disconnect = function(dest) {
    node.disconnectCalls++
    if (dest === undefined || dest === null) {
      Object.keys(node._out).forEach(function(id) {
        const d = node._out[id]
        if (d && d._in) {
          delete d._in[node._ledgerId]
        }
      })
      node._out = Object.create(null)
    } else {
      delete node._out[dest._ledgerId]
      if (dest._in) {
        delete dest._in[node._ledgerId]
      }
    }
    return node
  }

  node._ledgerId = 'n' + (LedgerNode._seq++)
  return node
}
LedgerNode._seq = 1

function ledgerCtx() {
  const ctx = {
    _nodes: [],
    destination: null
  }
  const track = function(node) {
    ctx._nodes.push(node)
    return node
  }
  ctx.destination = track(LedgerNode('Destination'))
  ctx.createGain = function() {
    const n = LedgerNode('Gain')
    n.gain = { value: 0 }
    return track(n)
  }
  ctx.createBiquadFilter = function() {
    const n = LedgerNode('BiquadFilter')
    n.type = ''
    n.frequency = { value: 0 }
    n.gain = { value: 0 }
    return track(n)
  }
  ctx.createWaveShaper = function() {
    const n = LedgerNode('WaveShaper')
    n.oversample = ''
    n.curve = null
    return track(n)
  }
  ctx.createDelay = function() {
    const n = LedgerNode('Delay')
    n.delayTime = { value: 0 }
    return track(n)
  }
  ctx.createDynamicsCompressor = function() {
    const n = LedgerNode('DynamicsCompressor')
    n.threshold = { value: 0 }
    n.knee = { value: 0 }
    n.ratio = { value: 0 }
    n.attack = { value: 0 }
    n.release = { value: 0 }
    return track(n)
  }
  ctx.createOscillator = function() {
    const n = LedgerNode('Oscillator')
    n.frequency = { value: 0 }
    n.start = sinon.spy()
    n.stop = sinon.spy()
    return track(n)
  }
  ctx.createConvolver = function() {
    const n = LedgerNode('Convolver')
    n.buffer = null
    return track(n)
  }
  ctx.createMediaStreamSource = function(stream) {
    const n = LedgerNode('MediaStreamSource')
    n.stream = stream
    return track(n)
  }
  ctx.decodeAudioData = sinon.stub()
  return ctx
}

function makeBoardEndpoints(ctx) {
  const input = new Input(ctx, 'fake-media-stream')
  const output = new Output(ctx)
  return { input: input, output: output, destination: ctx.destination }
}

/** Build a real base.Node gadget with `internal` raw ledger nodes. */
function makeGadget(id, ctx, internalCount, on) {
  const effects = []
  for (let i = 0; i < internalCount; i++) {
    effects.push(ctx.createGain())
  }
  const gadget = new Node(ctx, effects, on)
  gadget.id = id
  return gadget
}

/** Ordered list of block ids along the reconciled spine (hub level). */
function spineOrder(spec) {
  const edges = []
  const spine = [spec.input].concat(spec.gadgets, [spec.output])
  for (let i = 0; i < spine.length - 1; i++) {
    const from = spine[i]
    const to = spine[i + 1]
    const fromHub = from.output
    const toHub = to.input
    const linked = Object.keys(fromHub._out).some(function(id) {
      return fromHub._out[id] === toHub
    })
    edges.push({ from: from, to: to, linked: linked })
  }
  return edges
}

function edgeCount(node) {
  return Object.keys(node._out).length
}

/** Count every distinct outgoing edge across all nodes of a context. */
function totalGraphEdges(ctx) {
  return ctx._nodes.reduce(function(sum, node) {
    return sum + Object.keys(node._out).length
  }, 0)
}

/* ------------------------------------------------------------------ */

describe('Chain reconciliation (src/webaudio/chain.js)', function() {
  let ctx
  let endpoints

  beforeEach(function() {
    LedgerNode._seq = 1
    ctx = ledgerCtx()
    endpoints = makeBoardEndpoints(ctx)
  })

  describe('initial chain', function() {
    it('connects input -> gadgets in order -> output with exactly one spine edge per hop', function() {
      const g1 = makeGadget('a', ctx, 2, true)
      const g2 = makeGadget('b', ctx, 2, true)
      const spec = { input: endpoints.input, output: endpoints.output, gadgets: [g1, g2] }

      Chain.rewireChain(spec)

      const edges = spineOrder(spec)
      expect(edges.map(e => e.linked)).to.eql([true, true, true])

      // Source -> g1.input
      expect(endpoints.input.output._out[g1.input._ledgerId]).to.eq(g1.input)
      // g1.output -> g2.input
      expect(g1.output._out[g2.input._ledgerId]).to.eq(g2.input)
      // g2.output -> destination (Output.input === ctx.destination)
      expect(g2.output._out[endpoints.destination._ledgerId]).to.eq(endpoints.destination)
    })

    it('routes an active block through its internal chain head', function() {
      const head = ctx.createGain()
      const tail = ctx.createGain()
      const gadget = new Node(ctx, [head, tail], true)

      Chain.rewireChain({
        input: endpoints.input, output: endpoints.output, gadgets: [gadget]
      })

      // Block input hub has exactly one outgoing route: the internal head.
      expect(edgeCount(gadget.input)).to.eq(1)
      expect(gadget.input._out[head._ledgerId]).to.eq(head)
      // Fixed internal structure is intact.
      expect(head._out[tail._ledgerId]).to.eq(tail)
      expect(tail._out[gadget.output._ledgerId]).to.eq(gadget.output)
    })

    it('routes a bypassed block input straight to its output hub and skips the internal head', function() {
      const head = ctx.createGain()
      const tail = ctx.createGain()
      const gadget = new Node(ctx, [head, tail], false)

      Chain.rewireChain({
        input: endpoints.input, output: endpoints.output, gadgets: [gadget]
      })

      expect(edgeCount(gadget.input)).to.eq(1)
      expect(gadget.input._out[gadget.output._ledgerId]).to.eq(gadget.output)
      expect(gadget.input._out[head._ledgerId]).to.eq(undefined)
      // Internal fixed wiring still exists (it is simply not fed).
      expect(head._out[tail._ledgerId]).to.eq(tail)
      expect(tail._out[gadget.output._ledgerId]).to.eq(gadget.output)
    })
  })

  describe('A1: reorder (drag swap) rebuilds the chain in the new order', function() {
    it('after swapping two blocks the signal traverses them in the new order', function() {
      const first = makeGadget('first', ctx, 2, true)
      const second = makeGadget('second', ctx, 2, true)
      const spec = {
        input: endpoints.input, output: endpoints.output,
        gadgets: [first, second]
      }

      Chain.rewireChain(spec)
      // Simulate the Board swap: drag 'first' onto 'second' yields [second, first].
      spec.gadgets = [second, first]
      Chain.rewireChain(spec)

      const edges = spineOrder(spec)
      expect(edges.map(e => e.linked)).to.eql([true, true, true])

      // Input now feeds the NEW first block (second).
      expect(endpoints.input.output._out[second.input._ledgerId]).to.eq(second.input)
      expect(endpoints.input.output._out[first.input._ledgerId]).to.eq(undefined)
      // New middle hop: second.output -> first.input.
      expect(second.output._out[first.input._ledgerId]).to.eq(first.input)
      // Old middle edge first.output -> second.input is gone.
      expect(first.output._out[second.input._ledgerId]).to.eq(undefined)
      // Last hop reaches the output destination through the new last block.
      expect(first.output._out[endpoints.destination._ledgerId]).to.eq(endpoints.destination)
      expect(second.output._out[endpoints.destination._ledgerId]).to.eq(undefined)

      // The reconciled plan reports the new order.
      const plan = Chain.rewireChain(spec)
      expect(plan.order).to.eql(['second', 'first'])
    })

    it('survives many consecutive reorderings without stale or duplicated spine edges', function() {
      const gs = ['a', 'b', 'c', 'd'].map(id => makeGadget(id, ctx, 1, true))
      const spec = { input: endpoints.input, output: endpoints.output, gadgets: gs }
      const hubEdges = () => [
        edgeCount(endpoints.input.output),
        ...gs.map(g => edgeCount(g.output))
      ]
      const countsAfterFirst = (Chain.rewireChain(spec), hubEdges())

      // A sequence of drag-induced permutations.
      const permutations = [
        [gs[1], gs[0], gs[2], gs[3]],
        [gs[3], gs[2], gs[1], gs[0]],
        [gs[0], gs[2], gs[1], gs[3]],
        [gs[2], gs[0], gs[3], gs[1]],
        gs.slice()
      ]
      permutations.forEach(function(order) {
        spec.gadgets = order
        Chain.rewireChain(spec)
        // Every spine origin hub has exactly one outgoing edge.
        expect(hubEdges()).to.eql(countsAfterFirst)
        // And the edges match the current order exactly.
        expect(endpoints.input.output._out[order[0].input._ledgerId]).to.eq(order[0].input)
        for (let i = 0; i < order.length - 1; i++) {
          expect(order[i].output._out[order[i + 1].input._ledgerId])
            .to.eq(order[i + 1].input)
        }
        expect(order[order.length - 1].output._out[endpoints.destination._ledgerId])
          .to.eq(endpoints.destination)
      })
    })
  })

  describe('A2/A3: bypass toggle and repeated switching', function() {
    it('disables a block (skipped) and restores it (through the block) on re-enable', function() {
      const target = makeGadget('target', ctx, 3, true)
      const neighbour = makeGadget('neighbour', ctx, 1, true)
      const spec = {
        input: endpoints.input, output: endpoints.output,
        gadgets: [target, neighbour]
      }
      Chain.rewireChain(spec)

      // Turn the target OFF through its real switch and reconcile.
      target.toggleSwitch(false)
      Chain.rewireChain(spec)

      expect(target.on).to.eq(false)
      // Target input hub now bypasses straight to its output hub.
      expect(edgeCount(target.input)).to.eq(1)
      expect(target.input._out[target.output._ledgerId]).to.eq(target.output)
      // Spine is unchanged at hub level: target.output still feeds neighbour.
      expect(target.output._out[neighbour.input._ledgerId]).to.eq(neighbour.input)
      expect(neighbour.output._out[endpoints.destination._ledgerId]).to.eq(endpoints.destination)

      // Turn it back ON.
      target.toggleSwitch(true)
      Chain.rewireChain(spec)

      expect(target.on).to.eq(true)
      expect(edgeCount(target.input)).to.eq(1)
      expect(target.input._out[target.effects[0]._ledgerId]).to.eq(target.effects[0])
      expect(target.input._out[target.output._ledgerId]).to.eq(undefined)
      // Internal chain still fully connected.
      for (let i = 0; i < target.effects.length - 1; i++) {
        expect(target.effects[i]._out[target.effects[i + 1]._ledgerId])
          .to.eq(target.effects[i + 1])
      }
      expect(target.effects[target.effects.length - 1]._out[target.output._ledgerId])
        .to.eq(target.output)
    })

    it('repeatedly toggling the same block never grows the connection count', function() {
      const target = makeGadget('target', ctx, 3, true)
      const spec = { input: endpoints.input, output: endpoints.output, gadgets: [target] }
      Chain.rewireChain(spec)

      const snapshot = function() {
        return {
          inputRoute: Object.keys(target.input._out).sort().join(','),
          outputSpine: Object.keys(target.output._out).sort().join(','),
          total: totalGraphEdges(ctx)
        }
      }

      const onSnapshot = snapshot()
      for (let i = 0; i < 6; i++) {
        target.toggleSwitch(i % 2 === 0 ? false : true)
        Chain.rewireChain(spec)
        const s = snapshot()
        // Every reconciliation leaves the graph with the same edge count as
        // the canonical single-path graph.
        expect(s.total).to.eq(onSnapshot.total)
        expect(edgeCount(target.input)).to.eq(1)
        expect(edgeCount(target.output)).to.eq(1)
      }

      // End on ON: the canonical active route is restored with no duplicates.
      target.toggleSwitch(true)
      Chain.rewireChain(spec)
      expect(snapshot().inputRoute)
        .to.eq(target.effects[0]._ledgerId)
      expect(snapshot().outputSpine).to.eq(endpoints.destination._ledgerId)
      expect(snapshot().total).to.eq(onSnapshot.total)

      // The raw hubs recorded disconnect/connect calls per switch but the
      // ledger (actual graph) contains exactly the canonical edges.
      expect(target.input.connectCalls).to.be.greaterThan(0)
    })

    it('repeated full reconciliations without state changes are idempotent', function() {
      const gs = [makeGadget('a', ctx, 2, true), makeGadget('b', ctx, 2, false)]
      const spec = { input: endpoints.input, output: endpoints.output, gadgets: gs }
      Chain.rewireChain(spec)
      const before = totalGraphEdges(ctx)

      for (let i = 0; i < 10; i++) {
        Chain.rewireChain(spec)
      }
      const after = totalGraphEdges(ctx)
      expect(after).to.eq(before)
      // Every spine hub still has exactly one outgoing edge.
      expect(edgeCount(endpoints.input.output)).to.eq(1)
      gs.forEach(function(g) {
        expect(edgeCount(g.output)).to.eq(1)
        expect(edgeCount(g.input)).to.eq(1)
      })
    })
  })

  describe('fixed internal structures are preserved by rewiring', function() {
    it('keeps the distortion wave-shaper chain intact across reorders and toggles', function() {
      const curveFn = (x) => x * 2
      const dist = Distortion(ctx, { drive: 5, tone: 5, level: 5, on: true }, curveFn)
      dist.id = 'dist'
      const other = makeGadget('other', ctx, 1, true)
      const spec = {
        input: endpoints.input, output: endpoints.output,
        gadgets: [dist, other]
      }
      Chain.rewireChain(spec)

      const highPass = dist.effects[0]
      const shaper = dist.effects[1]
      const lowPass = dist.effects[2]
      const level = dist.effects[3]
      expect(shaper._type).to.eq('WaveShaper')

      // Drag swap -> [other, dist], toggle dist off/on, rewire again.
      spec.gadgets = [other, dist]
      Chain.rewireChain(spec)
      dist.toggleSwitch(false)
      Chain.rewireChain(spec)
      dist.toggleSwitch(true)
      Chain.rewireChain(spec)

      // Fixed distortion internals still connected in their original order.
      expect(highPass._out[shaper._ledgerId]).to.eq(shaper)
      expect(shaper._out[lowPass._ledgerId]).to.eq(lowPass)
      expect(lowPass._out[level._ledgerId]).to.eq(level)
      expect(level._out[dist.output._ledgerId]).to.eq(dist.output)
      // The block is at its new spine position (second).
      expect(other.output._out[dist.input._ledgerId]).to.eq(dist.input)
      expect(dist.output._out[endpoints.destination._ledgerId]).to.eq(endpoints.destination)
    })

    it('keeps the delay feedback loop and dry path intact for Bouncing Boulder', function() {
      const delay = BouncingBoulder(ctx, {
        time: 2, feedback: 3, level: 5, on: true
      })
      delay.id = 'delay'

      Chain.rewireChain({
        input: endpoints.input, output: endpoints.output, gadgets: [delay]
      })

      const level = delay.effects[0]
      const delayNode = delay.effects[1]
      const feedback = delay.effects[2]

      // Constructor chain: level -> delay -> feedback -> node.output
      expect(level._out[delayNode._ledgerId]).to.eq(delayNode)
      expect(delayNode._out[feedback._ledgerId]).to.eq(feedback)
      expect(feedback._out[delay.output._ledgerId]).to.eq(delay.output)
      // Fixed extras built by the effect: dry level -> output and the
      // feedback loop feedback -> delay.
      expect(level._out[delay.output._ledgerId]).to.eq(delay.output)
      expect(feedback._out[delayNode._ledgerId]).to.eq(delayNode)

      // Repeated rewire + bypass cycles must not remove these.
      for (let i = 0; i < 4; i++) {
        delay.toggleSwitch(i % 2 === 0)
        Chain.rewireChain({
          input: endpoints.input, output: endpoints.output, gadgets: [delay]
        })
      }
      delay.toggleSwitch(true)
      Chain.rewireChain({
        input: endpoints.input, output: endpoints.output, gadgets: [delay]
      })

      expect(feedback._out[delayNode._ledgerId]).to.eq(delayNode)
      expect(level._out[delay.output._ledgerId]).to.eq(delay.output)
      expect(feedback._out[delay.output._ledgerId]).to.eq(delay.output)
    })
  })

  describe('A4: async impulse-response loading race', function() {
    it('keeps the reordered convolver block in place before and after decode completes', function() {
      let loadIR
      const conv = Convolver(ctx, 'impulses/reverb.ogg', {
        loader: function(url, handlers) {
          expect(url).to.eq('impulses/reverb.ogg')
          loadIR = handlers
        }
      })
      const convTail = ctx.createGain()
      const reverbBlock = new Node(ctx, [conv, convTail], true)
      reverbBlock.id = 'reverb'

      const delayBlock = makeGadget('delay', ctx, 1, true)

      // Initial order: reverb first, delay second. IR has NOT decoded yet.
      const spec = {
        input: endpoints.input, output: endpoints.output,
        gadgets: [reverbBlock, delayBlock]
      }
      Chain.rewireChain(spec)
      expect(conv.buffer).to.eq(null)
      expect(ctx.decodeAudioData).not.to.have.been.called

      // Drag swap while the impulse response is still pending: new order
      // [delay, reverb], then reconcile.
      spec.gadgets = [delayBlock, reverbBlock]
      Chain.rewireChain(spec)

      const edgesBeforeLoad = spineOrder(spec).map(e => e.linked)
      expect(edgesBeforeLoad).to.eql([true, true, true])
      expect(endpoints.input.output._out[delayBlock.input._ledgerId]).to.eq(delayBlock.input)
      expect(delayBlock.output._out[reverbBlock.input._ledgerId]).to.eq(reverbBlock.input)
      expect(reverbBlock.output._out[endpoints.destination._ledgerId]).to.eq(endpoints.destination)
      // The convolver is a fixed internal node on the active route.
      expect(reverbBlock.input._out[conv._ledgerId]).to.eq(conv)
      expect(conv._out[convTail._ledgerId]).to.eq(convTail)
      expect(convTail._out[reverbBlock.output._ledgerId]).to.eq(reverbBlock.output)

      const graphSnapshot = JSON.stringify(
        Object.keys(reverbBlock.input._out).concat(
          Object.keys(conv._out),
          Object.keys(convTail._out),
          Object.keys(reverbBlock.output._out)
        )
      )

      // Now the async XHR load finishes and decode starts; capture the
      // decode success callback and complete it.
      let decodeSuccess
      ctx.decodeAudioData.callsFake(function(arrayBuffer, onSuccess) {
        decodeSuccess = onSuccess
      })
      loadIR.onLoad(new ArrayBuffer(16))
      expect(ctx.decodeAudioData).to.have.been.calledOnce

      const decodedBuffer = { __decodedIR: true }
      decodeSuccess(decodedBuffer)

      // Buffer is attached; nothing in the graph moved.
      expect(conv.buffer).to.eq(decodedBuffer)
      return conv.ready.then(function(buffer) {
        expect(buffer).to.eq(decodedBuffer)
        // Decode completion did not rewire anything: same edges, same position.
        const graphAfterLoad = JSON.stringify(
          Object.keys(reverbBlock.input._out).concat(
            Object.keys(conv._out),
            Object.keys(convTail._out),
            Object.keys(reverbBlock.output._out)
          )
        )
        expect(graphAfterLoad).to.eq(graphSnapshot)

        Chain.rewireChain(spec)
        expect(delayBlock.output._out[reverbBlock.input._ledgerId])
          .to.eq(reverbBlock.input)
        expect(reverbBlock.output._out[endpoints.destination._ledgerId])
          .to.eq(endpoints.destination)
        expect(conv.buffer).to.eq(decodedBuffer)
      })
    })

    it('works through the default XHR loader and decodes the IR without touching the chain', function() {
      const xhrInstances = []
      const originalXHR = global.XMLHttpRequest
      global.XMLHttpRequest = function() {
        const xhr = {
          open: sinon.spy(),
          send: sinon.spy(),
          responseType: '',
          onload: null,
          onerror: null
        }
        xhrInstances.push(xhr)
        return xhr
      }

      try {
        let decodeSuccess
        ctx.decodeAudioData.callsFake(function(buf, ok) { decodeSuccess = ok })

        const conv = Convolver(ctx, './impulses/little_screamer.ogg')
        const block = new Node(ctx, [conv], true)
        block.id = 'screamer'

        Chain.rewireChain({
          input: endpoints.input, output: endpoints.output, gadgets: [block]
        })

        expect(xhrInstances).to.have.length(1)
        expect(xhrInstances[0].open).to.have.been.calledWith('GET', './impulses/little_screamer.ogg', true)
        expect(xhrInstances[0].send).to.have.been.calledOnce
        expect(conv.buffer).to.eq(null)

        // Reorder-ish rewire while pending (idempotent same order here).
        Chain.rewireChain({
          input: endpoints.input, output: endpoints.output, gadgets: [block]
        })

        // XHR completes -> decode callback -> buffer assigned.
        xhrInstances[0].status = 200
        xhrInstances[0].response = new ArrayBuffer(8)
        xhrInstances[0].onload()
        expect(ctx.decodeAudioData).to.have.been.calledOnce

        const ir = { ir: true }
        decodeSuccess(ir)
        expect(conv.buffer).to.eq(ir)

        // Chain still exactly the canonical path.
        expect(block.input._out[conv._ledgerId]).to.eq(conv)
        expect(conv._out[block.output._ledgerId]).to.eq(block.output)
        expect(block.output._out[endpoints.destination._ledgerId]).to.eq(endpoints.destination)
      } finally {
        global.XMLHttpRequest = originalXHR
      }
    })

    it('real Little Screamer reverb block keeps its reordered position while both IRs decode', function() {
      const xhrInstances = []
      const decodeCallbacks = []
      const originalXHR = global.XMLHttpRequest
      global.XMLHttpRequest = function() {
        const xhr = {
          open: sinon.spy(),
          send: sinon.spy(),
          responseType: '',
          status: 0,
          response: null,
          onload: null,
          onerror: null
        }
        xhrInstances.push(xhr)
        return xhr
      }
      ctx.decodeAudioData = sinon.stub().callsFake(function(buffer, onSuccess) {
        decodeCallbacks.push(onSuccess)
      })

      try {
        // The production amp builds two Convolvers (little_screamer.ogg and
        // reverb.ogg) and is constructed active (Node(... , true)).
        const screamer = LittleScreamer(ctx, {
          volume: 8, bass: 7, mid: 4, treble: 5, reverb: 8
        })
        screamer.id = 'screamer'
        const firstConv = screamer.effects[0]
        const reverbConv = screamer.effects[6]
        expect(firstConv._type).to.eq('Convolver')
        expect(reverbConv._type).to.eq('Convolver')
        expect(xhrInstances).to.have.length(2)
        expect(xhrInstances[0].open).to.have.been.calledWith(
          'GET', './impulses/little_screamer.ogg', true)
        expect(xhrInstances[1].open).to.have.been.calledWith(
          'GET', './impulses/reverb.ogg', true)
        // IRs still pending.
        expect(firstConv.buffer).to.eq(null)
        expect(reverbConv.buffer).to.eq(null)

        const other = makeGadget('other', ctx, 1, true)
        const spec = {
          input: endpoints.input, output: endpoints.output,
          gadgets: [screamer, other]
        }
        Chain.rewireChain(spec)
        // Drag swap while both impulse responses are undecoded: new order
        // [other, screamer].
        spec.gadgets = [other, screamer]
        Chain.rewireChain(spec)

        expect(endpoints.input.output._out[other.input._ledgerId]).to.eq(other.input)
        expect(other.output._out[screamer.input._ledgerId]).to.eq(screamer.input)
        expect(screamer.output._out[endpoints.destination._ledgerId])
          .to.eq(endpoints.destination)
        // The amp's fixed internal head is the first convolver and the
        // block input route reaches it (amp is active).
        expect(screamer.input._out[firstConv._ledgerId]).to.eq(firstConv)

        // Complete both XHR loads and their decode callbacks.
        xhrInstances.forEach(function(xhr, i) {
          xhr.status = 200
          xhr.response = new ArrayBuffer(16)
          xhr.onload()
          const irBuffer = { name: 'ir-' + i }
          decodeCallbacks[i](irBuffer)
        })
        expect(firstConv.buffer).to.eql({ name: 'ir-0' })
        expect(reverbConv.buffer).to.eql({ name: 'ir-1' })

        // Async load completion must not move the block or alter the chain.
        Chain.rewireChain(spec)
        expect(other.output._out[screamer.input._ledgerId]).to.eq(screamer.input)
        expect(screamer.output._out[endpoints.destination._ledgerId])
          .to.eq(endpoints.destination)
        expect(screamer.input._out[firstConv._ledgerId]).to.eq(firstConv)
        expect(firstConv.buffer).to.eql({ name: 'ir-0' })
        expect(reverbConv.buffer).to.eql({ name: 'ir-1' })

        return Promise.all([firstConv.ready, reverbConv.ready]).then(function(buffers) {
          expect(buffers[0]).to.eql({ name: 'ir-0' })
          expect(buffers[1]).to.eql({ name: 'ir-1' })
        })
      } finally {
        global.XMLHttpRequest = originalXHR
      }
    })
  })
})
