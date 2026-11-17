import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const eslint = new ESLint({ cwd: process.cwd() });

async function ruleIds(code: string, filePath: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath });
  return (result?.messages ?? []).map((m) => m.ruleId ?? 'parse-error');
}

describe('chat adapter boundary (design record 0004)', () => {
  const slackImport = "import { SLACK_ADAPTER_NAME } from '../adapters/slack/index.js';\nexport const n = SLACK_ADAPTER_NAME;\n";

  it.each(['src/core/example.ts', 'src/policy/example.ts', 'src/agent/example.ts'])(
    'rejects importing the Slack adapter from %s',
    async (file) => {
      expect(await ruleIds(slackImport, file)).toContain('no-restricted-imports');
    },
  );

  it('rejects importing the Slack SDK from core', async () => {
    expect(await ruleIds("import '@slack/bolt';\n", 'src/core/example.ts')).toContain('no-restricted-imports');
  });

  it('allows the core to import the chat interface', async () => {
    const code = "import type { ChatAdapter } from '../adapters/chat/index.js';\nexport type A = ChatAdapter;\n";
    expect(await ruleIds(code, 'src/core/example.ts')).toEqual([]);
  });

  it('allows the control plane to import the Slack adapter', async () => {
    expect(await ruleIds(slackImport, 'src/control-plane/example.ts')).toEqual([]);
  });
});
