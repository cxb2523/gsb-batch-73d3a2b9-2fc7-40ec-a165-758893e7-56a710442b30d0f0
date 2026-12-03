const webpack = require('webpack');
const path = require('path');

// paths to our code
const PATHS = {
    app: './src/app.js',
    html: './index.html',
    dist: path.join(__dirname, '')
};

module.exports = {
    entry: {
        javascript: PATHS.app,
        html: PATHS.html,
    },

    output: {
        path: __dirname,
        publicPath: '',
        filename: 'bundle.js'
    },

    devServer: {
        contentBase: PATHS.dist
    },

    module: {
        loaders: [{
            test: /\.html$/,
            loader: "file?name=[name].[ext]"
        }, {
            test: /\.js$/,
            exclude: /node_modules/,
            loaders: ['babel-loader']
        }, {
            test: /\.scss$/,
            // Dart-Sass-backed local loader (see build/scss-loader.js); keeps
            // the original style-loader -> css-loader -> sass chain shape.
            loaders: ["style-loader", "css-loader", path.join(__dirname, 'build', 'scss-loader.js')]
        }, {
            test: /\.(jpg|png)$/,
            loader: "file?name=[path][name].[ext]"
        }]
    }
}
