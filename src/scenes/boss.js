(function () {
    'use strict';

    G.scenes.boss = {
        start: function start() {
            G.scenes.current = 'boss';

            var glitch = G.entityPool.getSingleton('glitch');
            var player = G.entityPool.getSingleton('player');
            var hud = G.entityPool.getSingleton('hud');

            G.entityPool.getSingleton('background');

            G.keyboard.clear();

            glitch.init();
            player.init();
            hud.init();
        },

        end: function end() {
            G.scenes.current = null;
            G.entityPool.resetSingleton('background');
            G.entityPool.resetSingleton('player');
            G.entityPool.resetSingleton('glitch');
            G.entityPool.resetGroup('bullet');

            // Never let a pending victory track callback restart an old
            // scene after the boss scene has already been torn down.
            G.audio.cancelTrackCallback();
        }
    };
}());