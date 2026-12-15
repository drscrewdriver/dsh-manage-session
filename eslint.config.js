// @ts-check
import eslint from '@eslint/js'
import tseslint from 'typescript-eslint'
import reactHooks from 'eslint-plugin-react-hooks'
import globals from 'globals'

/**
 * The repo shipped without a lint config until the 2.1.6x cleanup. The recommended sets run
 * as errors; the families below are reported as warnings because clearing them means editing
 * released host/client code (dead imports left by slice refactors, refs kept across renders,
 * `any` at the host boundary) and that is a separate, behaviour-reviewing change.
 */
export default tseslint.config(
  { ignores: ['lib/', 'dist/', 'node_modules/', 'coverage/', '*.tgz', 'bdd/'] },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.ts', '**/*.tsx'],
    rules: {
      'no-empty': ['error', { allowEmptyCatch: true }],
      '@typescript-eslint/consistent-type-imports': ['warn', { fixStyle: 'inline-type-imports' }],
      // Backlog: dead imports and unused bindings accumulated across the 52 release slices.
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      // Backlog: host bridge payloads are untyped (`any`) at the plugin boundary.
      '@typescript-eslint/no-explicit-any': 'warn',
      'no-useless-assignment': 'warn',
      'preserve-caught-error': 'warn',
      // Backlog: locale strings and the move toast keep redundant escapes.
      'no-useless-escape': 'warn',
    },
  },
  {
    files: ['src/client/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/exhaustive-deps': 'warn',
      // Backlog: the client half keeps mutable handles in refs and syncs state from effects
      // on purpose (SSR string rendering and host callbacks never run a second render).
      'react-hooks/refs': 'warn',
      'react-hooks/set-state-in-effect': 'warn',
      'react-hooks/globals': 'warn',
      'react-hooks/rules-of-hooks': 'warn',
    },
  },
  {
    files: ['scripts/**/*.{js,mjs,mts}', 'tests/**/*.mjs', '.release-bump.mjs'],
    languageOptions: { globals: globals.node },
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
      '@typescript-eslint/no-unused-vars': 'warn',
      '@typescript-eslint/no-explicit-any': 'warn',
      'no-useless-assignment': 'warn',
      'no-undef': 'warn',
    },
  },
)
