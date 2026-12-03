/**
 * Component-level coverage for the Board <-> StompBox chain maintenance:
 *
 *  - A1: real Draggable dragStart/dragOver/drop events drive Board.swapGadgets
 *        + Board.rewireEffects and the audio ledger shows the new order.
 *  - A2: clicking .stomp-switch drives StompBox -> Board.toggleGadget ->
 *        block.toggleSwitch + Chain.rewireChain; bypass skips the block and
 *        re-enable restores it, with internal wiring intact.
 *  - A3: repeated clicks never grow the connection graph.
 *
 * The audio nodes are faithful connection-ledger fakes wired through the
 * REAL base.Node / BaseNode implementations, so the assertions exercise the
 * actual production topology code.
 */
const React = require('react')
const Board = require('../../src/components/board.js')
const StompBox = require('../../src/components/stomp-box.js')
const Base = require('../../src/webaudio/base-nodes.js')

/* -------------------- connection ledger fake -------------------- */

let ledgerSeq = 1
function LedgerNode(type) {
  const node = {
    _ledgerId: 'ln' + (ledgerSeq++),
    _type: type || 'AudioNode',
    _out: {},
    _in: {}
  }
  node.connect = function(dest) {
    if (dest) {
      node._out[dest._ledgerId] = dest
      if (dest._in) dest._in[node._ledgerId] = node
    }
    return dest
  }
  node.disconnect = function(dest) {
    if (dest === undefined || dest === null) {
      Object.keys(node._out).forEach(function(id) {
        const d = node._out[id]
        if (d && d._in) delete d._in[node._ledgerId]
      })
      node._out = {}
    } else {
      delete node._out[dest._ledgerId]
      if (dest._in) delete dest._in[node._ledgerId]
    }
    return node
  }
  return node
}

