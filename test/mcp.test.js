import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const env = { ...process.env, AMP_EQ_HOME: mkdtempSync(join(tmpdir(), 'amp-eq-')), AMP_EQ_INTERFACE: 'virtual' };

test('a real MCP client can go from saved EQ to playing it and back', async () => {
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [cli, 'mcp'], env }));
  const call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    let body = r.content[0].text;
    try { body = JSON.parse(body); } catch { /* plain text */ }
    return { error: Boolean(r.isError), body };
  };
  try {
    assert.equal((await client.listTools()).tools.length, 16);
    const { body: backup } = await call('backup_amp');
    assert.equal((await call('write_preset', { preset: 'Porta Pro', saved: 'porta-pro-light', activate: true })).body.activePreset, 'Porta Pro');
    assert.match((await call('get_preset', { preset: 'porta pro' })).body.left, /PK Fc 150 Hz Gain -3\.0/);
    const again = await call('write_preset', { preset: 'Porta Pro', saved: 'porta-pro' });
    assert.ok(again.error && /already exists/.test(again.body));
    assert.ok((await call('write_preset', { preset: 'x' })).error);
    await Promise.all([call('set_eq_enabled', { enabled: true }), call('select_preset', { preset: 'Flat' }), call('select_preset', { preset: 'Porta Pro' })]);
    const now = (await call('inspect_amp')).body;
    assert.deepEqual([now.eqEnabled, now.activePreset], [true, 'Porta Pro']);
    assert.equal((await call('set_volume', { by: 1 })).body.volumeDb, -39);
    assert.ok((await call('set_volume', { to: 0 })).error);
    assert.equal((await call('select_preset', { preset: 'Flat', matchLoudness: true })).body.volumeDb, -42.5);
    assert.equal((await call('restore_amp', { file: backup.file })).body.activePreset, 'Flat');
    assert.equal((await call('save_eq', { name: 'mine', saved: 'porta-pro' })).body.headphones, 'Koss Porta Pro');
    assert.equal((await call('list_saved_eqs')).body.length, 4);
  } finally { await client.close(); }
});

test('CLI works and fails with a clear message', async () => {
  const run = (...a) => promisify(execFile)(process.execPath, [cli, ...a], { env });
  assert.match((await run('--help')).stdout, /amp-eq <command>/);
  assert.equal(JSON.parse((await run('inspect')).stdout).activePreset, 'Flat');
  assert.equal(JSON.parse((await run('check', '--saved', 'porta-pro')).stdout).ok, true);
  assert.equal(JSON.parse((await run('check', '--saved', 'porta-pro', '-i', 'topping-dx5ii')).stdout).ok, true); // no amp needed
  await assert.rejects(run('--read-only', 'off'), (e) => e.code === 1 && /read-only/.test(e.stderr));
  assert.equal(JSON.parse((await run('volume', '--to=-41.5')).stdout).volumeDb, -41.5);
  await assert.rejects(run('volume', '--to='), /not a number/);
  await assert.rejects(run('-i', 'nope', 'inspect'), /Unknown interface/);
});
