import { describe, expect, it } from 'vitest';
import { PiStreamTranslator } from '../../../src/agent/pi/jsonl';
import { renderModelsJson, PI_API_KEY_ENV } from '../../../src/agent/pi/models-file';

describe('PiStreamTranslator', () => {
  it('maps text deltas to text events', () => {
    const t = new PiStreamTranslator();
    const out = t.translate({
      type: 'message_update',
      usage: { input: 10, output: 1 },
      assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: '你好' },
    });
    expect(out.some((e) => e.type === 'text' && e.delta === '你好')).toBe(true);
    expect(out.some((e) => e.type === 'usage')).toBe(true);
  });

  it('maps thinking deltas', () => {
    const t = new PiStreamTranslator();
    const out = t.translate({
      type: 'message_update',
      assistantMessageEvent: { type: 'thinking_delta', contentIndex: 0, delta: '想…' },
    });
    expect(out).toEqual([{ type: 'thinking', delta: '想…' }]);
  });

  it('maps tool lifecycle', () => {
    const t = new PiStreamTranslator();
    const start = t.translate({
      type: 'tool_execution_start',
      toolCallId: 'c1',
      toolName: 'bash',
      args: { command: 'ls' },
    });
    expect(start[0]).toMatchObject({ type: 'tool_use', id: 'c1', name: 'bash' });
    const end = t.translate({
      type: 'tool_execution_end',
      toolCallId: 'c1',
      toolName: 'bash',
      result: { content: [{ type: 'text', text: 'ok' }] },
      isError: false,
    });
    expect(end[0]).toMatchObject({ type: 'tool_result', id: 'c1', output: 'ok', isError: false });
  });

  it('does not emit steer on queue drain (the adapter emits it on send)', () => {
    const t = new PiStreamTranslator();
    t.noteSteerQueued();
    expect(t.translate({ type: 'queue_update', steering: ['x'], followUp: [] })).toEqual([]);
    expect(t.translate({ type: 'queue_update', steering: [], followUp: [] })).toEqual([]);
  });

  it('maps agent_settled to done', () => {
    const t = new PiStreamTranslator();
    expect(t.translate({ type: 'agent_settled', aborted: false })).toEqual([
      { type: 'done', terminationReason: 'normal' },
    ]);
    expect(t.hasSettled).toBe(true);
    const t2 = new PiStreamTranslator();
    expect(t2.translate({ type: 'agent_settled', aborted: true })).toEqual([
      { type: 'done', terminationReason: 'interrupted' },
    ]);
  });

  it('maps assistant error message_end to error with callFinal usage', () => {
    const t = new PiStreamTranslator();
    const out = t.translate({
      type: 'message_end',
      message: {
        role: 'assistant',
        stopReason: 'error',
        errorMessage: '401 unauthorized',
        usage: { input: 5, output: 0 },
      },
    });
    const usage = out.find((e) => e.type === 'usage');
    expect(usage).toMatchObject({ callFinal: true, inputTokens: 5 });
    // held until agent_settled — pi may still auto-retry it
    expect(out.some((e) => e.type === 'error')).toBe(false);
    expect(t.translate({ type: 'agent_settled', aborted: false })).toEqual([
      { type: 'error', message: '401 unauthorized', terminationReason: 'failed' },
    ]);
    expect(t.hasSettled).toBe(true);
  });

  const errEnd = (msg: string) => ({
    type: 'message_end',
    message: { role: 'assistant', stopReason: 'error', errorMessage: msg },
  });

  it('does not fail the run when pi auto-retries a 429 and then succeeds', () => {
    const t = new PiStreamTranslator();
    expect(t.translate(errEnd('429: queued upstream')).some((e) => e.type === 'error')).toBe(false);
    const note = t.translate({ type: 'auto_retry_start', attempt: 1, maxAttempts: 6, delayMs: 5000, errorMessage: '429' });
    expect(note).toHaveLength(1);
    expect(note[0]).toMatchObject({ type: 'thinking' });
    expect((note[0] as { delta: string }).delta).toContain('1/6');
    t.translate({
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: '好的' },
    });
    t.translate({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop' } });
    t.translate({ type: 'auto_retry_end', success: true, attempt: 1 });
    expect(t.translate({ type: 'agent_settled', aborted: false })).toEqual([
      { type: 'done', terminationReason: 'normal' },
    ]);
  });

  it('fails with the final error once retries are exhausted', () => {
    const t = new PiStreamTranslator();
    t.translate(errEnd('429 a'));
    t.translate({ type: 'auto_retry_start', attempt: 1, maxAttempts: 1, delayMs: 10 });
    t.translate(errEnd('other side closed'));
    t.translate({ type: 'auto_retry_end', success: false, attempt: 1, finalError: 'other side closed' });
    expect(t.translate({ type: 'agent_settled', aborted: false })).toEqual([
      { type: 'error', message: 'other side closed', terminationReason: 'failed' },
    ]);
  });

  it('a /stop during a retry wait ends as interrupted, not failed', () => {
    const t = new PiStreamTranslator();
    t.translate(errEnd('429'));
    t.translate({ type: 'auto_retry_start', attempt: 1, maxAttempts: 6, delayMs: 5000 });
    t.translate({ type: 'auto_retry_end', success: false, attempt: 1, finalError: 'Retry cancelled' });
    expect(t.translate({ type: 'agent_settled', aborted: true })).toEqual([
      { type: 'done', terminationReason: 'interrupted' },
    ]);
  });
});

