// @ts-check
import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';

// Chat adapters plug into the core through src/adapters/chat (record 0004).
// The core, the policy engine and the agent must never depend on a specific
// chat app, so a second adapter (for example Teams) needs no core changes.
const noChatAdapterImports = {
  patterns: [
    {
      group: ['**/adapters/slack', '**/adapters/slack/**', '@slack/*'],
      message: 'Only src/adapters/chat may be imported here; a specific chat adapter may not (design record 0004).',
    },
  ],
};

export default defineConfig(
  { ignores: ['dist/', 'coverage/', 'spikes/', 'node_modules/'] },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    files: ['src/core/**/*.ts', 'src/policy/**/*.ts', 'src/agent/**/*.ts'],
    rules: { 'no-restricted-imports': ['error', noChatAdapterImports] },
  },
  {
    files: ['**/*.ts'],
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/consistent-type-imports': 'error',
    },
  },
);
