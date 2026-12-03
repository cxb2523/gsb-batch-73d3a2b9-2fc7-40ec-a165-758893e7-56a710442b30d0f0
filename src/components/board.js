const React = require('react')
const createReactClass = require('create-react-class')
const StompBox = require('./stomp-box')
const Amp = require('./amp')
const Chain = require("../webaudio/chain")

const Board = createReactClass({
  getInitialState: function() {
    return { gadgets: this.props.gadgets }
  },
  componentDidMount: function() {
    this.rewireEffects()
  },
  swapGadgets: function(idA, idB) {
    const gadgets = this.state.gadgets.slice(0)
    const idxB = gadgets.findIndex(gadget => gadget.id == idB)
    const b = gadgets.splice(idxB, 1)
    const idxA = gadgets.findIndex(gadget => gadget.id == idA)
    if (idxB <= idxA) {
      gadgets.splice(idxA + 1, 0, b[0])
    } else {
      gadgets.splice(idxA, 0, b[0])
    }
    this.setState({ gadgets: gadgets })
  },
  // Reconcile the single authoritative audio chain from the current gadget
  // order and each gadget's on/off state. Called on mount, after a drag
  // drop (reorder) and after a stomp switch toggle. The chain module is
  // disconnect-first and idempotent, so repeated drags/toggles never stack
  // connections and block-internal wiring is preserved.
  rewireEffects: function() {
    return Chain.rewireChain({
      input: this.props.input,
      output: this.props.output,
      gadgets: this.state.gadgets
    })
  },
  // StompBox switch entry point: update the block's own route and then
  // rebuild the board spine so ordering and switch state always describe
  // one unique chain.
  toggleGadget: function(gadget, active) {
    if (gadget && typeof gadget.toggleSwitch === 'function') {
      gadget.toggleSwitch(active)
    }
    return this.rewireEffects()
  },
  serialize: function() {
    return this.state.gadgets.map(gadget => {
      return {
        id: gadget.id,
        name: gadget.name,
        settings: gadget.knobs.reduce(function(s, knob) {
          s[knob.label] = knob.value
          return s
        }, { on: gadget.on })
      }
    })
  },
  save: function() {
    this.props.repo.store("preset-0:bank-0", this.serialize(), x => {
      console.log("saved", JSON.stringify(x))
    })
  },
  render: function() {
    return (
      <div className="board">
        <header className="header">
          <h1>Guitar<b>Stack</b></h1>
          <div className="controls">
            <button className="save" onClick={ this.save }>Save</button>
          </div>
        </header>
        {
          this.state.gadgets.map(function(gadget) {
            if (gadget.type == 'Amp') {
              return (
                <Amp
                  model={ gadget }
                  key={ gadget.id }
                  id={ gadget.id }
                  initialValues={ gadget.initialValues }
                  swapGadgets={ this.swapGadgets }
                  rewireEffects={ this.rewireEffects } />
              )
            } else {
              return (
                <StompBox
                  effect={ gadget }
                  key={ gadget.id }
                  id={ gadget.id }
                  initialValues={ gadget.initialValues }
                  swapGadgets={ this.swapGadgets }
                  rewireEffects={ this.rewireEffects }
                  onToggle={ this.toggleGadget } />
              )
            }
          }.bind(this))
        }
      </div>
    )
  }
})

module.exports = Board
