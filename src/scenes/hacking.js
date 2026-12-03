(function () {
    'use strict';

    G.scenes.hacking = {
        start: function start() {
            G.scenes.current = 'hacking';

            var screen = G.entityPool.getSingleton('screen');
            var captureZone = G.entityPool.getSingleton('captureZone');
            var keyGen = G.entityPool.getSingleton('keyGen');
            var hud = G.entityPool.getSingleton('hud');

            // Boss entities and projectiles must be fully restored before
            // Hacking resumes, otherwise pooled state (speed, flashing,
            // invincibility, old directions) leaks into the new scene.
            G.entityPool.resetGroup('key');
            G.entityPool.resetGroup('bullet');
            G.entityPool.resetSingleton('player');
            G.entityPool.resetSingleton('glitch');
            G.entityPool.resetSingleton('background');

            // Ignore keys still held from the previous scene so a stale
            // keydown cannot immediately capture the first generated key.
            G.keyboard.clear();

            captureZone.init(G.gameState.captureZoneX, 0.07, 0.17, 0.85);
            keyGen.init(0.8, 0.4);
            screen.init(0, 0, 1, 1);
            hud.init();
        },

        end: function end() {
            G.scenes.current = null;
            G.entityPool.resetSingleton('screen');
            G.entityPool.resetSingleton('captureZone');
            G.entityPool.resetSingleton('keyGen');
            G.entityPool.resetGroup('key');
            G.entityPool.resetGroup('bullet');
            G.keyboard.clear();
        }
    };
}());