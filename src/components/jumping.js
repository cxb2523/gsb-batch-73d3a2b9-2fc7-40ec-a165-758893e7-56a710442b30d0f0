(function () {
    'use strict';

    G.jumping = function jumping(entity, baseY, jumpSpeed) {
        entity.baseY = baseY;
        entity.jumpSpeed = jumpSpeed;

        G.jumpSystem.register(entity);
    };

    G.jumping.deregister = function deregister(entity) {
        G.jumpSystem.deregister(entity);
    };
}());