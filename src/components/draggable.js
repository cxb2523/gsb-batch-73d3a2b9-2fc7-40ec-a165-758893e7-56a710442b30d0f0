module.exports = {
  dragStart: function(e) {
    e.dataTransfer.setData(this.props.id, "")
  },
  dragOver: function(e) {
    e.preventDefault()
    const draggedId = e.dataTransfer.types[0]
    if (draggedId != this.props.id) {
      this.props.swapGadgets(this.props.id, draggedId)
    }
  },
  drop: function(e) {
    this.props.rewireEffects()
  },
  // Fires on the dragged source for every drag end, including drops that
  // land outside a valid target (where `drop` never fires). Reconcile once
  // more so the audio chain always matches the final UI order. The Board
  // reconciler is disconnect-first and idempotent, so a drop followed by
  // dragEnd never stacks connections.
  dragEnd: function(e) {
    if (typeof this.props.rewireEffects === 'function') {
      this.props.rewireEffects()
    }
  }
}
