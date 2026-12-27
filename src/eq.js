// The EQ model every driver shares, plus the Equalizer APO text format.
//
// Preset: { name, left: Channel, right: Channel }
// Channel: { enabled, preamp, bands: Band[] }
// Band: { enabled, type, freq, gain, q }    type: PK LS HS LP HP

export class AmpError extends Error {}

const KINDS = { PK: 'PK', PEQ: 'PK', LS: 'LS', LSC: 'LS', HS: 'HS', HSC: 'HS', LP: 'LP', LPQ: 'LP', HP: 'HP', HPQ: 'HP' };
const NUM = '([+-]?\\d+(?:\\.\\d+)?)';

/** Parse Equalizer APO / AutoEq text into one channel. Throws instead of skipping what it can't represent. */
export function parseApo(text) {
  const bands = [];
  let preamp = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const pre = line.match(new RegExp(`^Preamp\\s*:\\s*${NUM}\\s*dB$`, 'i'));
    if (pre) {
      if (preamp !== null) throw new AmpError('More than one Preamp line');
      preamp = Number(pre[1]);
      continue;
    }
    if (!/^Filter\b/i.test(line)) throw new AmpError(`Unsupported line: "${line}"`);
    const head = line.match(/^Filter\s*\d*\s*:\s*(ON|OFF)\s+([A-Z]+)\s+Fc\b/i);
    const type = head && KINDS[head[2].toUpperCase()];
    if (!type) throw new AmpError(`Unsupported filter: "${line}"`);
    const get = (label) => line.match(new RegExp(`\\b${label}\\s+${NUM}(?=\\s|$)`, 'i'))?.[1];
    const freq = get('Fc'), gain = get('Gain'), q = get('Q');
    const pass = type === 'LP' || type === 'HP';
    if (freq === undefined || (!pass && (gain === undefined || q === undefined))) {
      throw new AmpError(`Filter needs Fc, Gain and Q: "${line}"`);
    }
    if (head[1].toUpperCase() === 'OFF') continue;
    bands.push({ enabled: true, type, freq: Number(freq), gain: Number(gain ?? 0), q: Number(q ?? 0.7071) });
  }
  if (!bands.length) throw new AmpError('No active filters found');
  return { enabled: true, preamp: preamp ?? 0, bands };
}

export function formatApo(channel) {
  const kind = { LS: 'LSC', HS: 'HSC' };
  return [`Preamp: ${channel.preamp.toFixed(1)} dB`,
    ...channel.bands.filter((b) => b.enabled).map((b, i) =>
      `Filter ${i + 1}: ON ${kind[b.type] ?? b.type} Fc ${b.freq} Hz Gain ${b.gain.toFixed(1)} dB Q ${b.q.toFixed(3)}`),
  ].join('\n');
}

/** Gain in dB of one band at f, using the RBJ cookbook biquads. */
function bandDb(b, f, fs) {
  const w0 = 2 * Math.PI * b.freq / fs, c = Math.cos(w0), al = Math.sin(w0) / (2 * b.q);
  const A = 10 ** (b.gain / 40), r = 2 * Math.sqrt(A) * al;
  let n, d;
  switch (b.type) {
    case 'PK': n = [1 + al * A, -2 * c, 1 - al * A]; d = [1 + al / A, -2 * c, 1 - al / A]; break;
    case 'LS':
      n = [A * (A + 1 - (A - 1) * c + r), 2 * A * (A - 1 - (A + 1) * c), A * (A + 1 - (A - 1) * c - r)];
      d = [A + 1 + (A - 1) * c + r, -2 * (A - 1 + (A + 1) * c), A + 1 + (A - 1) * c - r]; break;
    case 'HS':
      n = [A * (A + 1 + (A - 1) * c + r), -2 * A * (A - 1 + (A + 1) * c), A * (A + 1 + (A - 1) * c - r)];
      d = [A + 1 - (A - 1) * c + r, 2 * (A - 1 - (A + 1) * c), A + 1 - (A - 1) * c - r]; break;
    case 'LP': n = [(1 - c) / 2, 1 - c, (1 - c) / 2]; d = [1 + al, -2 * c, 1 - al]; break;
    case 'HP': n = [(1 + c) / 2, -(1 + c), (1 + c) / 2]; d = [1 + al, -2 * c, 1 - al]; break;
    default: throw new AmpError(`Unknown band type ${b.type}`);
  }
  const w = 2 * Math.PI * f / fs;
  const mag2 = ([x, y, z]) => (x + y * Math.cos(w) + z * Math.cos(2 * w)) ** 2 + (y * Math.sin(w) + z * Math.sin(2 * w)) ** 2;
  return 10 * Math.log10(mag2(n) / mag2(d));
}

