import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseApo, sameEq } from '../src/eq.js';
import { readDefaults } from '../src/library.js';
import Dx5ii, { buildFrame, decodeBand, decodeBlock, encodeBand, encodeBlock, liveWords, parseFrame } from '../src/drivers/topping-dx5ii.js';
import { flat, SimDx5ii } from './sim-dx5ii.js';

process.env.AMP_EQ_HOME = mkdtempSync(join(tmpdir(), 'amp-eq-'));
const porta = parseApo(readDefaults().find((e) => e.name === 'porta-pro').apo);
const light = parseApo(readDefaults().find((e) => e.name === 'porta-pro-light').apo);
const setup = (options, presets) => { const sim = new SimDx5ii(presets); return { sim, amp: new Dx5ii('sim', options, sim, '2.58') }; };
const names = (sim) => sim.blocks.map((b) => decodeBlock(b).name);
const is = (block, c) => sameEq(decodeBlock(block), { left: c, right: c });

// Expected values come from the tests of topkie/Topping-DX5II-cli, which match real hardware.
test('codec matches the reference vectors', () => {
  assert.equal(buildFrame(0x710c, 2, 0x20).toString('hex'), '2233200101710c000000020000667700');
  assert.deepEqual(parseFrame(Buffer.from('002233200101710c000000020010667700', 'hex')), { total: 1, index: 1, cmd: 0x710c, data: 2 });
  assert.deepEqual(encodeBand({ enabled: true, type: 'LS', freq: 105, gain: 0.6, q: 0.7 }), [0x00060401, 105, 7000]);
  assert.deepEqual(encodeBand({ enabled: true, type: 'PK', freq: 188, gain: -4, q: 0.61 }), [0x00d80101, 188, 6100]);
  assert.equal(decodeBand(0x00d80101, 188, 6100).gain, -4);
  const words = encodeBlock(flat('IER-M7.Harman', -6));
  assert.equal(words.length, 78);
  assert.equal(words[0], 0x2d524549);
  assert.equal(words[3], 0x6e);
  assert.ok(Math.abs(words[5] - 0x01009b95) < 0x4000);
  assert.deepEqual(words.slice(38, 41), [0x100, 632, 7070]);
  assert.equal(decodeBlock(words).left.preamp, -6);
  const live = liveWords(flat('x'));
  assert.equal(live.length, 114);
  assert.deepEqual([live[0][0], live[1], live.at(-1)[0]], [0x9c01, [0x9c02, 1], 0x9b0a]);
});

test('inspects without changing anything', async () => {
  const { sim, amp } = setup({ readOnly: true });
  const before = JSON.stringify(sim.blocks), s = await amp.inspect();
  assert.deepEqual([s.presets, s.activePreset, s.eqEnabled, s.freeSlots, s.temporaryEq], [['Harman', 'Dynamic'], 'Dynamic', true, 8, false]);
  assert.equal(JSON.stringify(sim.blocks), before);
});

test('a new preset is stored and the old one stays active', async () => {
  const { sim, amp } = setup();
  const r = await amp.write('Porta Pro', porta);
  assert.equal(r.activePreset, 'Dynamic');
  assert.equal(sim.active, 1);
  assert.ok(is(sim.blocks[2], porta));
  assert.equal(JSON.parse(readFileSync(r.backup)).presets.length, 2);
});

test('activate switches to the new preset', async () => {
  const { sim, amp } = setup();
  assert.equal((await amp.write('Porta', light, { activate: true })).activePreset, 'Porta');
  assert.equal(sim.active, 2);
});

test('overwriting needs permission and only touches that preset', async () => {
  const { sim, amp } = setup();
  const [first, other] = sim.blocks.map((b) => [...b]);
  await assert.rejects(amp.write('harman', light), /already exists/);
  assert.deepEqual(sim.blocks[0], first);
  await amp.write('harman', light, { overwrite: true });
  assert.ok(is(sim.blocks[0], light));
  assert.deepEqual(sim.blocks[1], other);
  assert.equal(sim.active, 1);
});

