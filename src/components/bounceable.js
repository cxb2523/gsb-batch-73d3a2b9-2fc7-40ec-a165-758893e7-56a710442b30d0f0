(function () {
    'use strict';

    G.bounceable = function bounceable(entity) {
        G.bounceSystem.register(entity);
    };

    G.bounceable.deregister = function deregister(entity) {
        G.bounceSystem.deregister(entity);
    };
}());