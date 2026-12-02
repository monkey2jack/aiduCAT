import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { killProcessTree } from '../../src/platform/kill-tree.js';
import { spawnProcess } from '../../src/platform/spawn.js';

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

it.skipIf(process.platform !== 'win32')('stops a Windows CLI shim and its descendants', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aiduCAT kill tree '));
  const marker = join(dir, 'child.pid');
  const launcher = join(dir, 'mock agent.cmd');
  const parentPath = join(dir, 'parent.mjs');
  const childPath = join(dir, 'child.mjs');
  let launcherPid: number | undefined;
  let childPid: number | undefined;
  try {
    await writeFile(childPath, [
      'import { writeFileSync } from "node:fs";',
      `writeFileSync(${JSON.stringify(marker)}, String(process.pid));`,
      'setInterval(() => {}, 60_000);',
    ].join('\n'));
    await writeFile(parentPath, [
      'import { spawn } from "node:child_process";',
      `const child = spawn(process.execPath, [${JSON.stringify(childPath)}], { stdio: "ignore" });`,
      'child.unref();',
      'setInterval(() => {}, 60_000);',
    ].join('\n'));
    await writeFile(launcher, `@echo off\r\n"${process.execPath}" "%~dp0parent.mjs" %*\r\n`);
    const root = spawnProcess(launcher, [], { cwd: dir, stdio: 'ignore', windowsHide: true });
    await once(root, 'spawn');
    launcherPid = root.pid!;
    await expect.poll(async () => {
      childPid = Number(await readFile(marker, 'utf8').catch(() => ''));
      return childPid;
    }, { timeout: 5_000 }).toBeGreaterThan(0);

    await killProcessTree(launcherPid, 'test');
    await expect.poll(() => isAlive(launcherPid!) || isAlive(childPid!), { timeout: 5_000 }).toBe(false);
  } finally {
    if (launcherPid && isAlive(launcherPid)) await killProcessTree(launcherPid, 'test-cleanup');
    if (childPid && isAlive(childPid)) await killProcessTree(childPid, 'test-cleanup');
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}, 20_000);
