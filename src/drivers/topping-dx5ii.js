// Topping DX5 II over its vendor HID interface.
// Protocol ported from topkie/Topping-DX5II-cli (MIT, see NOTICE), which verified it on firmware 2.58.
import { Amp } from '../amp.js';
import { AmpError } from '../eq.js';

const VID = 0x152a, PID = 0x8750, INTERFACE = 2, MIN_FIRMWARE = 0x0239;
const READ = 0x10, WRITE = 0x20;
export const CMD = {
  UPLOAD: 0x1120, BLOCK: 0x1106, DELETE: 0x110a, DOWNLOAD: 0x110b, SWITCH: 0x110e, CURRENT: 0x1206,
  SETTINGS: 0x710c, VOLUME: 0x7102, GAIN: 0x7117, PEQ_STATE: 0x7132, PREVIEW: 0x7137,
};
const LIVE_PREAMP = [0x9c01, 0x9c02, 0x9c03, 0x9c04];
// Everything this driver may ever send. Factory reset (0x710B) and firmware mode (0x712E) are left out on purpose.
const ALLOWED = new Set([CMD.UPLOAD, CMD.DELETE, CMD.DOWNLOAD, CMD.SWITCH, CMD.SETTINGS, CMD.VOLUME, CMD.GAIN, CMD.PEQ_STATE, CMD.PREVIEW, ...LIVE_PREAMP]);
const isLiveBand = (cmd) => cmd >= 0x9101 && cmd <= 0x9b0a && (cmd & 0xff) >= 1 && (cmd & 0xff) <= 10;

const BANDS = 11, BLOCK_WORDS = 78, UPLOAD_WORDS = 74, UNITY = 0x02000000;
const TYPES = { PK: 1, LP: 2, HP: 3, LS: 4, HS: 5 };
const TYPE_NAMES = Object.fromEntries(Object.entries(TYPES).map(([k, v]) => [v, k]));
const SPARE = { enabled: false, type: 'PK', freq: 632, gain: 0, q: 0.707 };
/** Turned down before switching to high gain, so the jump can't be loud. */
const GAIN_DROP = 20;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Codec

export function buildFrame(cmd, data = 0, protocol = READ, total = 1, cur = 1) {
  const f = Buffer.alloc(16);
  f.set([0x22, 0x33, protocol, total, cur]);
  f.writeUInt16BE(cmd, 5);
  f.writeUInt32BE(data >>> 0, 7);
  f.set([0x66, 0x77], 13);
  return f;
}

export function parseFrame(buf) {
  for (const o of [0, 1]) {
    if (buf.length >= o + 15 && buf[o] === 0x22 && buf[o + 1] === 0x33 && buf[o + 13] === 0x66 && buf[o + 14] === 0x77) {
      return { total: buf[o + 3], index: buf[o + 4], cmd: buf.readUInt16BE(o + 5), data: buf.readUInt32BE(o + 7) };
    }
  }
  return null;
}

const encodePreamp = (db) => Math.round(UNITY * 10 ** (db / 20));
const decodePreamp = (word) => (word ? Math.round(200 * Math.log10(word / UNITY)) / 10 : 0);
const typeId = (t) => TYPES[t] ?? Number(/^type(\d+)$/.exec(t)?.[1] ?? NaN);

export function encodeBand(b) {
  const id = typeId(b.type), gain = Math.round(b.gain * 10);
  if (!Number.isInteger(id) || gain < -128 || gain > 127) throw new AmpError(`Can't encode band ${JSON.stringify(b)}`);
  return [((gain & 0xff) << 16) | (id << 8) | (b.enabled ? 1 : 0), Math.round(b.freq), Math.round(b.q * 10000)];
}

export function decodeBand(packed, freq, q) {
  const id = (packed >> 8) & 0xff;
  return { enabled: Boolean(packed & 0xff), type: TYPE_NAMES[id] ?? `type${id}`, freq, gain: (((packed >> 16) & 0xff) << 24 >> 24) / 10, q: q / 10000 };
}

const pad = (bands) => {
  if (bands.length > BANDS) throw new AmpError(`Too many bands: ${bands.length}`);
  return [...bands, ...Array(BANDS - bands.length).fill(SPARE)];
};

