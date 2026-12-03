/* ESLint configuration for TR-101 (Vue 3 + Vite).
 *
 * The repository originally shipped an `eslint` script without any ESLint
 * config, so `npm run lint` failed parsing every .vue file. This config uses
 * vue-eslint-parser so the <script> blocks of SFCs are linted with the
 * browser globals available; the test files run under Node.
 */
module.exports = {
  root: true,
  env: {
    browser: true,
    es2022: true,
    node: true
  },
  parser: 'vue-eslint-parser',
  parserOptions: {
    ecmaVersion: 2022,
    sourceType: 'module'
  },
  extends: ['eslint:recommended'],
  rules: {
    'no-console': 'off',
    'no-unused-vars': [
      'error',
      { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }
    ]
  },
  overrides: [
    {
      files: ['tests/**/*.{js,mjs}'],
      env: { node: true },
      parserOptions: { sourceType: 'module' }
    },
    {
      files: ['vite.config.js'],
      env: { node: true }
    }
  ]
}