/** Highest combined boost of the bands, before preamp. */
export function peakBoost(channel, fs = 48000) {
  const on = channel.bands.filter((b) => b.enabled);
  let peak = 0, at = null;
  const check = (f) => {
    const db = on.reduce((sum, b) => sum + bandDb(b, f, fs), 0);
    if (db > peak) { peak = db; at = f; }
  };
  for (let i = 0; i <= 2000; i++) check(20 * 1000 ** (i / 2000));
  on.forEach((b) => check(b.freq));
  return { db: peak, freq: at && Math.round(at) };
}

/** ITU-R BS.1770 K-weighting at 48 kHz: how much each frequency counts towards perceived loudness. */
function kWeight(f) {
  const w = 2 * Math.PI * f / 48000;
  const mag2 = ([x, y, z]) => (x + y * Math.cos(w) + z * Math.cos(2 * w)) ** 2 + (y * Math.sin(w) + z * Math.sin(2 * w)) ** 2;
  return mag2([1.53512485958697, -2.69169618940638, 1.19839281085285]) / mag2([1, -1.69065929318241, 0.73248077421585]) *
    mag2([1, -2, 1]) / mag2([1, -1.99004745483398, 0.99007225036621]);
}

/**
 * How much an EQ changes loudness, in dB, preamp included. Assumes pink noise, falling by `tilt`
 * dB per octave more above 1 kHz because music has less treble than pink noise does.
 */
export function loudnessChange({ left, right }, tilt = 1.5) {
  const change = (c) => {
    if (!c.enabled) return 1;
    const on = c.bands.filter((b) => b.enabled);
    let sum = 0, total = 0;
    for (let i = 0; i <= 600; i++) {
      const f = 20 * 1000 ** (i / 600), w = kWeight(f) * 10 ** (-tilt * Math.max(0, Math.log2(f / 1000)) / 10);
      sum += w * 10 ** ((c.preamp + on.reduce((db, b) => db + bandDb(b, f, 48000), 0)) / 10);
      total += w;
    }
    return sum / total;
  };
  return 10 * Math.log10((change(left) + change(right)) / 2);
}

const HEADROOM_TOLERANCE = 0.2;

/** Problems that make a channel unsafe or impossible to write to an amp with these capabilities. */
export function checkChannel(ch, caps) {
  const problems = [];
  const range = (what, v, [lo, hi]) => { if (!(v >= lo && v <= hi)) problems.push(`${what} ${v} is outside ${lo} to ${hi}`); };
  if (ch.bands.length > caps.bands) problems.push(`${ch.bands.length} filters, but the amp has ${caps.bands} bands`);
  range('Preamp', ch.preamp, caps.preamp);
  ch.bands.forEach((b, i) => {
    if (!caps.types.includes(b.type)) problems.push(`Filter ${i + 1}: type ${b.type} is not supported`);
    range(`Filter ${i + 1}: frequency`, b.freq, caps.freq);
    range(`Filter ${i + 1}: gain`, b.gain, caps.gain);
    range(`Filter ${i + 1}: Q`, b.q, caps.q);
  });
  if (problems.length) return { problems, peak: null };
  const peak = peakBoost(ch);
  if (peak.db + ch.preamp > HEADROOM_TOLERANCE) {
    problems.push(`Can clip: boosts reach +${peak.db.toFixed(1)} dB near ${peak.freq} Hz but the preamp is ${ch.preamp} dB. Use ${(-Math.ceil(peak.db * 10) / 10).toFixed(1)} dB or lower`);
  }
  return { problems, peak };
}

/** Same EQ? Values compared at the resolution amps store. Disabled bands don't matter. */
export function sameEq(a, b) {
  return ['left', 'right'].every((side) => {
    const x = a[side], y = b[side];
    const bx = x.bands.filter((v) => v.enabled), by = y.bands.filter((v) => v.enabled);
    return x.enabled === y.enabled && Math.abs(x.preamp - y.preamp) < 0.11 && bx.length === by.length &&
      bx.every((p, i) => p.type === by[i].type && Math.round(p.freq) === Math.round(by[i].freq) &&
        Math.abs(p.gain - by[i].gain) < 0.051 && Math.abs(p.q - by[i].q) < 0.0006);
  });
}