describe('pi models.json', () => {
  it('renders only curated combos with env-interpolated key', () => {
    const text = renderModelsJson({
      baseUrl: 'https://10r.example.com/v1',
      models: [
        { id: 'GLM-5.3-Flash', contextWindow: 1000000 },
        { id: 'Gemini-3.8-Flash' },
      ],
    });
    const parsed = JSON.parse(text);
    const prov = parsed.providers['10router'];
    expect(prov.apiKey).toBe(`$${PI_API_KEY_ENV}`);
    expect(prov.authHeader).toBe(true);
    expect(prov.models).toHaveLength(2);
    expect(prov.models[0]).toMatchObject({ id: 'GLM-5.3-Flash', contextWindow: 1000000, maxTokens: 32000 });
    expect(prov.models[1].maxTokens).toBe(32000);
    expect(text).not.toContain('sk-');
  });
});

describe('pi settings.json (compaction 70% + retry defaults)', () => {
  it('writes per-model reserveTokens at 30% of each window and keeps owner keys', async () => {
    const { mkdtempSync, readFileSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { writePiSettings } = await import('../../../src/agent/pi/models-file');
    const dir = mkdtempSync(join(tmpdir(), 'pi-settings-'));
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({
      retry: { enabled: true, maxRetries: 9 },
      theme: 'dark',
      compaction: { keepRecentTokens: 30000, modelOverrides: { '10router/Gone': { reserveTokens: 1 }, 'other/x': { reserveTokens: 5 } } },
    }));
    writePiSettings(dir, [{ id: 'Big', contextWindow: 1_000_000 }, { id: 'Luna', contextWindow: 229370 }]);
    const s = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'));
    expect(s.theme).toBe('dark');
    expect(s.retry).toEqual({ enabled: true, maxRetries: 9 });
    expect(s.compaction.keepRecentTokens).toBe(30000);
    expect(s.compaction.modelOverrides).toEqual({
      'other/x': { reserveTokens: 5 },
      '10router/Big': { reserveTokens: 300000 },
      '10router/Luna': { reserveTokens: 68811 },
    });
  });

  it('adds retry defaults when absent and never clobbers an unparseable file', async () => {
    const { mkdtempSync, readFileSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { writePiSettings, PI_RETRY_DEFAULTS } = await import('../../../src/agent/pi/models-file');
    const dir = mkdtempSync(join(tmpdir(), 'pi-settings-'));
    writePiSettings(dir, [{ id: 'A', contextWindow: 100_000 }]);
    expect(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')).retry).toEqual(PI_RETRY_DEFAULTS);
    writeFileSync(join(dir, 'settings.json'), '{oops');
    writePiSettings(dir, [{ id: 'A', contextWindow: 100_000 }]);
    expect(readFileSync(join(dir, 'settings.json'), 'utf8')).toBe('{oops');
  });
});

describe('pi models.json vision', () => {
  it('marks vision models with input text+image and leaves others text-only', async () => {
    const { renderModelsJson } = await import('../../../src/agent/pi/models-file');
    const j = JSON.parse(renderModelsJson({ baseUrl: 'http://x/v1', models: [{ id: 'V', vision: true }, { id: 'T' }] }));
    const [v, t] = j.providers['10router'].models;
    expect(v.input).toEqual(['text', 'image']);
    expect(t.input).toBeUndefined();
  });
});

describe('pi prompt disposition', () => {
  it('treats only a successful "handled" prompt as an already-finished turn', async () => {
    const { promptWasHandled } = await import('../../../src/agent/pi/adapter');
    expect(promptWasHandled({ success: true, data: { disposition: 'handled' } })).toBe(true);
    expect(promptWasHandled({ success: true, data: { disposition: 'started' } })).toBe(false);
    expect(promptWasHandled({ success: true, data: { disposition: 'queued' } })).toBe(false);
    expect(promptWasHandled({ success: true })).toBe(false);
    expect(promptWasHandled({ success: false, data: { disposition: 'handled' } })).toBe(false);
  });
});
