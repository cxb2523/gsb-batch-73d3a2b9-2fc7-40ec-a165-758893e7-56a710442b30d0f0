const React = require("react")
const createReactClass = require('create-react-class')
const Draggable = require("./draggable")
const Knob = require("./knob")

const StompBox = createReactClass({
  mixins: [Draggable],
  getInitialState: function() {
    return { active: this.props.initialValues["on"] || false }
  },
  htmlClass: function() {
    const nameClass = this.props.effect.name
      .replace(/\W+/, "-").toLowerCase()
    const activeClass = this.state.active ? "on" : "off"
    return ["stomp-box", activeClass, nameClass].join(" ")
  },
  toggleSwitch: function() {
    this.setState({ active: !this.state.active }, () => {
      const active = this.state.active
      const effect = this.props.effect

      // When hosted by a Board, the Board owns the authoritative chain
      // reconciliation: it updates the block route and rebuilds the spine
      // in one step. Standalone usage (and the component tests) fall back
      // to toggling the effect directly and asking for a rewire.
      if (typeof this.props.onToggle === 'function') {
        this.props.onToggle(effect, active)
        return
      }

      effect.toggleSwitch(active)
      if (typeof this.props.rewireEffects === 'function') {
        this.props.rewireEffects()
      }
    })
  },
  render: function() {
    const effect = this.props.effect
    const knobs = this.props.effect.knobs.map(knob =>
      <Knob
        knob={ knob }
        key={ knob.label }
        initialValue={ this.props.initialValues[knob.label] } />
    )

    return (
      <div draggable="true" className={ this.htmlClass() }
        onDragStart={ this.dragStart } onDragOver={ this.dragOver }
        onDrop={ this.drop } onDragEnd={ this.dragEnd }>
        <div className="knobs">
          <div className="stomp-led"></div>
          { knobs }
        </div>
        <div className="stomp-switch" onClick={ this.toggleSwitch }>
          { effect.name }
          <small>{ effect.type }</small>
        </div>
      </div>
    )
  }
})

module.exports = StompBox
