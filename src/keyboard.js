(function () {
    'use strict';

    var keyboard = {
        // order corresponds to sprite sheet
        supportedKeys: [
            'a',
            's',
            'ArrowUp',
            'ArrowRight',
            'ArrowDown',
            'ArrowLeft',
        ],

        _activeKeys: {
            ArrowUp: false,
            ArrowDown: false,
            ArrowLeft: false,
            ArrowRight: false,
            a: false,
            s: false
        },

        // Keys held down at the moment of a scene switch are ignored
        // until released, so the new scene cannot react to a stale keydown.
        _suppressedKeys: {},

        init: function(target) {
            this._activeKeys = {};
            this._suppressedKeys = {};

            for (var i = 0; i < this.supportedKeys.length; i++) {
                this._activeKeys[this.supportedKeys[i]] = false;
            }

            target.addEventListener('keydown', function (e) {
                keyboard._updateKey(e.key, true);
            });

            target.addEventListener('keyup', function (e) {
                keyboard._updateKey(e.key, false);
            });
        },

        clear: function clear() {
            for (var i = 0; i < this.supportedKeys.length; i++) {
                var keyName = this.supportedKeys[i];

                if (this._activeKeys[keyName]) {
                    this._suppressedKeys[keyName] = true;
                }

                this._activeKeys[keyName] = false;
            }
        },

        isPressed(keyName) {
            // workaround for case-sensitive key bug
            keyName = keyName.indexOf('Arrow') !== -1 ? keyName : keyName.toLowerCase();

            return this._activeKeys[keyName];
        },

        isNothingPressed() {
            return this.supportedKeys.reduce(function (isLastPressed, key) {
                return isLastPressed || G.keyboard._activeKeys[key];
            }, false);
        },

        _updateKey(keyName, isActive) {
            // workaround for case-sensitive key bug
            keyName = keyName.indexOf('Arrow') !== -1 ? keyName : keyName.toLowerCase();

            if (this._suppressedKeys[keyName] && isActive) {
                // held since before the scene switch: wait for keyup
                return;
            }

            if (!isActive) {
                this._suppressedKeys[keyName] = false;
            }

            this._activeKeys[keyName] = isActive;
        }
    };

    G.keyboard = keyboard;
}());