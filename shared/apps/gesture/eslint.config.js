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
