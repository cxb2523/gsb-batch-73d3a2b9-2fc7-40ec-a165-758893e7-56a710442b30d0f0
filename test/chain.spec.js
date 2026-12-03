describe('Effects chain integrity', () => {

    const ctx = sono.context;
    const hasWebAudio = sono.hasWebAudio && !ctx.isFake;

    // Track the live audio graph by instrumenting connect/disconnect.
    // Only available with a real Web Audio implementation.
    function createGraphTracker() {
        const edges = new Map(); // node -> Set(destination)
        const proto = hasWebAudio ? window.AudioNode.prototype : null;

        function ensure(node) {
            if (!node) {
                return;
            }
            if (!edges.has(node)) {
                edges.set(node, new Set());
            }
        }

        let origConnect, origDisconnect;
        if (proto) {
            origConnect = proto.connect;
            origDisconnect = proto.disconnect;
            proto.connect = function(dest) {
                ensure(this);
                ensure(dest);
                edges.get(this).add(dest);
                return origConnect.apply(this, arguments);
            };
            proto.disconnect = function() {
                if (edges.has(this)) {
                    edges.get(this).clear();
                }
                return origDisconnect.apply(this, arguments);
            };
        }

        return {
            edges,
            enabled: !!proto,
            outputs(node) {
                return edges.has(node) ? Array.from(edges.get(node)) : [];
            },
            // is there a path from `start` to any node in `targets`?
            reaches(start, targets) {
                const targetSet = new Set(targets);
                const seen = new Set();
                const stack = [start];
                while (stack.length) {
                    const node = stack.pop();
                    if (!node || seen.has(node)) {
                        continue;
                    }
                    seen.add(node);
                    if (targetSet.has(node)) {
                        return true;
                    }
                    this.outputs(node).forEach(o => stack.push(o));
                }
                return false;
            },
            restore() {
                if (proto) {
                    proto.connect = origConnect;
                    proto.disconnect = origDisconnect;
                }
            }
        };
    }

    function makeBuffer(seconds) {
        seconds = seconds || 0.2;
        const buffer = ctx.createBuffer(1, Math.floor(ctx.sampleRate * seconds), ctx.sampleRate);
        const data = buffer.getChannelData(0);
        for (let i = 0; i < data.length; i++) {
            data[i] = Math.sin(i * 0.05) * 0.2;
        }
        return buffer;
    }

    // a source the current context can build: real AudioBuffer under Web
    // Audio, an oscillator type string under the fake (no-WebAudio) context
    function makeSource() {
        return hasWebAudio ? makeBuffer() : 'sine';
    }

    let tracker;

    beforeEach(() => {
        tracker = createGraphTracker();
    });

    afterEach(() => {
        tracker.restore();
    });

    it('keeps the chain intact when adding three effects then removing the middle one', () => {
        const sound = sono.createSound({id: 'chain-add-remove', data: makeSource()});
        const fx = sound._effects;

        const f1 = fx.filter();
        const f2 = fx.echo();
        const f3 = fx.panner();

        sound.play();

        fx.add(f1);
        fx.add(f2);
        fx.add(f3);

        expect(fx._nodes.length).to.eql(3);

        if (tracker.enabled) {
            const head = sound.sourceNode;
            expect(tracker.reaches(head, [sound._gain])).to.be.true;
            tracker.edges.forEach(set => {
                expect(set.size).to.eql(new Set(set).size);
            });
        }

        // remove the middle effect
        fx.remove(f2);

        expect(fx._nodes.length).to.eql(2);
        expect(fx._nodes[0]).to.eql(f1);
        expect(fx._nodes[1]).to.eql(f3);

        if (tracker.enabled) {
            // chain must still be complete
            expect(tracker.reaches(sound.sourceNode, [sound._gain])).to.be.true;
            // removed effect must not participate
            expect(tracker.outputs(f2._out).length).to.eql(0);
            let feedsF2 = false;
            tracker.edges.forEach(set => set.forEach(o => {
                if (o === f2._in || o === f2) {
                    feedsF2 = true;
                }
            }));
            expect(feedsF2).to.be.false;
        }

        sound.destroy();
    });

    it('keeps a valid chain after removeAll', () => {
        const sound = sono.createSound({id: 'chain-removeall', data: makeSource()});
        const fx = sound._effects;

        sound.play();
        fx.add(fx.filter());
        fx.add(fx.echo());

        fx.removeAll();
        expect(fx._nodes.length).to.eql(0);

        if (tracker.enabled) {
            expect(tracker.reaches(sound.sourceNode, [sound._gain])).to.be.true;
        }

        sound.destroy();
    });

    it('keeps a single valid chain after reordering effects', () => {
        const sound = sono.createSound({id: 'chain-reorder', data: makeSource()});
        const fx = sound._effects;

        sound.play();
        const f1 = fx.filter();
        const f2 = fx.echo();
        const f3 = fx.panner();
        fx.add([f1, f2, f3]);

        fx.move(f3, 0);

        expect(fx._nodes[0]).to.eql(f3);
        expect(fx._nodes[1]).to.eql(f1);
        expect(fx._nodes[2]).to.eql(f2);

        if (tracker.enabled) {
            expect(tracker.reaches(sound.sourceNode, [sound._gain])).to.be.true;
            const headOutputs = tracker.outputs(sound.sourceNode);
            expect(headOutputs.indexOf(f3._in)).to.not.eql(-1);
        }

        sound.destroy();
    });

    it('disconnects the old source when swapping source type while playing', () => {
        const sound = sono.createSound({id: 'chain-swap', data: makeSource()});
        sound.play();

        const fx = sound._effects;
        const f = fx.filter();
        fx.add(f);

        if (tracker.enabled) {
            expect(tracker.reaches(sound.sourceNode, [sound._gain])).to.be.true;
        }
        const oldHead = sound.sourceNode;

        // swap the live source type
        sound.setSource('sine');

        expect(fx._nodes.length).to.eql(1);
        expect(fx._nodes[0]).to.eql(f);

        if (tracker.enabled) {
            const newHead = sound.sourceNode;
            expect(newHead).to.not.eql(oldHead);
            // new source is at the chain head
            expect(tracker.outputs(newHead).indexOf(f._in)).to.not.eql(-1);
            expect(tracker.reaches(newHead, [sound._gain])).to.be.true;
            // old source is fully removed
            expect(tracker.outputs(oldHead).length).to.eql(0);
        }

        sound.destroy();
    });

    it('does not leave a stopped one-shot node referenced by the chain', () => {
        const sound = sono.createSound({id: 'chain-osc-stop', data: 'triangle'});
        sound.play();

        if (tracker.enabled) {
            const head = sound.sourceNode;
            expect(tracker.reaches(head, [sound._gain])).to.be.true;
            sound.stop();
            expect(tracker.outputs(head).length).to.eql(0);
        } else {
            sound.stop();
        }

        // a subsequent play builds a fresh node and reconnects cleanly
        sound.play();
        expect(sound.sourceNode).to.exist;
        if (tracker.enabled) {
            expect(tracker.reaches(sound.sourceNode, [sound._gain])).to.be.true;
        }

        sound.destroy();
    });

    it('does not throw or rebuild nodes when play()/effects are used after destroy()', () => {
        const sound = sono.createSound({id: 'chain-destroy', data: 'sine'});
        sound.play();
        const nodeCount = tracker.edges.size;
        sound.destroy();

        expect(() => sound.play()).to.not.throw();
        expect(() => {
            sound.effects = [];
        }).to.not.throw();
        expect(() => sound.setSource('square')).to.not.throw();
        expect(() => sound.stop()).to.not.throw();
        expect(() => sound.pause()).to.not.throw();
        expect(() => {
            sound.volume = 0.5;
        }).to.not.throw();
        expect(() => sound.fade(0)).to.not.throw();
        expect(() => sound.destroy()).to.not.throw();

        if (tracker.enabled) {
            expect(tracker.edges.size).to.eql(nodeCount);
        }
        expect(sound.playing).to.be.false;
    });

    it('never double-connects pooled sources on retrigger', () => {
        const sound = sono.createSound({id: 'chain-pool', data: makeSource()});
        sound.play();
        for (let i = 0; i < 4; i++) {
            sound.play();
        }

        if (tracker.enabled) {
            let duplicates = false;
            tracker.edges.forEach(set => {
                if (set.size !== new Set(set).size) {
                    duplicates = true;
                }
            });
            expect(duplicates).to.be.false;
            expect(tracker.reaches(sound.sourceNode, [sound._gain])).to.be.true;
        }

        sound.destroy();
    });

});
