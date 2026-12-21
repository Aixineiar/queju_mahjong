// ESLint 9 flat config — 项目为 ESM (package.json "type":"module"),
// .ts 文件走 @typescript-eslint 推荐规则, .js/.mjs 显式声明 ESM + 浏览器/Node globals.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default [
  // 配置文件本身是 ESM
  {
    files: ['eslint.config.mjs', 'vite.config.mjs'],
    languageOptions: {
      sourceType: 'module',
      ecmaVersion: 2022,
      globals: {
        URL: 'readonly',
        URLSearchParams: 'readonly',
        console: 'readonly',
        process: 'readonly',
      },
    },
  },
  js.configs.recommended,
  // typescript-eslint 推荐规则仅作用于 .ts 文件 (避免与 no-unused-vars 重复报错)
  ...tseslint.configs.recommended.map((config) => ({
    ...config,
    files: ['**/*.ts'],
  })),
  {
    // 项目所有 .js / .mjs 文件都是 ESM (package.json "type":"module")
    files: ['**/*.js', '**/*.mjs'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: {
        // Node.js 内置 (server.js / scripts/*.mjs)
        process: 'readonly',
        console: 'readonly',
        fetch: 'readonly',
        AbortSignal: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        setInterval: 'readonly',
        clearInterval: 'readonly',
        URLSearchParams: 'readonly',
        Buffer: 'readonly',
        // 浏览器 globals (public/src/*.mjs / public/proto/protocol.mjs)
        document: 'readonly',
        window: 'readonly',
        location: 'readonly',
        navigator: 'readonly',
        requestAnimationFrame: 'readonly',
        cancelAnimationFrame: 'readonly',
        innerWidth: 'readonly',
        innerHeight: 'readonly',
        devicePixelRatio: 'readonly',
        performance: 'readonly',
        WebSocket: 'readonly',
        HTMLElement: 'readonly',
        Element: 'readonly',
        Node: 'readonly',
        NodeList: 'readonly',
        getComputedStyle: 'readonly',
        localStorage: 'readonly',
        sessionStorage: 'readonly',
        MutationObserver: 'readonly',
        Map: 'readonly',
        Set: 'readonly',
        Math: 'readonly',
        Date: 'readonly',
        JSON: 'readonly',
        Number: 'readonly',
        String: 'readonly',
        Boolean: 'readonly',
        Array: 'readonly',
        Object: 'readonly',
        Promise: 'readonly',
        Error: 'readonly',
        Reflect: 'readonly',
        Symbol: 'readonly',
        Blob: 'readonly',
        URL: 'readonly',
        parseFloat: 'readonly',
        parseInt: 'readonly',
        isNaN: 'readonly',
        isFinite: 'readonly',
        undefined: 'readonly',
        NaN: 'readonly',
        Infinity: 'readonly',
        // vite define 注入的全局, 生产模式被替换为 false, 开发模式为 true
        __DEV__: 'readonly',
      },
    },
    rules: {
      // 错误检测 (强制 error)
      'no-undef': 'error',
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-redeclare': 'error',
      'no-cond-assign': 'error',
      'no-constant-condition': 'error',
      'no-debugger': 'error',
      'no-dupe-keys': 'error',
      'no-duplicate-case': 'error',
      'no-empty': 'warn',
      'no-extra-boolean-cast': 'warn',
      'no-irregular-whitespace': 'error',
      'no-sparse-arrays': 'warn',
      'no-unreachable': 'error',
      'use-isnan': 'error',
      'valid-typeof': 'error',
      // sanitizeText 需要识别控制字符, 关掉这条规则
      'no-control-regex': 'off',
      // 风格 (强制 error, 与 Prettier 配合)
      'no-var': 'error',
      'prefer-const': 'error',
      eqeqeq: ['error', 'smart'],
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
      // 文档要求: 不删 console (服务器启动需要)
      'no-console': 'off',
    },
  },
  {
    // .cjs 文件用 CommonJS
    files: ['**/*.cjs'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: {
        require: 'readonly',
        module: 'readonly',
        exports: 'readonly',
        __dirname: 'readonly',
        __filename: 'readonly',
        process: 'readonly',
        console: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        setInterval: 'readonly',
        clearInterval: 'readonly',
      },
    },
  },
  {
    // TypeScript 文件配置
    files: ['**/*.ts'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      parserOptions: {
        project: './tsconfig.json',
      },
      globals: {
        // Node.js
        process: 'readonly',
        console: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        setInterval: 'readonly',
        clearInterval: 'readonly',
        URLSearchParams: 'readonly',
        Buffer: 'readonly',
        // 浏览器
        document: 'readonly',
        window: 'readonly',
        location: 'readonly',
        navigator: 'readonly',
        requestAnimationFrame: 'readonly',
        cancelAnimationFrame: 'readonly',
        innerWidth: 'readonly',
        innerHeight: 'readonly',
        devicePixelRatio: 'readonly',
        performance: 'readonly',
        WebSocket: 'readonly',
        HTMLElement: 'readonly',
        Map: 'readonly',
        Set: 'readonly',
        URL: 'readonly',
        __DEV__: 'readonly',
      },
    },
    rules: {
      // typescript-eslint 推荐规则已通过 ...tseslint.configs.recommended 引入
      // 这里仅添加项目特定规则
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/no-explicit-any': 'off', // 实用主义: WebSocket 消息/Three.js/DOM/Canvas 使用动态类型
      '@typescript-eslint/ban-ts-comment': 'error', // 已完成 @ts-nocheck 移除
      'no-empty': 'off', // 测试脚本常用空 catch
      'prefer-const': 'off', // 测试脚本常用 let
    },
  },
  {
    // 测试脚本 (test harness) 放宽规则 — 测试代码允许 any (模拟数据/动态消息)
    files: [
      'scripts/e2e/anomaly-tests.ts',
      'scripts/e2e/e2e-accelerated.ts',
      'scripts/e2e/engine-smoke.ts',
      'scripts/perf/perf-bench.ts',
      'scripts/e2e/test-multi-round.ts',
      'scripts/e2e/visual-regression.ts',
      'test/unit/*.test.ts',
      'test/probes/*.mjs',
    ],
    rules: {
      '@typescript-eslint/no-unused-vars': 'off',
      '@typescript-eslint/no-explicit-any': 'off',
      'no-unused-vars': 'off',
      'no-empty': 'off',
      'prefer-const': 'off',
      'no-undef': 'off',
    },
  },

  {
    ignores: [
      'node_modules/**',
      '.git/**',
      'dist/**', // Vite 构建产物不 lint
      'public/src/types.d.ts', // 类型声明文件不 lint
      'tmp/**', // 本地审查/探针临时产物
      'docs/**', // 文档与审计证据目录 (SCENE-CONTRACT 等 md 不参与 lint)
      'coverage/**', // c8 覆盖率产物
      'test-results/**', // 门禁/浏览器测试结果产物
      'scripts/assets/**', // 图集母版等二进制夹具, 不是代码
      '.code-review/**', // 审查报告与证据目录, 不是产品代码
    ],
  },
];
