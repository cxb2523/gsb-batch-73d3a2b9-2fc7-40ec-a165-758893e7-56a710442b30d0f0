'use strict';

G.system = {
    create: function create(next) {
        var proto = Object.create(this);
        proto._entities = [];
        proto.next = next;

        return proto;
    },

    register: function register(entity) {
        if (this._entities.indexOf(entity) === -1) {
            this._entities.push(entity);
        }
    },

    deregister: function deregister(entity) {
        var index = this._entities.indexOf(entity);

        if (index > -1) {
            // Mutate in place: entity resets can happen while a system
            // is iterating, and swapping the array would invalidate
            // the loop's index/entity correspondence.
            this._entities.splice(index, 1);
        }
    },

    update: function update(timestamp) {
        // Snapshot the list: entity callbacks may register/deregister
        // entities (e.g. a scene switch firing inside onCapture), and
        // mutating the live list mid-iteration can skip entities.
        var entities = this._entities.concat();

        for (var i = 0; i < entities.length; i++) {
            if (entities[i] && entities[i].isActive) {
                this.next(entities[i], timestamp);
            }
        }
    }
};