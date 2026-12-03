(function () {
    'use strict';

    G.scenes.getReady = {
        start: function start() {
            G.scenes.current = 'getReady';

            /* TODO: audio end event so that
             * whole track plays before changing
             * scene */

            G.audio.playTrack('snippet', function onTrackStop() {
                if (G.scenes.current !== 'getReady') {
                    return;
                }

                G.scenes.getReady.end();
                G.scenes.hacking.start();
            });
            G.entityPool.getSingleton('getReady');
        },

        end: function end() {
            G.scenes.current = null;
            G.entityPool.resetSingleton('getReady');
        }
    };
}());