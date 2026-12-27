import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loudnessChange, parseApo, peakBoost } from '../src/eq.js';
import { readDefaults } from '../src/library.js';
import { formatRockbox } from '../src/rockbox.js';

const stereo = (c) => ({ left: c, right: c });
/** Reads a preset the way Rockbox's settings loader does: cutoff, Q x10, gain x10. */
function load(cfg) {
  const v = Object.fromEntries(cfg.trim().split('\n').map((l) => l.split(': ')));
  const bands = Object.entries(v).filter(([k]) => k.endsWith('filter') || /filter \d$/.test(k)).map(([k, s]) => {
    const [freq, q, gain] = s.split(', ').map((n) => { assert.match(n, /^-?\d+$/); return Number(n); });
    return { enabled: gain !== 0, type: k.includes('low') ? 'LS' : k.includes('high') ? 'HS' : 'PK', freq, q: q / 10, gain: gain / 10 };
  });
  assert.equal(bands.length, 10);
  return { enabled: v['eq enabled'] === 'on', preamp: -v['eq precut'] / 10, bands };
}

test('writes the exact preset, clearing unused filters', () => {
  const cfg = formatRockbox(parseApo('Preamp: -3.5 dB\nFilter 1: ON PK Fc 150 Hz Gain -3.0 dB Q 0.70\nFilter 2: ON HSC Fc 7000 Hz Gain 3.0 dB Q 0.70'));
  assert.equal(cfg, `eq enabled: on
eq precut: 35
eq low shelf filter: 32, 7, 0
eq peak filter 1: 150, 7, -30
eq peak filter 2: 125, 10, 0
eq peak filter 3: 250, 10, 0
eq peak filter 4: 500, 10, 0
eq peak filter 5: 1000, 10, 0
eq peak filter 6: 2000, 10, 0
eq peak filter 7: 4000, 10, 0
eq peak filter 8: 8000, 10, 0
eq high shelf filter: 7000, 7, 30
`);
});

test('every built-in EQ sounds the same after the trip', () => {
  for (const d of readDefaults()) {
    const before = parseApo(d.apo), after = load(formatRockbox(before));
    assert.ok(Math.abs(loudnessChange(stereo(before)) - loudnessChange(stereo(after))) < 0.1, d.name);
    assert.ok(Math.abs(peakBoost(before).db - peakBoost(after).db) < 0.2, d.name);
  }
});

test('refuses what Rockbox cannot do', () => {
  const f = (s) => () => formatRockbox(parseApo(s));
  assert.throws(f('Filter 1: ON HP Fc 30 Hz'), /type HP is not supported/);
  assert.throws(f('Filter 1: ON LSC Fc 80 Hz Gain -2 dB Q 0.7\nFilter 2: ON LSC Fc 90 Hz Gain -2 dB Q 0.7'), /2 low shelf filters/);
  assert.throws(f('Filter 1: ON PK Fc 80 Hz Gain -2 dB Q 9'), /outside 0.1 to 6.4/);
  assert.throws(f('Preamp: 0 dB\nFilter 1: ON PK Fc 80 Hz Gain 5 dB Q 1'), /Can clip/);
});
