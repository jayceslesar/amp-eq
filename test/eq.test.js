import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkChannel, formatApo, loudnessChange, parseApo, peakBoost, sameEq } from '../src/eq.js';
import { parseIndex } from '../src/autoeq.js';
import { Library, readDefaults } from '../src/library.js';
import Dx5ii from '../src/drivers/topping-dx5ii.js';

const caps = Dx5ii.capabilities;
const both = (c) => ({ left: c, right: c });

test('parses and prints APO text without losing anything', () => {
  const c = parseApo('Preamp: -6.1 dB\nFilter 1: ON LSC Fc 105 Hz Gain +5.5 dB Q 0.70\r\nFilter 2: OFF PK Fc 1 Hz Gain 1 dB Q 1\nFilter 3: ON PK Fc 3000 Hz Gain -2 dB Q 1.41');
  assert.deepEqual(c.bands.map((b) => [b.type, b.freq, b.gain, b.q]), [['LS', 105, 5.5, 0.7], ['PK', 3000, -2, 1.41]]);
  assert.ok(sameEq(both(c), both(parseApo(formatApo(c)))));
});

test('refuses text it cannot represent', () => {
  for (const bad of ['', 'Preamp: -1 dB', 'Filter 1: ON BP Fc 100 Hz Gain 1 dB Q 1', 'Filter 1: ON PK Fc 100 Hz Gain 1 dB', 'Device: x\nFilter 1: ON PK Fc 100 Hz Gain 1 dB Q 1']) {
    assert.throws(() => parseApo(bad), undefined, bad);
  }
});

test('peak boost matches known filters', () => {
  const peak = (s) => peakBoost(parseApo(s)).db;
  assert.ok(Math.abs(peak('Filter 1: ON PK Fc 1000 Hz Gain 6 dB Q 1') - 6) < 0.01);
  assert.ok(Math.abs(peak('Filter 1: ON LSC Fc 1000 Hz Gain 6 dB Q 0.7') - 6) < 0.1);
  assert.ok(Math.abs(peak('Filter 1: ON HSC Fc 1000 Hz Gain 6 dB Q 0.7') - 6) < 0.1);
  assert.ok(peak('Filter 1: ON PK Fc 1000 Hz Gain -6 dB Q 1') < 0.01);
  assert.ok(Math.abs(peak('Filter 1: ON PK Fc 1000 Hz Gain 4 dB Q 1\nFilter 2: ON PK Fc 1000 Hz Gain 4 dB Q 1') - 8) < 0.01);
});

test('flags clipping and out of range values', () => {
  const problems = (s) => checkChannel(parseApo(s), caps).problems.join();
  assert.match(problems('Preamp: -2 dB\nFilter 1: ON PK Fc 100 Hz Gain 5 dB Q 1'), /Can clip.*-5\.0 dB/);
  assert.equal(problems('Preamp: -5 dB\nFilter 1: ON PK Fc 100 Hz Gain 5 dB Q 1'), '');
  assert.match(problems('Preamp: -12 dB\nFilter 1: ON PK Fc 100 Hz Gain 15 dB Q 1'), /gain 15/);
  assert.match(problems('Preamp: 3 dB\nFilter 1: ON PK Fc 100 Hz Gain -5 dB Q 1'), /Preamp 3/);
  assert.match(problems('Filter 1: ON PK Fc 100 Hz Gain -1 dB Q 1\n'.repeat(11)), /11 filters/);
});

test('every built-in EQ is safe and labelled', () => {
  const all = readDefaults();
  assert.equal(all.length, 3);
  for (const e of all) {
    assert.deepEqual(checkChannel(parseApo(e.apo), caps).problems, [], e.name);
    assert.ok(e.headphones && e.source, e.name);
  }
});

test('library saves, protects, shadows defaults and forgets', () => {
  const l = new Library(':memory:'), apo = 'Preamp: 0 dB\nFilter 1: ON PK Fc 100 Hz Gain -1 dB Q 1';
  assert.ok(l.get('porta-pro').builtIn);
  l.save({ name: 'Porta-Pro', apo });
  assert.equal(l.get('porta-pro').apo, apo);
  assert.equal(l.list().length, 3);
  assert.throws(() => l.save({ name: 'porta-pro', apo }), /already saved/);
  assert.throws(() => l.save({ name: 'bad', apo: 'nope' }));
  l.remove('porta-pro');
  assert.ok(l.get('porta-pro').builtIn);
  l.close();
});

test('reads the AutoEq index', () => {
  assert.deepEqual(parseIndex('# Index\n- [Koss Porta Pro (Yaxi earpads)](./x/over-ear/Koss%20Porta%20Pro%20(Yaxi%20earpads)) by oratory1990\n'),
    [{ name: 'Koss Porta Pro (Yaxi earpads)', path: 'x/over-ear/Koss%20Porta%20Pro%20(Yaxi%20earpads)', source: 'oratory1990' }]);
});

test('loudness change', () => {
  const change = (s) => loudnessChange(both(parseApo(s)));
  assert.ok(Math.abs(change('Preamp: -6 dB\nFilter 1: ON PK Fc 1000 Hz Gain 0 dB Q 1') + 6) < 1e-9);
  // The same boost counts for less in the deep bass than in the upper mids.
  assert.ok(change('Filter 1: ON PK Fc 30 Hz Gain 6 dB Q 1') < 0.5);
  assert.ok(change('Filter 1: ON PK Fc 2000 Hz Gain 6 dB Q 1') > 1);
});
