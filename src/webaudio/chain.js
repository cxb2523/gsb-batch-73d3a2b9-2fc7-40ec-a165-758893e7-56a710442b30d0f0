/**
 * Chain reconciliation for the GuitarStack pedal board.
 *
 * The board is a linear sequence of gadgets between an Input node and an
 * Output node:
 *
 *   input -> gadget[0] -> gadget[1] -> ... -> gadget[n-1] -> output
 *
 * Every gadget is a `base.Node` (see ../webaudio/base-nodes.js) and exposes
 * the minimal topology contract used here:
 *
 *   - input:  AudioNode hub at which the spine arrives
 *   - output: AudioNode hub from which the spine leaves
 *   - on:     boolean telling whether the effect is active
 *   - toggleSwitch(on): rewires the gadget's *input hub* between its fixed
 *             internal graph (distortion, filters, convolver, delay
 *             feedback, ...) and a direct input->output bypass wire
 *
 * The internal links of a gadget are fixed structure and are never touched
 * by this module: reconciliation only (re)builds the spine between block
 * hubs and makes each block's entry route match its enabled state.
 *
 * The reconciler is disconnect-first and fully idempotent: running it after
 * a reorder, a toggle or any number of repeated toggles yields exactly one
 * valid path and never accumulates connections.
 */

function isFunction(value) {
  return typeof value === 'function'
}

/**
 * Make one gadget's internal entry route match its current `on` flag.
 *
 * `Node#toggleSwitch` disconnects every outgoing edge of the block input
 * hub before creating the single canonical route, so applying the same
 * state repeatedly cannot stack connections.
 */
function syncGadget(gadget) {
  if (gadget && isFunction(gadget.toggleSwitch)) {
    gadget.toggleSwitch(gadget.on !== false)
  }
  return gadget
}

/**
 * Remove every outgoing spine edge of `node`'s output hub.
 *
 * Both the Board-level BaseNode wrappers and raw AudioNode-like fakes are
 * supported. Disconnecting the whole output hub (no destination argument)
 * clears stale edges left by a previous order / previous neighbour.
 */
function disconnectSpineEdge(node) {
  if (!node) {
    return
  }
  if (isFunction(node.disconnect)) {
    node.disconnect()
  } else if (node.output && isFunction(node.output.disconnect)) {
    node.output.disconnect()
  }
}

/**
 * Create the spine edge `from.output -> to.input` and return `to`, matching
 * the BaseNode#connect convention used by the Board reduce.
 */
function connectSpineEdge(from, to) {
  if (from && isFunction(from.connect)) {
    return from.connect(to)
  }
  from.output.connect(to.input)
  return to
}

/**
 * Reconcile the single authoritative audio chain.
 *
 * @param {Object} spec
 * @param {Object} spec.input    Board Input wrapper (`.output` = source)
 * @param {Object} spec.output   Board Output wrapper (`.input` = destination)
 * @param {Array}  spec.gadgets  Gadgets in the CURRENT display/play order
 * @returns {Object} a description of the reconciled chain (useful for tests)
 */
function rewireChain(spec) {
  spec = spec || {}
  const input = spec.input
  const output = spec.output
  const gadgets = Array.isArray(spec.gadgets) ? spec.gadgets : []

  // 1. Each block's internal route must reflect its on/off state. This is
  //    what makes a Board rewire also repair any block whose switch state
  //    drifted, and what keeps bypassed blocks out of the signal path.
  gadgets.forEach(syncGadget)

  // 2. Rebuild the spine in the current order. Walking the spine with a
  //    disconnect-before-connect step guarantees that old topology edges
  //    (from a previous drag order or an earlier toggle) are removed before
  //    the new unique edge is created.
  const spine = [input].concat(gadgets, [output])
  for (let i = 0; i < spine.length - 1; i++) {
    disconnectSpineEdge(spine[i])
    connectSpineEdge(spine[i], spine[i + 1])
  }

  return {
    order: gadgets.map(function(gadget) { return gadget.id }),
    active: gadgets.map(function(gadget) { return gadget.on !== false }),
    spine: spine
  }
}

module.exports = {
  rewireChain: rewireChain,
  reconcileChain: rewireChain,
  syncGadget: syncGadget,
  disconnectSpineEdge: disconnectSpineEdge,
  connectSpineEdge: connectSpineEdge
}
