/**
 * gang_of_oscillators
 *
 * Just a bunch of oscillators
 *
 * [See more synth examples](examples/synth.html)
 *
 * @plugin
 * @category Synth
 * @function
 * @memberof cracked
 * @name cracked#gang_of_oscillators
 * @public
 * @param {Object} [params] map of optional values
 */

cracked.gang_of_oscillators = function(params) {

    /*
     //expected format
     {
     size:16,
     lp_freq:20000,
     type:sine
     }
     //or just type as a string
     */

    var type = __.isStr(params) ? params : __.isObj(params) && params.type ? params.type : "sine";
    var lp_freq =  __.isObj(params) && params.lp_freq ? params.lp_freq : 20000;
    var size =  __.isObj(params) && params.size ? params.size : 16;

    __().begin("gang_of_oscillators",params);
    __().gain();
    for(var i=0;i<size;i++) {
        __().begin("v"+(i+1)).osc({type:type}).lowpass(lp_freq).gain(0).end("v"+(i+1)).connect("gain");
    }
    __.end("gang_of_oscillators");

    return cracked;
};

/**
 * monosynth
 *
 * Simple monophonic synth
 *
 * [See more synth examples](examples/synth.html)
 *
 * @plugin
 * @category Synth
 * @function
 * @memberof cracked
 * @name cracked#monosynth
 * @public
 * @param {Object} [params] map of optional values
 */
cracked.monosynth = function (params) {

    var methods = {
        init: function (options) {

            var opts = options || {};

            /*
             expected format
             {
                 lfo_type:"sawtooth",
                 lfo_intensity:0,
                 lfo_speed:5
                 osc_type:"sine",
                 osc_frequency:440,
                 osc_detune:0
                 lp_q:0,
                 lp_frequency:440
                 adsr_envelope:0.5
                 gain_volume:1
             }
             */

            //set up a basic synth: lfo, sine, lowpass, envelope
            //options:
            //lfo- type, intensity, speed
            //osc- type, frequency, detune
            //lowpass- q, frequency
            //adsr- envelope
            //gain- volume

            var lfo_type        = opts.lfo_type         || "sawtooth",
                lfo_intensity   = opts.lfo_intensity    || 0,
                lfo_speed       = opts.lfo_speed        || 5,
                osc_type        = opts.osc_type         || "sine",
                osc_frequency   = opts.osc_frequency    || 440,
                osc_detune      = opts.osc_detune       || 0,
                lp_q            = opts.lp_q             || 0,
                lp_frequency    = opts.lp_frequency     || 440,
                adsr_envelope   = opts.adsr_envelope    || 0.5,
                gain_volume     = opts.gain_volume      || 1;

            __().begin("monosynth", params).

                lfo({
                    gain:lfo_intensity,
                    frequency:lfo_speed,
                    type:lfo_type
                }).

                osc({
                    detune:osc_detune,
                    frequency:osc_frequency,
                    type:osc_type
                }).

                lowpass({
                    q: lp_q,
                    frequency:lp_frequency
                }).

                adsr({
                    envelope:adsr_envelope
                }).

                gain({
                    gain:gain_volume
                }).

                end("monosynth");
        },
        noteOn: function (params) {
            //process incoming arguments for this note
            var args = params || {};
            var freq = __.isNum(params) ? __.pitch2freq(params) : __.pitch2freq(args.pitch);
            var vel = __.isNum(args.velocity) ? args.velocity/127 : 0.5;
            var env = args.envelope || [0.01,0.1,0.5];

            //loop thru selected nodes
            cracked.each("monosynth", function (el, index, arr) {
                //select any internal oscillator nodes the monosynth contains (using "el.search(osc)")
                //and then call frequency() passing in the pitch argument we got w noteOn.
                cracked.exec("frequency", [freq], el.search("osc"));
                //apply the velocity to the output gain
                cracked.exec("volume", [vel], el.search("gain"));
                //grab internal adsr and call trigger, pass the envelope parameter we received
                cracked.exec("adsr", ["trigger", env], el.search("adsr"));
            });
        },
        noteOff: function (params) {
            cracked.each("monosynth", function (el, index, arr) {
                params = __.ifUndef(params,0.1);
                var p = __.isNum(params) ? params : __.ifUndef(params.envelope,0.1);
                //call the adsr release
                cracked.exec("adsr", ["release",p], el.search("adsr"));
            });
        }
    };

    if (methods[params]) {
        methods[params].apply(this, Array.prototype.slice.call(arguments, 1));
    } else {
        methods.init(params);
    }

    return cracked;
};