function ledgerCtx() {
  const ctx = { _nodes: [] }
  const track = function(n) { ctx._nodes.push(n); return n }
  ctx.destination = track(LedgerNode('Destination'))
  ctx.createGain = function() {
    const n = LedgerNode('Gain')
    n.gain = { value: 0 }
    return track(n)
  }
  ctx.createBiquadFilter = function() {
    const n = LedgerNode('BiquadFilter')
    n.frequency = { value: 0 }
    n.gain = { value: 0 }
    return track(n)
  }
  ctx.createWaveShaper = function() {
    const n = LedgerNode('WaveShaper')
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
    return track(n)
  }
  ctx.createOscillator = function() {
    const n = LedgerNode('Oscillator')
    n.frequency = { value: 0 }
    n.start = sinon.spy()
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

function makeBlock(ctx, id, internalCount, on) {
  const effects = []
  for (let i = 0; i < internalCount; i++) effects.push(ctx.createGain())
  const block = new Base.Node(ctx, effects, on)
  block.id = id
  block.name = id + ' block'
  block.knobs = []
  block.initialValues = { on: on }
  return block
}

function graphEdgeCount(ctx) {
  return ctx._nodes.reduce(function(sum, n) {
    return sum + Object.keys(n._out).length
  }, 0)
}

function dragEvent(draggedId) {
  const types = []
  return {
    dataTransfer: {
      types: types,
      setData: function(key) { types.push(key) },
      getData: function() { return draggedId }
    },
    preventDefault: sinon.spy(),
    stopPropagation: sinon.spy()
  }
}

/* ---------------------------- tests ---------------------------- */

describe('Board <-> StompBox chain maintenance', function() {
  let ctx
  let input
  let output
  let blockA
  let blockB
  let board

  beforeEach(function() {
    ledgerSeq = 1
    ctx = ledgerCtx()
    input = new Base.Input(ctx, 'stream')
    output = new Base.Output(ctx)
    blockA = makeBlock(ctx, 'A', 2, true)
    blockB = makeBlock(ctx, 'B', 2, true)

    board = shallow(React.createElement(Board, {
      gadgets: [blockA, blockB],
      input: input,
      output: output,
      repo: { store: sinon.spy(), load: sinon.spy() }
    }))
  })

  it('passes the unified toggle callback to every StompBox', function() {
    const boxes = board.find('StompBox')
    expect(boxes).to.have.length(2)
    boxes.forEach(function(box) {
      expect(box.prop('onToggle')).to.eq(board.instance().toggleGadget)
      expect(box.prop('rewireEffects')).to.eq(board.instance().rewireEffects)
    })
  })

  describe('A1 drag swap through the real Draggable handlers', function() {
    it('dragging A over B reorders state and rewires the audio chain to B -> A', function() {
      const instance = board.instance()
      // createReactClass auto-binds these methods to the Board instance, so
      // the references can be passed straight to the StompBox props (exactly
      // as Board's own render does).
      const swapGadgets = instance.swapGadgets
      const rewireEffects = instance.rewireEffects
      const onToggle = instance.toggleGadget

      const boxA = shallow(React.createElement(StompBox, {
        effect: blockA, id: 'A', initialValues: { on: true },
        swapGadgets: swapGadgets,
        rewireEffects: rewireEffects,
        onToggle: onToggle
      }))
      const boxB = shallow(React.createElement(StompBox, {
        effect: blockB, id: 'B', initialValues: { on: true },
        swapGadgets: swapGadgets,
        rewireEffects: rewireEffects,
        onToggle: onToggle
      }))

      const event = dragEvent('A')
      boxA.simulate('dragStart', event)
      // dragOver on B performs the live move: swapGadgets('B', 'A').
      boxB.simulate('dragOver', event)
      expect(board.state().gadgets.map(g => g.id)).to.eql(['B', 'A'])
      // drop triggers the Board rewire with the new order.
      boxB.simulate('drop', event)

      // Audio path now: source -> B.input -> ... -> B.output -> A.input ->
      // ... -> A.output -> destination.
      expect(input.output._out[blockB.input._ledgerId]).to.eq(blockB.input)
      expect(input.output._out[blockA.input._ledgerId]).to.eq(undefined)
      expect(blockB.output._out[blockA.input._ledgerId]).to.eq(blockA.input)
      expect(blockA.output._out[ctx.destination._ledgerId]).to.eq(ctx.destination)
      expect(blockB.output._out[ctx.destination._ledgerId]).to.eq(undefined)

      // Each block's internal route is the active one.
      expect(blockB.input._out[blockB.effects[0]._ledgerId]).to.eq(blockB.effects[0])
      expect(blockA.input._out[blockA.effects[0]._ledgerId]).to.eq(blockA.effects[0])

      // The source also receives dragEnd after a successful drop; the extra
      // reconciliation is idempotent and keeps the same unique chain.
      const edgesAfterDrop = graphEdgeCount(ctx)
      boxA.simulate('dragEnd', event)
      expect(graphEdgeCount(ctx)).to.eq(edgesAfterDrop)
      expect(blockB.output._out[blockA.input._ledgerId]).to.eq(blockA.input)
      expect(blockA.output._out[ctx.destination._ledgerId]).to.eq(ctx.destination)
    })

    it('dragEnd reconciles the chain when the drag ends outside any drop target', function() {
      const instance = board.instance()
      const swapGadgets = instance.swapGadgets
      const rewireEffects = instance.rewireEffects
      const boxA = shallow(React.createElement(StompBox, {
        effect: blockA, id: 'A', initialValues: { on: true },
        swapGadgets: swapGadgets,
        rewireEffects: rewireEffects
      }))
      const boxB = shallow(React.createElement(StompBox, {
        effect: blockB, id: 'B', initialValues: { on: true },
        swapGadgets: swapGadgets,
        rewireEffects: rewireEffects
      }))

      // Start from the canonical [A, B] chain.
      rewireEffects()
      expect(input.output._out[blockA.input._ledgerId]).to.eq(blockA.input)

      const event = dragEvent('A')
      boxA.simulate('dragStart', event)
      // Live reorder happened while hovering B, but the pointer is released
      // outside any drop target so no `drop` event is dispatched.
      boxB.simulate('dragOver', event)
      expect(board.state().gadgets.map(g => g.id)).to.eql(['B', 'A'])
      // Audio still reflects the old order until dragEnd reconciles.
      expect(input.output._out[blockA.input._ledgerId]).to.eq(blockA.input)

      boxA.simulate('dragEnd', event)
      expect(input.output._out[blockB.input._ledgerId]).to.eq(blockB.input)
      expect(input.output._out[blockA.input._ledgerId]).to.eq(undefined)
      expect(blockB.output._out[blockA.input._ledgerId]).to.eq(blockA.input)
      expect(blockA.output._out[ctx.destination._ledgerId]).to.eq(ctx.destination)
      expect(Object.keys(input.output._out)).to.have.length(1)
      expect(Object.keys(blockA.output._out)).to.have.length(1)
      expect(Object.keys(blockB.output._out)).to.have.length(1)
    })

    it('many consecutive drag swaps keep one chain and never grow edges', function() {
      const instance = board.instance()
      const swapGadgets = instance.swapGadgets
      const rewireEffects = instance.rewireEffects
      const boxA = shallow(React.createElement(StompBox, {
        effect: blockA, id: 'A', initialValues: { on: true },
        swapGadgets: swapGadgets,
        rewireEffects: rewireEffects
      }))
      const boxB = shallow(React.createElement(StompBox, {
        effect: blockB, id: 'B', initialValues: { on: true },
        swapGadgets: swapGadgets,
        rewireEffects: rewireEffects
      }))

      rewireEffects()
      const baselineEdges = graphEdgeCount(ctx)

      // Alternate dragging each box over the other several times.
      for (let i = 0; i < 5; i++) {
        const dragFrom = i % 2 === 0 ? boxA : boxB
        const dragOver = i % 2 === 0 ? boxB : boxA
        const draggedId = i % 2 === 0 ? 'A' : 'B'
        const event = dragEvent(draggedId)
        dragFrom.simulate('dragStart', event)
        dragOver.simulate('dragOver', event)
        dragOver.simulate('drop', event)
        expect(dragOver.find('.stomp-switch')).to.have.length(1)
        // Exactly one outgoing spine edge from every hub.
        expect(Object.keys(input.output._out)).to.have.length(1)
        expect(Object.keys(blockA.output._out)).to.have.length(1)
        expect(Object.keys(blockB.output._out)).to.have.length(1)
        expect(graphEdgeCount(ctx)).to.eq(baselineEdges)
        // The audio order always matches the UI state order.
        const order = board.state().gadgets
        expect(input.output._out[order[0].input._ledgerId]).to.eq(order[0].input)
        for (let j = 0; j < order.length - 1; j++) {
          expect(order[j].output._out[order[j + 1].input._ledgerId])
            .to.eq(order[j + 1].input)
        }
        expect(order[order.length - 1].output._out[ctx.destination._ledgerId])
          .to.eq(ctx.destination)
      }
    })
  })

  describe('A2/A3 stomp switch through the StompBox component', function() {
    it('clicking the switch bypasses the block, clicking again restores it', function() {
      const instance = board.instance()
      const box = shallow(React.createElement(StompBox, {
        effect: blockA,
        id: 'A',
        initialValues: { on: true },
        onToggle: instance.toggleGadget,
        rewireEffects: instance.rewireEffects
      }))

      // Initial render reflects the active state.
      expect(box.hasClass('on')).to.be.true
      instance.rewireEffects()
      expect(blockA.input._out[blockA.effects[0]._ledgerId]).to.eq(blockA.effects[0])

      // First click -> OFF: StompBox state flips and Board reconciles.
      box.find('.stomp-switch').simulate('click')
      expect(box.hasClass('off')).to.be.true
      expect(blockA.on).to.eq(false)
      expect(blockA.input._out[blockA.output._ledgerId]).to.eq(blockA.output)
      expect(blockA.input._out[blockA.effects[0]._ledgerId]).to.eq(undefined)
      // The block is skipped at its input hub, but the spine still flows
      // through its output hub to block B and the destination.
      expect(blockA.output._out[blockB.input._ledgerId]).to.eq(blockB.input)
      expect(blockB.output._out[ctx.destination._ledgerId]).to.eq(ctx.destination)
      // Internal fixed chain is still wired (not destroyed by bypass).
      expect(blockA.effects[0]._out[blockA.effects[1]._ledgerId])
        .to.eq(blockA.effects[1])
      expect(blockA.effects[1]._out[blockA.output._ledgerId]).to.eq(blockA.output)

      // Second click -> ON: the block rejoins the signal path.
      box.find('.stomp-switch').simulate('click')
      expect(box.hasClass('on')).to.be.true
      expect(blockA.on).to.eq(true)
      expect(blockA.input._out[blockA.effects[0]._ledgerId]).to.eq(blockA.effects[0])
      expect(blockA.input._out[blockA.output._ledgerId]).to.eq(undefined)
      expect(blockA.output._out[blockB.input._ledgerId]).to.eq(blockB.input)
    })

    it('toggling the same switch many times keeps a single connection set', function() {
      const instance = board.instance()
      const box = shallow(React.createElement(StompBox, {
        effect: blockB,
        id: 'B',
        initialValues: { on: true },
        onToggle: instance.toggleGadget
      }))
      instance.rewireEffects()
      const baseline = graphEdgeCount(ctx)

      for (let i = 0; i < 8; i++) {
        box.find('.stomp-switch').simulate('click')
        // Exactly one route out of the block input hub and one spine edge
        // out of its output hub after every click.
        expect(Object.keys(blockB.input._out)).to.have.length(1)
        expect(Object.keys(blockB.output._out)).to.have.length(1)
        expect(graphEdgeCount(ctx)).to.eq(baseline)
      }

      // 8 clicks from ON -> final state ON (even number).
      expect(box.hasClass('on')).to.be.true
      expect(blockB.on).to.eq(true)
      expect(blockB.input._out[blockB.effects[0]._ledgerId]).to.eq(blockB.effects[0])
      // Final topology is the canonical chain with no duplicate edges.
      expect(input.output._out[blockA.input._ledgerId]).to.eq(blockA.input)
      expect(blockA.output._out[blockB.input._ledgerId]).to.eq(blockB.input)
      expect(blockB.output._out[ctx.destination._ledgerId]).to.eq(ctx.destination)
    })

    it('falls back to effect.toggleSwitch + rewireEffects when no onToggle prop is given', function() {
      const toggleSpy = sinon.spy(function(on) { blockA.on = on })
      const rewireSpy = sinon.spy()
      const effect = {
        name: 'Mock Box', type: 'Test', knobs: [],
        toggleSwitch: toggleSpy
      }
      const box = shallow(React.createElement(StompBox, {
        effect: effect, initialValues: { on: false },
        rewireEffects: rewireSpy, id: 'x'
      }))

      box.find('.stomp-switch').simulate('click')
      expect(toggleSpy).to.have.been.calledWith(true)
      expect(rewireSpy).to.have.been.calledOnce

      box.find('.stomp-switch').simulate('click')
      expect(toggleSpy).to.have.been.calledWith(false)
      expect(rewireSpy).to.have.been.calledTwice
    })
  })
})
