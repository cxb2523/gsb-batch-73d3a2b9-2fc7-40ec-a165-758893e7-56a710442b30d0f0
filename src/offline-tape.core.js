/*!
 *  tape.js v2.0.9
 *  TapeMachinejs.com
 *
 *  (c) 2018, ALexander Leon
 *  alexjleon.com
 *
 *  MIT License
 */

(function() {

  'use strict';

  /** Global Methods **/
  /***************************************************************************/

  // 21-point equal-power-ish fade curves. They MUST have exactly 21 entries:
  // assigning past the end of a Float32Array throws in strict mode.
  var FADE_IN_CURVE = new Float32Array([
    0.0, 0.00724, 0.01594, 0.0268, 0.04022, 0.05813, 0.08227, 0.11741,
    0.17249, 0.27165, 0.5, 0.7344, 0.8355, 0.8885, 0.9234, 0.9479, 0.9657,
    0.9793, 0.9901, 0.9988, 1
  ]);
  var FADE_OUT_CURVE = new Float32Array([
    1, 0.9988, 0.9901, 0.9793, 0.9657, 0.9479, 0.9234, 0.8885, 0.8355,
    0.7344, 0.5, 0.27615, 0.17249, 0.11741, 0.08227, 0.05813, 0.04022,
    0.0268, 0.01594, 0.00724, 0.0
  ]);

  /**
   * Create the global controller. All contained methods and properties apply
   * to all sounds that are currently playing or will be in the future.
   */
  var OfflineTapeMachine = function(o) {
    this.init(o);
  };

  OfflineTapeMachine.prototype = {
    init: function(o) {
      var self = this;
      self.ctx = new OfflineAudioContext(2, o.sampleRate * o.length, o.sampleRate);
      return self;
    },

    render: function(o) {
      var self = this;
      var bufferSources = {};
      self.buses = o.buses || [];
      self.clips = o.clips || [];
      self.instruments = o.instruments || [];
      var nextEffect;
      var buses = {};

      // Bus: gain node (bus.gain) -> bus effects in array order -> destination.
      // Every clip and instrument routed to a bus passes through its gain node,
      // so bus.gain scales everything on that bus.
      self.buses.forEach(function(bus) {
        var busGain = self.ctx.createGain();
        busGain.gain.value = (bus.gain !== undefined && bus.gain !== null) ? bus.gain : 1;
        buses[bus.id] = busGain;
        var nodeToConnect = busGain;
        if (Array.isArray(bus.effects)) {
          for (var i = 0; i < bus.effects.length; i ++) {
            nextEffect = bus.effects[i];
            nodeToConnect.connect(nextEffect.input);
            nodeToConnect = nextEffect.output;
          }
        }
        nodeToConnect.connect(self.ctx.destination);
      });

      // Clip: source -> clipGain (fades only) -> clip effects in array order -> bus.
      // clipGain and bus.gain are in series, so the final gain is their product.
      self.clips.forEach(function(clip) {
        var source = self.ctx.createBufferSource();
        source.buffer = clip.buffer;
        var clipGain = self.ctx.createGain();
        source.connect(clipGain);
        var nodeToConnect = clipGain;
        if (clip.effects && clip.effects.length) {
          for (var i = 0; i < clip.effects.length; i ++) {
            nextEffect = clip.effects[i];
            nodeToConnect.connect(nextEffect.input);
            nodeToConnect = nextEffect.output;
          }
        }
        nodeToConnect.connect(buses[clip.destination]);
        bufferSources[clip.id] = {
          source: source,
          clipGain: clipGain,
          startTime: clip.startTime || 0,
          offset: clip.offset || 0,
          duration: (clip.duration !== undefined && clip.duration !== null)
            ? clip.duration
            : clip.buffer.duration - (clip.offset || 0),
          fadeLeft: clip.fadeLeft || 0,
          fadeRight: clip.fadeRight || 0
        };
      });

      // Instruments are patched into their bus (not the destination directly),
      // so bus.gain applies to them too.
      self.instruments.forEach(function(instrument) {
        instrument.setDestination(buses[instrument.trackId]);
      });

      Object.keys(bufferSources).forEach(function(key) {
        var obj = bufferSources[key];
        var startTime = obj.startTime;
        var duration = obj.duration;
        var endTime = startTime + duration;
        // Fades must not cross the clip boundaries: clamp them into
        // [startTime, endTime]. If fadeLeft + fadeRight exceeds the clip
        // length, fadeLeft wins and fadeRight gets what is left.
        var fadeLeft = Math.max(0, Math.min(obj.fadeLeft, duration));
        var fadeRight = Math.max(0, Math.min(obj.fadeRight, duration - fadeLeft));
        var gain = obj.clipGain.gain;

        gain.setValueAtTime(fadeLeft > 0 ? 0 : 1, startTime);
        if (fadeLeft > 0) {
          // Fade-in starts at the clip start and completes fadeLeft seconds later.
          gain.setValueCurveAtTime(FADE_IN_CURVE, startTime, fadeLeft);
        }
        if (fadeRight > 0) {
          // Fade-out lands on 0 exactly at the clip end.
          gain.setValueCurveAtTime(FADE_OUT_CURVE, endTime - fadeRight, fadeRight);
        }
        obj.source.start(startTime, obj.offset, duration);
      });

      self.instruments.forEach(function(instrument) {
        instrument.trigger();
      });

      return self.ctx.startRendering().then(function(renderedBuffer) {
        var event = new CustomEvent(
          "offline-render-ready",
          {
            detail: {renderedBuffer: renderedBuffer, message: renderedBuffer},
            bubbles: true,
            cancelable: true
          }
        );
        // Deliver the result even when the page has no <audio> element:
        // fall back to dispatching on document (it bubbles up to window).
        if (typeof document !== 'undefined') {
          var target = document.querySelector('audio') || document;
          target.dispatchEvent(event);
        }
        return renderedBuffer;
      });
    }
  };


  var OfflineBus = function(o) {
    this.init(o);
  };

  OfflineBus.prototype = {
    init: function(o) {
      var self = this;
      self.machine = o.machine;
      self.node = self.machine.ctx.createGain();
      self.node.gain.value = o.gain || 1;
      self._effects = o.effects || [];
      var nodeToConnect = self.node;
      var nextEffect;
      if (self._effects && self._effects.length) {
        for (var i = 0; i < self._effects.length; i++) {
          nextEffect = self._effects[i];
          nodeToConnect.connect(nextEffect.input);
          nodeToConnect = self._effects[i].output;
        }
      }
      nodeToConnect.connect(self.machine.ctx.destination);
    }

  };






  /***********************/

  // Add support for CommonJS libraries such as browserify.
  if (typeof exports !== 'undefined') {
    exports.OfflineBus = OfflineBus;
    exports.OfflineTapeMachine = OfflineTapeMachine;
  }

  // Define globally in case AMD is not available or unused.
  if (typeof window !== 'undefined') {
    window.OfflineBus = OfflineBus;
    window.OfflineTapeMachine = OfflineTapeMachine;
  } else if (typeof global !== 'undefined') { // Add to global in Node.js (for testing, etc).
    global.OfflineBus = OfflineBus;
    global.OfflineTapeMachine = OfflineTapeMachine;
  }
})();
