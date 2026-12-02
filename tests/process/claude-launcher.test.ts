import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { expect, it } from 'vitest';
import { ClaudeAdapter } from '../../src/agent/claude/adapter.js';
import type { AgentEvent } from '../../src/agent/types.js';

it('round-trips a multiline CC prompt through the platform launcher', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aiduCAT CLI test '));
  const script = join(dir, 'mock claude.mjs');
  const cwd = join(dir, 'workspace');
  const binary = process.platform === 'win32' ? 'mock-claude' : 'mock claude.mjs';
  const prompt = '第一行 "hello"\n第二行 <bridge_context>';
  try {
    await mkdir(cwd);
    await writeFile(script, [
      '#!/usr/bin/env node',
      "import { createInterface } from 'node:readline';",
      "import { readFileSync } from 'node:fs';",
      'const argv = process.argv.slice(2);',
      "const systemPrompt = readFileSync(argv[argv.indexOf('--append-system-prompt-file') + 1], 'utf8');",
      "if (!systemPrompt.length) throw new Error('missing system prompt');",
      'for await (const line of createInterface({ input: process.stdin })) {',
      '  const text = JSON.parse(line).message.content[0].text;',
      "  console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } }));",
      "  console.log(JSON.stringify({ type: 'result', session_id: 'mock-session' }));",
      '  break;',
      '}',
    ].join('\n'), { mode: 0o755 });
    if (process.platform === 'win32') {
      await writeFile(join(dir, 'mock-claude.cmd'), `@echo off\r\n"${process.execPath}" "%~dp0mock claude.mjs" %*\r\n`);
    }
    const run = new ClaudeAdapter({ binary }).run({
      cwd, runId: 'launcher-test', prompt, ownerRun: true,
      envOverrides: { PATH: [dir, process.env.PATH].join(delimiter) },
    });
    try {
      const events: AgentEvent[] = [];
      for await (const event of run.events) events.push(event);
      expect(events).toEqual([
        { type: 'text', delta: prompt },
        { type: 'done', sessionId: 'mock-session', terminationReason: 'normal' },
      ]);
      expect(await run.waitForExit(2_000)).toBe(true);
    } finally {
      await run.stop();
    }
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}, 15_000);
