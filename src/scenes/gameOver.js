(function () {
    'use strict';

    G.scenes.gameOver = {
        start: function start() {
            G.scenes.current = 'gameOver';
            G.audio.playTrack('gameOver', function onTrackStop() {
                if (G.scenes.current !== 'gameOver') {
                    return;
                }

                G.scenes.gameOver.end();
                G.scenes.title.start();
            });
            G.entityPool.getSingleton('gameOver');
        },

        end: function end() {
            G.scenes.current = null;
            G.entityPool.resetSingleton('gameOver');
            G.entityPool.resetSingleton('hud');
            G.gameState.reset();
        }
    };
}());