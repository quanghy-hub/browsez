const js = require('@eslint/js');
const globals = require('globals');
const eslintConfigPrettier = require('eslint-config-prettier');

module.exports = [
    {
        ignores: [
            // Kit copies (symlinks before; ESLint never traversed them). Kept out of lint scope.
            'shared/**',
            'dist/**',
            'node_modules/**',
            'offscreen/bergamot-translator-worker.js',
            // Các mảnh của một IIFE duy nhất (page-api, youtube-subtitles dom): chỉ hợp lệ khi
            // bundle nối chúng lại thành một script, không parse/lint được từng mảnh riêng lẻ.
            'content/video-floating/page-api-meter.js',
            'content/video-floating/page-api-quality.js',
            'content/video-floating/page-api-guards.js',
            'content/video-floating/page-api-seek.js',
            'content/video-floating/page-api.js',
            'content/youtube-subtitles/dom-positioning.js',
            'content/youtube-subtitles/dom-controls.js',
            'content/youtube-subtitles/dom.js',
            'content/youtube-subtitles/dom-drag.js'
        ]
    },
    js.configs.recommended,
    eslintConfigPrettier,
    {
        languageOptions: {
            ecmaVersion: 2021,
            sourceType: 'script',
            globals: {
                ...globals.browser,
                ...globals.node,
                ...globals.webextensions
            }
        },
        rules: {
            'no-unused-vars': ['warn', { vars: 'all', args: 'none' }],
            'no-console': 'off',
            semi: ['error', 'always'],
            quotes: ['error', 'single', { avoidEscape: true }]
        }
    },
    {
        // build scripts are ES Modules
        files: ['scripts/build.js', '**/*.mjs'],
        languageOptions: { sourceType: 'module' }
    }
];
