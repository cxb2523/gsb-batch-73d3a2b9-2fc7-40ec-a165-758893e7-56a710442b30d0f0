<template>
  <svg
    width="34"
    height="50"
    class="knob"
    data-testid="knob"
    @mousedown="activate"
    @touchstart="activate"
  >
    <circle class="shadow" cx="17" cy="17" r="16"></circle>
    <circle
      class="mainCircle"
      cx="17"
      cy="15"
      r="13"
      :class="{ active: active }"
    ></circle>
    <line x1="17" y1="15" x2="17" y2="3" :transform="knobRotation"></line>
    <text x="17" y="43">{{ roundedValue }}</text>
  </svg>
</template>

<script>
export default {
  name: 'Knob',
  // Vue 3 v-model uses update:modelValue; `input` is kept for the legacy
  // :value + @input contract. Declaring emits prevents these listeners from
  // falling through onto the root <svg> as native event listeners.
  emits: ['input', 'update:modelValue'],
  // Vue 3 v-model uses `modelValue` / `update:modelValue`; this component also
  // keeps the original `value` / `input` contract so explicit
  // `:value` + `@input` bindings (and the automation suite) keep working.
  // No `type` constructors are declared on the numeric-ish props: static
  // attributes arrive as strings and mapNumber() already parseFloat's them.
  props: {
    max: { default: 100 },
    min: { default: 0 },
    value: { default: undefined },
    modelValue: { default: undefined },
    step: { default: undefined }
  },
  data () {
    // NB: computed properties are not yet initialized when data() runs, so
    // read the resolved value prop directly (mirrors the original component).
    const initialValue = this.modelValue !== undefined ? this.modelValue : this.value
    const parsedInitial = Number(initialValue)
    return {
      internalValue: this.mapNumber(
        Number.isFinite(parsedInitial) ? parsedInitial : 0,
        this.min,
        this.max,
        0,
        100
      ),
      active: false,
      initialX: undefined,
      initialY: undefined,
      initialDragValue: undefined,
      shiftPressed: false
    }
  },
  computed: {
    currentValue () {
      return this.modelValue !== undefined ? this.modelValue : this.value
    },
    roundedValue () {
      const val = Number(this.currentValue)
      if (!Number.isFinite(val)) return ''
      return Math.floor(val * 20) / 20
    },
    knobRotation () {
      const rotation = this.mapNumber(this.internalValue, 0, 100, 0, 270) - 135
      return `rotate( ${rotation} 17 15)`
    }
  },
  watch: {
    currentValue (newVal) {
      if (Number.isFinite(Number(newVal))) {
        this.internalValue = this.mapNumber(newVal, this.min, this.max, 0, 100)
      }
    }
  },
  created () {
    // Named handlers so they can be removed on unmount (A6: release listeners).
    this._onKeyDown = (e) => {
      if (e.key === 'Shift') this.shiftPressed = true
    }
    this._onKeyUp = (e) => {
      if (e.key === 'Shift') this.shiftPressed = false
    }
    this._onMouseUp = () => this.deactivate()
    this._onMouseMove = (e) => this.dragHandler(e)
    this._onTouchEnd = () => this.deactivate()
    this._onTouchMove = (e) => this.dragHandler(e)

    document.addEventListener('keydown', this._onKeyDown)
    document.addEventListener('keyup', this._onKeyUp)
  },
  beforeUnmount () {
    this.teardownDrag()
    document.removeEventListener('keydown', this._onKeyDown)
    document.removeEventListener('keyup', this._onKeyUp)
  },
  methods: {
    mapNumber (value, inputmin, inputmax, rangemin, rangemax) {
      const newRangeMax = parseFloat(rangemax)
      const newRangeMin = parseFloat(rangemin)
      const newInputMax = parseFloat(inputmax)
      const newInputMin = parseFloat(inputmin)
      const result =
        ((value - inputmin) * (newRangeMax - newRangeMin)) /
          (newInputMax - newInputMin) +
        newRangeMin
      return result
    },
    activate (event) {
      const point = event.touches ? event.touches[0] || event.changedTouches[0] : event
      this.initialX = event.pageX || (point && point.pageX)
      this.initialY = event.pageY || (point && point.pageY)
      this.active = true
      this.initialDragValue = this.internalValue
      document.onmouseup = this._onMouseUp
      document.onmousemove = this._onMouseMove
      document.addEventListener('touchend', this._onTouchEnd)
      document.addEventListener('touchmove', this._onTouchMove)
    },
    dragHandler (e) {
      const touch = e.changedTouches ? e.changedTouches[0] : null
      const xLocation = e.pageX || (touch && touch.pageX)
      const yLocation = e.pageY || (touch && touch.pageY)
      if (Math.abs(xLocation - this.initialX) > Math.abs(yLocation - this.initialY)) {
        if (this.shiftPressed) {
          this.internalValue = this.initialDragValue + (xLocation - this.initialX) / 10
        } else {
          this.internalValue = this.initialDragValue + (xLocation - this.initialX) / 2
        }
      } else if (this.shiftPressed) {
        this.internalValue = this.initialDragValue + (this.initialY - yLocation) / 10
      } else {
        this.internalValue = this.initialDragValue + (this.initialY - yLocation) / 2
      }
      if (this.internalValue > 100) this.internalValue = 100
      if (this.internalValue < 0) this.internalValue = 0
      if (Number.isNaN(this.internalValue)) this.internalValue = this.initialDragValue
      const emitted = this.mapNumber(this.internalValue, 0, 100, this.min, this.max)
      if (!Number.isFinite(emitted)) return
      // Emit both contracts so Vue 3 v-model and legacy :value/@input work.
      this.$emit('input', emitted)
      this.$emit('update:modelValue', emitted)
    },
    deactivate () {
      this.teardownDrag()
      this.active = false
    },
    teardownDrag () {
      if (document.onmouseup === this._onMouseUp) document.onmouseup = undefined
      if (document.onmousemove === this._onMouseMove) document.onmousemove = undefined
      document.removeEventListener('touchmove', this._onTouchMove)
      document.removeEventListener('touchend', this._onTouchEnd)
    }
  }
}
</script>

<style scoped>
.knob{
  user-select: none;
  margin-left: 10px;
}
circle.mainCircle{
  fill: #CDD8B7;
  stroke: #A2AB8F;
  stroke-width: 3px;
}

circle.mainCircle.active{
  fill :#B4BE9F;
}

circle.shadow{
  fill: #CDCCCC;

}

line {
  stroke: #666B5B;
  stroke-width: 3px;
}

text {
  font-size: 8px;
  text-anchor: middle;
  fill: #777;
}
</style>