test('unsafe writes never reach the amp', async () => {
  const { sim, amp } = setup();
  await assert.rejects(amp.write('Loud', parseApo('Filter 1: ON PK Fc 100 Hz Gain 6 dB Q 1')), /Can clip/);
  await assert.rejects(amp.write('A name that is too long', light), /14 bytes/);
  assert.deepEqual(sim.sent, []);
  const ro = setup({ readOnly: true });
  for (const f of [() => ro.amp.write('x', light), () => ro.amp.select('Harman'), () => ro.amp.setEnabled(false), () => ro.amp.remove('Harman'), () => ro.amp.restore('x'), () => ro.amp.extra('preview', { channel: light })]) {
    await assert.rejects(f, /read-only/);
  }
  assert.deepEqual(ro.sim.sent, []);
});

test('a full amp refuses new presets', async () => {
  const { sim, amp } = setup({}, Array.from({ length: 10 }, (_, i) => flat(`P${i}`)));
  await assert.rejects(amp.write('New', light), /slots are in use/);
  assert.equal(sim.blocks.length, 10);
});

test('an incomplete answer is an error, not a short preset list', async () => {
  const { sim, amp } = setup();
  sim.truncate = 1;
  await assert.rejects(amp.write('Porta', light), /did not answer completely/);
  assert.equal(sim.blocks.length, 2);
});

test('selects, toggles and deletes', async () => {
  const { sim, amp } = setup();
  await amp.select('Harman');
  assert.equal(sim.active, 0);
  await amp.setEnabled(false);
  assert.equal(sim.enabled, false);
  await amp.select('Dynamic');
  assert.equal((await amp.remove('Harman')).activePreset, 'Dynamic');
  assert.deepEqual(names(sim), ['Dynamic']);
  assert.equal(sim.active, 0);
  await assert.rejects(amp.remove('Dynamic'), /only preset/);
});

test('restore puts changed and deleted presets back and keeps newer ones', async () => {
  const { sim, amp } = setup();
  const original = sim.blocks.map((b) => decodeBlock(b)), { file } = await amp.backup();
  await amp.write('Harman', light, { overwrite: true });
  await amp.write('New', light, { activate: true });
  await amp.remove('Dynamic');
  await amp.setEnabled(false);
  const r = await amp.restore(file);
  assert.deepEqual([r.restored, r.failed, r.notInBackup, r.activePreset], [['Harman', 'Dynamic'], [], ['New'], 'Dynamic']);
  for (const p of original) assert.ok(sim.blocks.map(decodeBlock).some((b) => b.name === p.name && sameEq(b, p)));
  assert.equal(sim.enabled, true);
});

test('preview leaves stored presets alone, even if the amp ignores it', async () => {
  const { sim, amp } = setup();
  const before = JSON.stringify(sim.blocks);
  assert.deepEqual(await amp.extra('preview', { channel: porta }), { temporaryEq: true });
  assert.ok(is(sim.scratch, porta));
  assert.deepEqual(await amp.extra('stop-preview'), { temporaryEq: false });
  sim.ignorePreview = true;
  await assert.rejects(amp.extra('preview', { channel: porta }), /did not enter preview/);
  assert.equal(JSON.stringify(sim.blocks), before);
  await assert.rejects(amp.extra('nope'), /has no "nope"/);
});

test('low gain is confirmed by reading it back', async () => {
  const { sim, amp } = setup();
  assert.equal((await amp.inspect()).headphoneGain, 'high');
  sim.ignoreGain = true;
  await assert.rejects(amp.extra('low-gain'), /still on high gain/);
  sim.ignoreGain = false;
  assert.deepEqual(await amp.extra('low-gain'), { headphoneGain: 'low', volumeDb: -40 });
  assert.equal(sim.highGain, 0);
});

