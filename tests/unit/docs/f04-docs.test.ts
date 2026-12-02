import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';

const read = (f: string) => readFile(new URL(`../../../${f}`, import.meta.url), 'utf8');
const READMES = ['README.md', 'README.zh.md', 'README.en.md'];

// f0.4 (Wei 2026-11-02): 0.3.3–0.3.6 were never tagged; they ship together as one release.
describe('f04 release history', () => {
  it('no README still displays the f0.3 or f0.4 series badge', async () => {
    for (const f of READMES) {
      const md = await read(f);
      expect(md, f).not.toMatch(/badge\/version-f0\.4/);
      expect(md, f).not.toMatch(/badge\/version-f0\.3/);
    }
  });

  it('preserves the published release sequence and keeps 0.3.3–0.3.6 in f0.4', async () => {
    const md = await read('CHANGELOG.md');
    const headers = md.split('\n').filter((l) => l.startsWith('## '));
    const start = headers.findIndex((line) => line.startsWith('## f0.6 '));
    expect(start).toBeGreaterThanOrEqual(0);
    expect(headers.slice(start, start + 8)).toEqual([
      '## f0.6 — 2026-11-19（package 0.6.0）',
      '## f0.5++ — 2026-11-18(package 0.5.2)',
      '## f0.5+ — 2026-11-10（package 0.5.1）',
      '## f0.5 — 2026-11-06（package 0.5.0）',
      '## f0.4++ — 2026-11-04（package 0.4.2）',
      '## f0.4+ — 2026-11-02（package 0.4.1）',
      '## f0.4 — 2026-11-02（package 0.4.0）',
      expect.stringMatching(/^## f0\.3\+ — 2026-10-31/),
    ]);
    for (const v of ['f0.3.3', 'f0.3.4', 'f0.3.5', 'f0.3.6']) expect(md).not.toContain(`## ${v} `);
    expect(md).not.toContain('tag 未打');
    expect(md).not.toContain('未发布');
  });

  it('f04 the f0.4 section names every merged change', async () => {
    const md = await read('CHANGELOG.md');
    const section = md.slice(md.indexOf('## f0.4 '), md.indexOf('## f0.3+ '));
    for (const s of [
      'aiduPARK', // logo rule
      '/api/combos', '预热', // combos only + background refresh + prewarm
      'atMs', 'sinceMsgMs', // ms latency logs
      'settings.json', '1M', // window follows settings.json
      '有效生成时间', '/status', // TPS
      '群聊', 'showToolCallsInGroups', '真 @', // group cards
      '☤aiduCATing…', '表情', '面板', // placeholder card, no reaction, panel on first output
      '各自一张卡', '撤回', // queued cards, recalled placeholders
      '--profile claude', '--profile xiaohou', // two-profile setup
    ]) expect(section, s).toContain(s);
  });

  it('f04 READMEs: f0.4+ changelog summary, then f0.4, then f0.3+', async () => {
    for (const f of READMES) {
      const md = await read(f);
      const h = f === 'README.en.md' ? '## Changelog (f0.6)' : '## 更新日志(f0.6)';
      const i = md.indexOf(h);
      expect(i, f).toBeGreaterThan(0);
      const j = md.indexOf('### f0.4\n', i);
      expect(j, f).toBeGreaterThan(i);
      expect(md.indexOf('### f0.3+', j), f).toBeGreaterThan(j);
    }
  });
});
