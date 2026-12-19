'use strict';

const globals = require('globals');
const reactHooks = require('eslint-plugin-react-hooks');

/**
 * 轻量静态检查配置（flat config）：
 * 只启用在 JS/JSX 里真正会抓出 bug 的规则，不引入风格类规则，避免给存量代码制造噪音。
 *  - no-undef / no-dupe-keys / no-unreachable / no-const-assign / no-redeclare：拼写与结构错误
 *  - react-hooks/rules-of-hooks：Hooks 调用顺序错误（error）
 *  - react-hooks/exhaustive-deps：依赖数组遗漏（warn，不阻塞 lint）
 */
module.exports = [
  {
    ignores: [
      '**/node_modules/**',
      'dist/**',
      'dist-mobile/**',
      'release*/**',
      'preview/**',
      'tmp-shots/**',
      '.workbuddy-ai/**',
      '.plugin-build/**',
      'src/renderer/.xqcheck/**',
      'android/**',
    ],
  },
  // 个别被 Node 单测直接 require 的工具模块仍用 CommonJS 导出
  {
    files: ['src/renderer/utils/chatSendMachine.js'],
    languageOptions: {
      sourceType: 'commonjs',
      globals: { ...globals.node },
    },
  },
  {
    files: ['src/renderer/**/*.{js,jsx,mjs}'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
      globals: {
        ...globals.browser,
        ...globals.es2021,
      },
    },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'no-undef': 'error',
      'no-dupe-keys': 'error',
      'no-unreachable': 'error',
      'no-const-assign': 'error',
      'no-redeclare': 'error',
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
    },
  },
];