test('high gain turns the volume down first, or does nothing', async () => {
  const { sim, amp } = setup();
  sim.highGain = 0;
  sim.ignoreVolume = true;
  await assert.rejects(amp.extra('high-gain'), /volume did not go down/);
  sim.lineMode = 1;
  await assert.rejects(amp.extra('high-gain'), /no adjustable volume/);
  assert.equal(sim.highGain, 0);
  Object.assign(sim, { ignoreVolume: false, lineMode: 0 });
  assert.deepEqual(await amp.extra('high-gain'), { headphoneGain: 'high', volumeDb: -60 });
  assert.equal(sim.volumeAtGain, 120);
  assert.deepEqual(await amp.extra('high-gain'), { headphoneGain: 'high', volumeDb: -60 });
});

test('overwriting during a preview still lands in the stored preset', async () => {
  const { sim, amp } = setup();
  await amp.extra('preview', { channel: porta });
  await amp.write('Dynamic', light, { overwrite: true });
  assert.ok(is(sim.blocks[1], light));
});

test('backups are never overwritten', async () => {
  const { amp } = setup(), dir = join(process.env.AMP_EQ_HOME, 'backups'), n = readdirSync(dir).length;
  await amp.backup();
  assert.equal(readdirSync(dir).length, n + 1);
});

test('reads and sets volume, within limits', async () => {
  const { sim, amp } = setup();
  assert.deepEqual((await amp.inspect()).volume, { db: -40, step: 0.5, min: -99, max: 0, muted: false, limit: -10 });
  assert.equal((await amp.setVolume({ by: 3 })).volumeDb, -37);
  assert.equal((await amp.setVolume({ to: -60.2 })).volumeDb, -60.5); // rounds quieter
  assert.equal(sim.volume, 121);
  sim.volumes = [];
  for (const bad of [{ by: 3.5 }, { to: 0 }, { to: NaN }, { by: Infinity }, { to: -120 }, {}, { to: -50, by: 1 }]) await assert.rejects(amp.setVolume(bad), undefined, JSON.stringify(bad));
  sim.volume = 21;
  await assert.rejects(amp.setVolume({ by: 1 }), /outside -99 to -10/);
  assert.deepEqual(sim.volumes, []);
  sim.volume = 10; // already above the limit: turning down must still work
  assert.equal((await amp.setVolume({ by: -1 })).volumeDb, -6);
  sim.lineMode = 1;
  await assert.rejects(amp.setVolume({ by: -1 }), /no adjustable volume/);
});

test('uses the 1 dB register scale when the amp does', async () => {
  const { sim, amp } = setup();
  Object.assign(sim, { step: 1, volume: 40 });
  assert.equal((await amp.setVolume({ by: -1.5 })).volumeDb, -42);
  assert.equal(sim.volume, 42);
});

test('loudness matching offsets the EQ, in the safe order, without drifting', async () => {
  const { sim, amp } = setup({}, [{ name: 'Light', left: light, right: light }, { name: 'Full', left: porta, right: porta }]);
  sim.active = 0;
  for (let i = 0; i < 3; i++) {
    assert.equal((await amp.select('Full', { matchLoudness: true })).volumeDb, -37);
    assert.equal((await amp.select('Light', { matchLoudness: true })).volumeDb, -40);
  }
  // Raised only after switching to the quieter preset, lowered before leaving it.
  assert.deepEqual(sim.volumes.slice(0, 2), [[74, 1], [80, 1]]);
  assert.equal((await amp.setEnabled(false, { matchLoudness: true })).volumeDb, -43.5);
  assert.equal((await amp.select('Full', { matchLoudness: true })).volumeDb, -43.5); // EQ is off, so nothing to offset
  sim.enabled = true; sim.active = 0; sim.volume = 21;
  await assert.rejects(amp.select('Full', { matchLoudness: true }), /outside/);
  assert.equal(sim.active, 0);
});