/**
 * polysynth
 *
 * Simple polyphonic synth
 *
 * [See more synth examples](examples/synth.html)
 *
 * @plugin
 * @category Synth
 * @function
 * @memberof cracked
 * @name cracked#polysynth
 * @public
 * @param {Object} [params] map of optional values
 */
cracked.polysynth = function (params) {

    var methods = {
        init: function (options) {

            var opts = options || {};

            /*
             expected format
             {
                 lfo_type:"sawtooth",
                 lfo_intensity:0,
                 lfo_speed:5
                 osc_type:"sine",
                 osc_frequency:440,
                 osc_detune:0
                 lp_q:0,
                 lp_frequency:440
                 adsr_envelope:0.5
                 gain_volume:1
             }
             */

            //set up a basic synth: lfo, sine, lowpass, envelope
            //options:
            //lfo- type, intensity, speed
            //osc- type, frequency, detune
            //lowpass- q, frequency
            //adsr- envelope
            //gain- volume

            params = params || {};

            //defaults
            params.lfo_type        = opts.lfo_type         || "sawtooth";
            params.lfo_intensity   = opts.lfo_intensity    || 0;
            params.lfo_speed       = opts.lfo_speed        || 5;
            params.osc_type        = opts.osc_type         || "sine";
            params.osc_frequency   = opts.osc_frequency    || 440;
            params.osc_detune      = opts.osc_detune       || 0;
            params.lp_q            = opts.lp_q             || 0;
            params.lp_frequency    = opts.lp_frequency     || 440;
            params.adsr_envelope   = opts.adsr_envelope    || 0.5;
            params.gain_volume     = opts.gain_volume      || 1;

            //we'll add a map so we can track active voices
            params.active_voices = {};

            //just a stub we'll attach voices to in the noteon method
            __().begin("polysynth", params).

                gain({
                    gain:params.gain_volume
                }).

                end("polysynth");
        },
        noteOn: function (params) {
            //process incoming arguments for this note
            var args = params || {};
            var note_number = __.isNum(params) ? params : args.pitch;
            var freq = __.pitch2freq(note_number);
            var vel = __.isNum(args.velocity) ? args.velocity/127 : 0.5;
            var env = args.envelope || [0.01,0.1,0.5];
            //unique instance id for every trigger. the uuid suffix means
            //retriggering the same pitch within a single millisecond can
            //never collide with a voice that is still being torn down
            var instance_id = note_number+"_"+Date.now()+"_"+generateUUID();

            //loop thru selected nodes, filtering on the type polysynth
            cracked.each("polysynth", function (el, index, arr) {

                //get the settings that were stored when the object was created
                var settings = el.getParams().settings;
                var voices = settings.active_voices;

                //if a voice for this pitch is still active (no noteOff yet),
                //release it first so the new voice is the only instance for
                //this pitch and the delayed removal can never reach the new one
                if (voices[note_number]) {
                    releaseVoice(el, voices[note_number], 0.1);
                    delete voices[note_number];
                }

                //suspend grid scheduling while we're creating the voice.
                //save_grid/restore_grid are balanced and work whether or not
                //the loop is running; the finally block guarantees the grid
                //is restored even if node creation throws
                __.loop("save_grid");
                //snapshot the macro stack and the nodes that already exist
                //so a failure can roll back any begin()/end() left open and
                //remove only the partial nodes this attempt created
                var macroDepth = cracked._getMacroDepth();
                var nodesBefore = __.find("*").slice();
                try {
                    //create a new voice
                    __().lfo({
                            type:settings.lfo_type,
                            gain:settings.lfo_intensity,
                            frequency:settings.lfo_speed,
                            id:instance_id+"_lfo",
                            class:instance_id+"_class",
                            modulates:"frequency"
                        }).osc({
                            id:instance_id+"_osc",
                            class:instance_id+"_class",
                            frequency:freq,
                            type:settings.osc_type,
                            detune: settings.osc_detune
                        }).adsr({
                            envelope:env,
                            id:instance_id+"_adsr",
                            class:instance_id+"_class"
                        }).lowpass({
                            id:instance_id+"_lp",
                            class:instance_id+"_class",
                            frequency:settings.lp_frequency,
                            q:settings.lp_q
                        }).gain({
                            id:instance_id+"_gain",
                            class:instance_id+"_class",
                            gain:vel
                        }).connect(el);
                } catch (creationError) {
                    //the failure can happen inside a begin()/end() macro
                    //(lfo/adsr), leaving the macro stack open; pop any
                    //macros this attempt added so find() works normally again
                    cracked._abortMacrosToDepth(macroDepth);
                    //clean up the partial node set, leaving all pre-existing
                    //nodes (e.g. the polysynth container) untouched
                    var partialNodes = __.find("*").filter(function (uuid) {
                        return nodesBefore.indexOf(uuid) === -1;
                    });
                    if (partialNodes.length) {
                        cracked.exec("remove", [0], partialNodes);
                    }
                    throw creationError;
                } finally {
                    //flip the grid back to exactly the state it had before
                    __.loop("restore_grid");
                }

                //start it up
                cracked.exec("start", [], __.find("."+instance_id+"_class"));
                //trigger the envelope
                cracked.exec("adsr", ["trigger", env], __.find("#"+instance_id+"_adsr"));

                //register this instance as the only active voice for the pitch
                voices[note_number]=instance_id;
            });
        },
        noteOff: function (params) {
            cracked.each("polysynth", function (el, index, arr) {

                //the only params should be the pitch and the (optional) envelope release time
                var note_number = __.isNum(params) ? params : params.pitch;
                var release = __.ifUndef(params.envelope,0.1);
                //get the active voices map
                var voices = el.getParams().settings.active_voices;
                //and the instance id
                var instance_id = note_number ? voices[note_number] : false;
                //if its active
                if(instance_id) {
                    //release the envelope and schedule the voice removal
                    releaseVoice(el, instance_id, release);
                    //clear the active status so it can be run again
                    delete voices[note_number];
                }

            });
        },
        update:function (params) {
            //update synth params from control
            cracked.each("polysynth", function (el, index, arr) {

                //get the active voices map
                var settings = el.getParams().settings;
                var voices = el.getParams().settings.active_voices;

                //iterate over the node's params and update with any new values
                //any new voices will created with these values
                Object.keys(params).map(function(setting,index,arr){
                    settings[setting]=params[setting];
                });

                //iterate over the voices currently playing and update their values
                Object.keys(voices).map(function(pitch,index,arr){
                    var instance_id = voices[pitch];
                    Object.keys(params).map(function(param,index,arr){
                        switch (param) {
                            case "lfo_speed":
                                cracked.exec("frequency", [params[param]], __.find("#"+instance_id+"_lfo"));
                                break;
                            case "lfo_intensity":
                                cracked.exec("volume", [params[param]], __.find("#"+instance_id+"_lfo"));
                                break;
                            case "lp_frequency":
                                cracked.exec("frequency", [params[param]], __.find("#"+instance_id+"_lp"));
                                break;
                            case "lp_q":
                                cracked.exec("q", [params[param]], __.find("#"+instance_id+"_lp"));
                                break;
                        }
                    });
                });

            });
        }
    };

    /**
     * trigger the adsr release on a voice and schedule its removal once
     * the release has finished playing. the removal callback identifies
     * the voice by its own instance id, so a delayed removal of an old
     * voice can never remove a voice that was retriggered on the same pitch.
     * @private
     * @param {Object} el polysynth container node
     * @param {String} instance_id voice instance id
     * @param {Number} release release time in seconds
     */
    function releaseVoice(el, instance_id, release) {
        //call the adsr release (no-op if the nodes have already been removed)
        var adsrNodes = __.find("#"+instance_id+"_adsr");
        if (adsrNodes && adsrNodes.length) {
            cracked.exec("adsr", ["release", release], adsrNodes);
        }
        //schedule the removal of the voice after it's done playing
        setTimeout(function () {
            removeVoice(el, instance_id);
        }, ((release*1000)+250));
    }

    /**
     * disconnect and remove every node belonging to this voice instance,
     * then drop its active_voices entry. the instance id is checked at
     * removal time so only this exact voice is touched, and any selector
     * or active_voices entries left pointing at the deleted nodes are
     * cleaned up as well.
     * @private
     * @param {Object} el polysynth container node
     * @param {String} instance_id voice instance id
     */
    function removeVoice(el, instance_id) {
        var voices = el.getParams().settings.active_voices;
        var classNodes = __.find("."+instance_id+"_class");

        if (classNodes && classNodes.length) {
            //stop, disconnect and drop the node store & selector lookup entries
            cracked.exec("remove", [0], classNodes);
        }

        //only clear the active entry while it still points at THIS instance.
        //a retriggered voice on the same pitch must survive the old timeout.
        Object.keys(voices).map(function (pitch) {
            if (voices[pitch] === instance_id) {
                delete voices[pitch];
            }
        });
    }

    if (methods[params]) {
        methods[params].apply(this, Array.prototype.slice.call(arguments, 1));
    } else {
        methods.init(params);
    }

    return cracked;
};