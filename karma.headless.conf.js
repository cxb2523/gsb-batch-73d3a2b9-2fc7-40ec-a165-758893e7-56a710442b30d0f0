// Headless test config for CI / environments without a display.
// Mirrors karma.conf.js but launches headless Chrome with autoplay enabled
// and muted audio so the media/playback specs run without a user gesture.
//
// Run the real Web Audio suite:
//     karma start karma.headless.conf.js --single-run
// Run the no-Web Audio (fake context) suite:
//     WA=no karma start karma.headless.conf.js --single-run
//
// Requires a self-contained browser bundle (no external node 'events'
// require); build it first with:  rollup -c rollup.test.config.js
module.exports = function(config) {

    const files = [];

    if (process.env.WA === 'no') {
        files.push('test/kill-wa.js');
    }

    config.set({
        basePath: '',
        client: {mocha: {timeout: 20000}},
        plugins: ['karma-mocha', 'karma-chai', 'karma-chrome-launcher'],
        frameworks: ['mocha', 'chai'],
        files: files.concat([
            {pattern: 'test/audio/*.{ogg,mp3}', watched: false, included: false, served: true, nocache: false},
            'test/helper.js',
            'dist/sono.js',
            'test/**/*.spec.js'
        ]),
        reporters: ['progress'],
        port: 9879,
        colors: false,
        autoWatch: false,
        browsers: ['ChromeHeadlessNoSandbox'],
        customLaunchers: {
            ChromeHeadlessNoSandbox: {
                base: 'ChromeHeadless',
                flags: [
                    '--no-sandbox',
                    '--disable-gpu',
                    '--autoplay-policy=no-user-gesture-required',
                    '--mute-audio'
                ]
            }
        },
        singleRun: true,
        browserNoActivityTimeout: 60000
    });
};
