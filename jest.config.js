/**
 * Jest config used by `npm test` (`tsdx test`).
 *
 * tsdx merges its own defaults with this file. tsdx already supplies a
 * `ts-jest` transform, but tsdx keeps `ts-jest` in its own `node_modules`; when
 * Jest is invoked directly (`npx jest`) `ts-jest` is not resolvable from the
 * project root. Resolve it here through tsdx so both entry points work.
 */
const path = require('path');

const resolveFromTsdx = (request) => {
  try {
    return require.resolve(request, {
      paths: [path.dirname(require.resolve('tsdx/package.json'))],
    });
  } catch (_error) {
    return request;
  }
};

module.exports = {
  transform: {
    '.(ts|tsx)$': resolveFromTsdx('ts-jest'),
    '.(js|jsx)$': resolveFromTsdx('babel-jest'),
  },
  moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json', 'node'],
  testEnvironment: 'jsdom',
  testMatch: ['<rootDir>/test/**/*.test.(ts|tsx)'],
  setupFilesAfterEnv: ['<rootDir>/test/setupTests.ts'],
  moduleNameMapper: {
    '\\.(css|less|sass|scss)$': '<rootDir>/test/helpers/style-mock.js',
    '^.*/types/hls\\.js$': '<rootDir>/test/helpers/hls-mock.js',
    '^.*/types/dashjs$': '<rootDir>/test/helpers/dashjs-mock.js',
  },
  globals: {
    'ts-jest': {
      tsConfig: '<rootDir>/tsconfig.test.json',
    },
  },
};