export function encodeBlock({ name, left, right }) {
  const raw = Buffer.alloc(16);
  raw.write(name, 'utf8');
  const words = [0, 4, 8, 12].map((i) => raw.readUInt32LE(i));
  for (const c of [left, right]) words.push(c.enabled ? 1 : 0, encodePreamp(c.preamp));
  for (const c of [left, right]) words.push(...pad(c.bands).flatMap(encodeBand));
  return [...words, 0, 0, 0, 0];
}

export function decodeBlock(w) {
  const raw = Buffer.alloc(16);
  w.slice(0, 4).forEach((v, i) => raw.writeUInt32LE(v, i * 4));
  const end = raw.indexOf(0);
  const channel = (n) => ({
    enabled: Boolean(w[4 + n * 2]), preamp: decodePreamp(w[5 + n * 2]),
    bands: Array.from({ length: BANDS }, (_, i) => decodeBand(...w.slice(8 + (n * BANDS + i) * 3, 11 + (n * BANDS + i) * 3))),
  });
  return { name: raw.subarray(0, end < 0 ? 16 : end).toString('utf8').trim(), left: channel(0), right: channel(1) };
}

/** The 114 writes that fill the filter set being played: the active preset, or the scratch set during a preview. */
export function liveWords({ left, right }) {
  const l = pad(left.bands), r = pad(right.bands);
  const words = [left, right].flatMap((c, n) => [[LIVE_PREAMP[n * 2], encodePreamp(c.preamp)], [LIVE_PREAMP[n * 2 + 1], c.enabled ? 1 : 0]]);
  for (let i = 0; i < BANDS; i++) {
    const base = 0x9000 | ((i + 1) << 8);
    [l[i], r[i]].forEach((b, n) => [typeId(b.type), Math.round(b.freq), Math.round(b.gain * 10) >>> 0, Math.round(b.q * 10000), b.enabled ? 1 : 0]
      .forEach((v, k) => words.push([base | (n * 5 + k + 1), v])));
  }
  return words;
}

/** Volume from the 52 settings words. The register counts steps of attenuation, so 0 is the loudest. */
export function decodeVolume(words) {
  const [raw, muted, lineMode, stepMode] = [words[9], words[10], words[19], words[32]];
  const step = [0.5, 1][stepMode];
  if (lineMode !== 0 || !step || raw * step > 99) return null; // 1 = fixed-level "DAC" output
  return { db: raw ? -raw * step : 0, step, min: -99, max: 0, muted: muted === 1 };
}

const firmwareText = (bcd) => (bcd ? `${(bcd >> 8).toString(16)}.${(bcd & 0xff).toString(16).padStart(2, '0')}` : null);

// Driver

export default class ToppingDx5ii extends Amp {
  static key = 'topping-dx5ii';
  static label = 'Topping DX5 II';
  static capabilities = {
    bands: 10, slots: 10, nameBytes: 14, types: ['PK', 'LS', 'HS', 'LP', 'HP'],
    freq: [20, 20000], gain: [-12, 12], q: [0.1, 15], preamp: [-12, 0],
    extras: {
      'preview': { writes: true, description: 'Play an EQ temporarily without storing it. Args: channel (parsed EQ)' },
      'stop-preview': { writes: true, description: 'Go back to the stored preset' },
      'low-gain': { writes: true, description: 'Set the headphone output to low gain, for sensitive earphones' },
      'high-gain': { writes: true, description: `Set the headphone output to high gain, which is louder. Turns the volume down ${GAIN_DROP} dB first. Only when the user asked for it and has no sensitive earphones plugged in` },
    },
  };

