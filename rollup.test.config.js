// Test-only rollup config: same build as rollup.config.js but inlines a
// browser shim for the node 'events' module so the UMD bundle has no
// external require when karma loads it in the browser. The shipped
// rollup.config.js is left untouched.
import babel from 'rollup-plugin-babel';
import commonjs from 'rollup-plugin-commonjs';
import nodeResolve from 'rollup-plugin-node-resolve';

const SHIM = require('path').resolve(__dirname, 'test/events-shim.js');

// redirect the bare node builtin import to a browser ESM shim
const aliasEvents = {
    name: 'alias-events',
    resolveId(importee) {
        if (importee === 'events') {
            return SHIM;
        }
        return null;
    }
};

export default {
    entry: './src/index.js',
    format: 'umd',
    moduleName: 'sono',
    dest: 'dist/sono.js',
    sourceMap: true,
    plugins: [
        aliasEvents,
        nodeResolve({
            jsnext: true,
            main: true,
            preferBuiltins: false,
            browser: true
        }),
        commonjs({
            include: [
                'node_modules/core-js/**'
            ]
        }),
        babel({
            babelrc: false,
            exclude: 'node_modules/**',
            presets: [
                ['es2015', {loose: true, modules: false}]
            ],
            plugins: [
                'external-helpers'
            ]
        })
    ]
};
