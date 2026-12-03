export default class Effects {
    constructor(context) {
        this.context = context;
        this._destination = null;
        this._source = null;
        this._destroyed = false;

        this._nodes = [];
        this._nodes.has = node => this.has(node);
        this._nodes.add = node => this.add(node);
        this._nodes.remove = node => this.remove(node);
        this._nodes.toggle = (node, force) => this.toggle(node, force);
        this._nodes.removeAll = () => this.removeAll();

        Object.keys(Effects.prototype).forEach(key => {
            if (!this._nodes.hasOwnProperty(key) && typeof Effects.prototype[key] === 'function') {
                this._nodes[key] = this[key].bind(this);
            }
        });
    }

    /**
     * Replace the node feeding the head of the effects chain.
     * The previous source is fully disconnected so it can no longer
     * sound through the chain, then the chain is rebuilt from the
     * new source through every effect to the destination.
     */
    setSource(node) {
        if (this._destroyed) {
            return node;
        }
        if (this._source && this._source !== node) {
            this._disconnectOutput(this._source);
        }
        this._source = node;
        this._rebuild();
        return node;
    }

    /**
     * Remove the current source from the chain without tearing down
     * the effects themselves. Used when a source is stopped, unloaded
     * or replaced so dead source nodes are never left referenced by
     * (and audibly connected into) the effects chain.
     */
    clearSource() {
        if (this._destroyed || !this._source) {
            return this;
        }
        this._disconnectOutput(this._source);
        this._source = null;
        this._rebuild();
        return this;
    }

    setDestination(node) {
        if (this._destroyed) {
            return node;
        }
        this._destination = node;
        this._rebuild();
        return node;
    }

    has(node) {
        if (!node) {
            return false;
        }
        return this._nodes.indexOf(node) > -1;
    }

    add(node) {
        if (this._destroyed || !node) {
            return null;
        }
        if (Array.isArray(node)) {
            let n;
            for (let i = 0; i < node.length; i++) {
                n = this.add(node[i]);
            }
            return n;
        }
        if (this.has(node)) {
            return node;
        }
        this._nodes.push(node);
        this._rebuild();
        return node;
    }

    /**
     * Remove an effect from the chain. The effect is fully disconnected
     * (both its inbound and outbound links) and is never part of any
     * subsequent rebuild.
     */
    remove(node) {
        if (this._destroyed || !node) {
            return null;
        }
        if (!this.has(node)) {
            return node;
        }
        const l = this._nodes.length;
        for (let i = 0; i < l; i++) {
            if (node === this._nodes[i]) {
                this._nodes.splice(i, 1);
                break;
            }
        }
        // break every connection involving the removed node:
        // its own output first, then the output of the node feeding it
        this._disconnectOutput(node);
        this._rebuild();
        return node;
    }

    /**
     * Move an existing effect to a new position in the chain.
     */
    move(node, index) {
        if (this._destroyed || !this.has(node)) {
            return this;
        }
        const current = this._nodes.indexOf(node);
        if (current === -1) {
            return this;
        }
        this._nodes.splice(current, 1);
        let next = index;
        if (next < 0) {
            next = 0;
        }
        if (next > this._nodes.length) {
            next = this._nodes.length;
        }
        this._nodes.splice(next, 0, node);
        this._rebuild();
        return this;
    }

    /**
     * Replace the whole effect ordering, e.g. after sorting the array.
     * Only nodes that are currently part of the chain are kept.
     */
    reorder(nodes) {
        if (this._destroyed || !Array.isArray(nodes)) {
            return this;
        }
        const ordered = nodes.filter(node => this.has(node));
        if (ordered.length !== this._nodes.length) {
            return this;
        }
        this._nodes = ordered;
        this._rebuild();
        return this;
    }

    toggle(node, force) {
        force = !!force;
        const hasNode = this.has(node);
        if (arguments.length > 1 && hasNode === force) {
            return this;
        }
        if (hasNode) {
            this.remove(node);
        } else {
            this.add(node);
        }
        return this;
    }

    removeAll() {
        if (this._destroyed) {
            return this;
        }
        while (this._nodes.length) {
            const node = this._nodes.pop();
            this._disconnectOutput(node);
        }
        this._rebuild();
        return this;
    }

    destroy() {
        if (this._destroyed) {
            return;
        }
        this._destroyed = true;
        while (this._nodes.length) {
            const node = this._nodes.pop();
            this._disconnectOutput(node);
        }
        if (this._source) {
            this._disconnectOutput(this._source);
        }
        this.context = null;
        this._destination = null;
        this._source = null;
    }

    /**
     * Disconnect everything a managed node outputs without touching the
     * node's internal wiring. Wrapped so a dead/disposed node or a node
     * whose disconnect implementation rejects empty argument lists can
     * never leave the chain half rebuilt.
     */
    _disconnectOutput(node) {
        if (!node) {
            return;
        }
        try {
            if (typeof node.disconnect === 'function') {
                node.disconnect();
            }
        } catch (e) {
            try {
                if (node._out && typeof node._out.disconnect === 'function') {
                    node._out.disconnect();
                }
            } catch (e2) {}
        }
    }

    _connect(a, b) {
        if (!a || !b) {
            return;
        }
        a.connect(b._in || b);
    }

    /**
     * Single source of truth for the audio graph. Every mutation
     * (add / remove / reorder / removeAll / setSource / setDestination)
     * tears the managed links down and re-lays them in order, so the
     * path from the current source through every effect to the
     * destination is always complete and never duplicated.
     */
    _rebuild() {
        if (this._destroyed) {
            return;
        }

        // 1. tear down all outbound links owned by this chain.
        //    Effect-internal wiring (in/dry/wet/out) is left untouched.
        if (this._source) {
            this._disconnectOutput(this._source);
        }
        for (let i = 0; i < this._nodes.length; i++) {
            this._disconnectOutput(this._nodes[i]);
        }

        // 2. lay the chain back out in strict order.
        let prev = this._source;
        for (let i = 0; i < this._nodes.length; i++) {
            const node = this._nodes[i];
            if (prev) {
                this._connect(prev, node);
            }
            prev = node;
        }

        // 3. close the chain at the destination. With no source the
        //    effects are still chained through to the destination so
        //    the next setSource only needs a single connection.
        if (this._destination && prev) {
            this._connect(prev, this._destination);
        }
    }
}