  static async #devices() {
    const { default: HID } = await import('node-hid');
    return { HID, list: (await HID.devicesAsync(VID, PID)).filter((d) => d.interface === INTERFACE) };
  }

  static async detect() {
    return (await this.#devices()).list.map((d) => {
      const supported = d.release >= MIN_FIRMWARE;
      return {
        interface: this.key, channel: d.path, product: d.product || this.label, firmware: firmwareText(d.release), supported,
        note: supported ? null : `Firmware ${firmwareText(d.release)} is too old. Update to ${firmwareText(MIN_FIRMWARE)} or newer; the protocol was verified on 2.58`,
      };
    });
  }

  static async open(channel, options) {
    const { HID, list } = await this.#devices();
    const d = channel ? list.find((x) => x.path === channel) : list[0];
    if (!d) throw new AmpError('No DX5 II found. Check that it is on and connected by USB');
    if (!(d.release >= MIN_FIRMWARE)) throw new AmpError(`Firmware ${firmwareText(d.release)} is too old. Update to ${firmwareText(MIN_FIRMWARE)} or newer first`);
    return new ToppingDx5ii(d.path, options, await HID.HIDAsync.open(d.path), firmwareText(d.release));
  }

  /** transport: { write(bytes), read(ms) -> Buffer|undefined, close() } */
  constructor(channel, options, transport, firmware) {
    super(channel, options);
    this.hid = transport;
    this.firmware = firmware;
  }

  async close() { await this.hid.close(); }

  async #send(cmd, data = 0, protocol = READ, total = 1, cur = 1) {
    if (!ALLOWED.has(cmd) && !isLiveBand(cmd)) throw new AmpError(`Refusing to send command 0x${cmd.toString(16)}`);
    await this.hid.write([0, ...buildFrame(cmd, data, protocol, total, cur)]);
  }

  /** Send in small batches: the amp drops commands that arrive too fast. */
  async #sendAll(frames) {
    for (const [i, f] of frames.entries()) {
      await this.#send(...f);
      if (i % 10 === 9) await sleep(20);
    }
    await sleep(150);
  }

  /**
   * Collect whole multi-frame replies. want: { "cmd:total": runs }. Returns { runs, frames }.
   * Throws when a reply is missing or cut short, so partial data is never treated as the amp's state.
   */
  async #request(frame, want, { settle = 0, onRun } = {}) {
    for (let i = 0; i < 300 && await this.hid.read(1); i++); // drop replies left over from earlier commands
    await this.#send(...frame);
    const runs = Object.fromEntries(Object.keys(want).map((k) => [k, []]));
    const partial = {}, frames = [];
    const done = () => Object.entries(want).every(([k, n]) => runs[k].length >= n);
    let deadline = Date.now() + 2500, settling = false;
    while (Date.now() < deadline) {
      const buf = await this.hid.read(20);
      const f = buf && parseFrame(Buffer.from(buf));
      if (f) {
        frames.push(f);
        const k = `${f.cmd}:${f.total}`;
        if (runs[k] && runs[k].length < want[k]) {
          let p = partial[k];
          if (!p && f.index <= 1) p = partial[k] = { base: f.index, words: [] };
          if (p && f.index - p.base === p.words.length) p.words.push(f.data); else delete partial[k];
          if (p?.words.length === f.total) { delete partial[k]; runs[k].push(p.words); onRun?.(k, p.words); }
        }
      }
      if (!settling && done()) { settling = true; deadline = Date.now() + settle; }
    }
    if (!done()) throw new AmpError('The DX5 II did not answer completely. Close Topping Tune or any Topping Home tab and try again');
    return { runs, frames };
  }

  async #preview() {
    const { runs } = await this.#request([CMD.PREVIEW], { [`${CMD.PREVIEW}:3`]: 1 });
    const meta = runs[`${CMD.PREVIEW}:3`][0][0];
    return { active: Boolean(meta >>> 24), local: (meta >> 8) & 0xff };
  }

  async #writePreviewMeta(words) {
    await this.#sendAll(words.map((w, i) => [CMD.PREVIEW, w, WRITE, 3, i]));
  }

  async #leavePreview() {
    const p = await this.#preview();
    if (p.active) await this.#writePreviewMeta([(p.local & 0xff) << 8, 0, 0]);
  }

  async _read() {
    // The amp only uploads its presets after a settings read. The EQ switch trails that reply as its own frame.
    const settings = await this.#request([CMD.SETTINGS], { [`${CMD.SETTINGS}:52`]: 1, [`${CMD.PEQ_STATE}:1`]: 1 }, { settle: 60 });
    const words = settings.runs[`${CMD.SETTINGS}:52`][0];
    const volume = decodeVolume(words);
    const enabled = settings.frames.findLast((f) => f.cmd === CMD.PEQ_STATE).data !== 0;
    const header = `${CMD.BLOCK}:2`, block = `${CMD.BLOCK}:${BLOCK_WORDS}`, current = `${CMD.CURRENT}:1`;
    const want = { [header]: 1, [block]: 1, [current]: 1 };
    const { runs } = await this.#request([CMD.UPLOAD, 1, WRITE], want, {
      onRun: (k, w) => { if (k === header) { if (w[0] < 1 || w[0] > 16) throw new AmpError(`Unexpected preset count ${w[0]}`); want[block] = w[0]; } },
    });
    const preview = await this.#preview();
    return {
      enabled, active: runs[current][0][0], temporary: preview.active, volume,
      presets: runs[block].map((w, index) => ({ index, ...decodeBlock(w) })),
      details: { firmware: this.firmware, headphoneGain: words[13] ? 'high' : 'low' },
    };
  }

  async _create(preset) {
    const words = encodeBlock(preset).slice(0, UPLOAD_WORDS);
    await this.#sendAll(words.map((w, i) => [CMD.DOWNLOAD, w, WRITE, words.length, i]));
  }

  // Live writes land in whichever preset is playing, so switch to the target first. Amp.write() switches back.
  async _overwrite(index, preset) {
    await this.#leavePreview();
    await this._select(index);
    const { active, temporary } = await this._read();
    if (active !== index || temporary) throw new AmpError('Could not switch to the preset being replaced, so nothing was written');
    await this.#sendAll(liveWords(preset).map(([c, v]) => [c, v, WRITE]));
  }

  async _select(index) {
    await this.#send(CMD.SWITCH, index, WRITE);
    await sleep(250);
  }

  async _setEnabled(on) {
    await this.#send(CMD.PEQ_STATE, on ? 1 : 0, WRITE);
    await sleep(100);
  }

  async _setVolume(db, { step }) {
    const raw = -db / step;
    // 0 is full volume, so never send anything that isn't exactly the value asked for.
    if (!Number.isInteger(raw) || raw < 0 || raw * step > 99) throw new AmpError(`Can't set the volume to ${db} dB`);
    await this.#send(CMD.VOLUME, raw, WRITE);
    await sleep(100);
  }

  async _delete(index, next) {
    await this.#send(CMD.DELETE, index, WRITE);
    await sleep(200);
    await this._select(next);
  }

  async #setGain(want) {
    const before = await this._read();
    if (before.details.headphoneGain !== want) {
      if (want === 'high') {
        const v = before.volume;
        if (!v) throw new AmpError('The amp has no adjustable volume right now, so high gain could be too loud');
        const target = Math.max(v.min, v.db - GAIN_DROP);
        await this._setVolume(target, v);
        if ((await this._read()).volume?.db !== target) throw new AmpError('The volume did not go down, so the gain was not changed');
      }
      await this.#send(CMD.GAIN, want === 'high' ? 1 : 0, WRITE);
      await sleep(150);
    }
    const { details, volume } = await this._read();
    if (details.headphoneGain !== want) throw new AmpError(`The amp is still on ${details.headphoneGain} gain`);
    return { headphoneGain: want, volumeDb: volume?.db ?? null };
  }

  async _extra(name, { channel }) {
    if (name === 'low-gain' || name === 'high-gain') return this.#setGain(name === 'high-gain' ? 'high' : 'low');
    if (name === 'stop-preview') {
      await this.#leavePreview();
    } else {
      if (!channel) throw new AmpError('preview needs an EQ');
      const { problems } = this.check(channel);
      if (problems.length) throw new AmpError(`Not previewed. ${problems.join('; ')}`);
      const { active } = await this._read();
      const meta = [(1 << 24) | (2 << 16) | (active << 8), 0x616d7065, 1]; // source 2 = "audition"; the hashes are only labels
      await this.#writePreviewMeta(meta);
      // Without a confirmed preview these writes would overwrite the stored preset.
      if (!(await this.#preview()).active) throw new AmpError('The amp did not enter preview mode, so nothing was written');
      await this.#sendAll(liveWords({ left: channel, right: channel }).map(([c, v]) => [c, v, WRITE]));
      await this.#writePreviewMeta(meta);
    }
    return { temporaryEq: (await this.#preview()).active };
  }
}
