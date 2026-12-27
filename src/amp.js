// Common interface for every amp. Modelled on python-can's BusABC: the public
// methods and safety rules live here, a driver only supplies the primitives.
//
// A driver implements:
//   static key, static label, static capabilities
//   static detect()        -> [{ interface, channel, product, firmware, supported, note }]
//   static open(channel)   -> instance
//   _read()                -> { enabled, active, temporary, presets: [{ index, name, left, right }], volume, details }
//                             volume: { db, step, min, max, muted }, or null if the amp can't set it right now
//   _create(preset), _overwrite(index, preset), _select(index), _setEnabled(on), _delete(index, thenSelect)
//   _setVolume(db, volume) (only if _read() returns a volume)
//   _extra(name, args)     (only if capabilities.extras is not empty)
//   close()
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { AmpError, checkChannel, loudnessChange, sameEq } from './eq.js';

/** Most one call may turn the volume up, so a mistake can't be painfully loud. */
const MAX_RAISE = 3;
const maxVolume = () => {
  const db = Number(process.env.AMP_EQ_MAX_VOLUME ?? -10);
  if (!Number.isFinite(db)) throw new AmpError('AMP_EQ_MAX_VOLUME must be a number of dB, such as -20');
  return db;
};
const round1 = (n) => Math.round(n * 10) / 10;

export const home = () => process.env.AMP_EQ_HOME ?? join(homedir(), '.amp-eq');

const same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();

export class Amp {
  constructor(channel, { readOnly = false } = {}) {
    this.channel = channel;
    this.readOnly = readOnly;
  }

  get key() { return this.constructor.key; }
  get caps() { return this.constructor.capabilities; }

  // Inspecting

  async inspect() {
    const s = await this._read();
    const active = s.presets.find((p) => p.index === s.active);
    return {
      interface: this.key, label: this.constructor.label, channel: this.channel, ...s.details,
      eqEnabled: s.enabled, activePreset: active?.name ?? null, temporaryEq: s.temporary,
      volume: s.volume && { ...s.volume, limit: Math.min(maxVolume(), s.volume.max) },
      presets: s.presets.map((p) => p.name), freeSlots: this.caps.slots - s.presets.length,
      capabilities: this.caps,
    };
  }

  async preset(name) { return this.#find(await this._read(), name); }

  async backup() {
    const s = await this._read();
    if (!s.presets.length) throw new AmpError('The amp reported no presets, so there is nothing to back up');
    const dir = join(home(), 'backups');
    await mkdir(dir, { recursive: true });
    const file = join(dir, `${this.key}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    await writeFile(file, JSON.stringify({ format: 1, interface: this.key, enabled: s.enabled, active: s.active, presets: s.presets }, null, 1), { flag: 'wx' });
    return { file, presets: s.presets.length };
  }

  // Modifying

  /** Check a channel against this amp without touching it. */
  check(channel) { return checkChannel(channel, this.caps); }

  async write(name, channel, { overwrite = false, activate = false } = {}) {
    this.#writable();
    name = name.trim();
    if (!name || Buffer.byteLength(name) > this.caps.nameBytes) throw new AmpError(`Preset names must be 1 to ${this.caps.nameBytes} bytes`);
    const { problems } = this.check(channel);
    if (problems.length) throw new AmpError(`Not written. ${problems.join('; ')}`);

    const preset = { name, left: channel, right: channel };
    const before = await this._read();
    const existing = before.presets.find((p) => same(p.name, name));
    if (existing && !overwrite) throw new AmpError(`Preset "${existing.name}" already exists. Pass overwrite to replace it`);
    if (!existing && before.presets.length >= this.caps.slots) throw new AmpError(`All ${this.caps.slots} preset slots are in use. Overwrite or delete one`);

    const { file } = await this.backup();
    if (existing) await this._overwrite(existing.index, preset);
    else await this._create(preset);

    let after = await this._read();
    const stored = after.presets.find((p) => same(p.name, name));
    if (!stored || !sameEq(stored, preset)) throw new AmpError(`The amp did not store "${name}" correctly. Backup: ${file}`);
    const want = activate ? stored.index : before.active;
    if (after.active !== want || (activate && after.temporary)) after = await this.#select(want);
    return { written: stored.name, replaced: Boolean(existing), activePreset: after.presets.find((p) => p.index === after.active)?.name, eqEnabled: after.enabled, backup: file };
  }

  /** Switch preset. matchLoudness also moves the volume so both presets sound about equally loud. */
  async select(name, { matchLoudness = false } = {}) {
    this.#writable();
    const before = await this._read();
    const p = this.#find(before, name);
    const { result: s, volume } = await this.#matched(matchLoudness, before, before.enabled ? p : null, () => this.#select(p.index));
    return { activePreset: p.name, eqEnabled: s.enabled, ...volume };
  }

  async setEnabled(on, { matchLoudness = false } = {}) {
    this.#writable();
    const before = await this._read();
    const { volume } = await this.#matched(matchLoudness, before, on ? before.presets.find((p) => p.index === before.active) : null, async () => {
      await this._setEnabled(on);
      const { enabled } = await this._read();
      if (enabled !== on) throw new AmpError(`The amp still reports EQ ${enabled ? 'on' : 'off'}`);
    });
    return { eqEnabled: on, ...volume };
  }

  /** Set the volume to { to } dB, or change it by { by } dB. */
  async setVolume({ to, by }) {
    this.#writable();
    if ((to === undefined) === (by === undefined)) throw new AmpError('Give either a volume or a change, not both');
    const { volume } = await this._read();
    if (!volume) throw new AmpError('The amp has no adjustable volume right now');
    const db = to ?? volume.db + by;
    this.#checkVolume(db, volume);
    if (db - volume.db > MAX_RAISE + 1e-6) throw new AmpError(`That turns it up ${round1(db - volume.db)} dB. The most at once is ${MAX_RAISE} dB`);
    return { volumeDb: await this.#applyVolume(db, volume), previousDb: volume.db };
  }

  async remove(name) {
    this.#writable();
    const before = await this._read();
    const p = this.#find(before, name);
    if (before.presets.length < 2) throw new AmpError('Refusing to delete the only preset');
    const { file } = await this.backup();
    // Slots after the deleted one move down by one.
    const next = before.active === p.index ? 0 : before.active - (before.active > p.index ? 1 : 0);
    await this._delete(p.index, next);
    const after = await this._read();
    if (after.presets.length !== before.presets.length - 1 || after.presets.some((x) => same(x.name, p.name))) {
      throw new AmpError(`The amp did not delete "${p.name}" cleanly. Backup: ${file}`);
    }
    return { deleted: p.name, activePreset: after.presets.find((x) => x.index === after.active)?.name, backup: file };
  }

  // Resetting. Never a factory reset: that also wipes settings that aren't EQ.

  /** Put every preset in a backup back. Presets made since then are left alone and reported. */
  async restore(file) {
    this.#writable();
    const saved = JSON.parse(await readFile(file, 'utf8'));
    if (saved.format !== 1 || saved.interface !== this.key || !Array.isArray(saved.presets)) throw new AmpError(`Not a ${this.key} backup: ${file}`);
    const { file: safety } = await this.backup();
    const report = { restored: [], unchanged: [], failed: [], notInBackup: [] };
    for (const p of saved.presets) {
      const now = await this._read();
      const slot = now.presets.find((x) => same(x.name, p.name));
      if (slot && sameEq(slot, p)) { report.unchanged.push(p.name); continue; }
      if (!slot && now.presets.length >= this.caps.slots) { report.failed.push(`${p.name}: no free slot`); continue; }
      if (slot) await this._overwrite(slot.index, p); else await this._create(p);
      const check = (await this._read()).presets.find((x) => same(x.name, p.name));
      if (check && sameEq(check, p)) report.restored.push(p.name); else report.failed.push(`${p.name}: did not read back correctly`);
    }
    const now = await this._read();
    report.notInBackup = now.presets.filter((x) => !saved.presets.some((p) => same(p.name, x.name))).map((x) => x.name);
    const wasActive = saved.presets.find((p) => p.index === saved.active);
    const target = wasActive && now.presets.find((x) => same(x.name, wasActive.name));
    if (target) await this.#select(target.index);
    if (typeof saved.enabled === 'boolean') await this.setEnabled(saved.enabled);
    return { ...report, activePreset: target?.name ?? null, eqEnabled: saved.enabled, backupBeforeRestore: safety };
  }

  // Device specific

  async extra(name, args = {}) {
    const def = this.caps.extras[name];
    if (!def) throw new AmpError(`${this.constructor.label} has no "${name}". Available: ${Object.keys(this.caps.extras).join(', ') || 'none'}`);
    if (def.writes) this.#writable();
    return this._extra(name, args);
  }

  async close() {}

  /** Make a change to the EQ and, if asked, the volume change that cancels out its effect on loudness. */
  async #matched(match, before, next, change) {
    if (!match) return { result: await change(), volume: {} };
    const v = before.volume;
    if (!v) throw new AmpError('The amp has no adjustable volume right now, so loudness cannot be matched');
    if (before.temporary) throw new AmpError('Stop the temporary EQ first: its loudness is unknown');
    const now = before.enabled ? before.presets.find((p) => p.index === before.active) : null;
    const exact = (now ? loudnessChange(now) : 0) - (next ? loudnessChange(next) : 0);
    // Rounded the same way in both directions, so going back and forth doesn't drift.
    const by = Math.sign(exact) * Math.round(Math.abs(exact) / v.step) * v.step;
    const target = v.db + by;
    this.#checkVolume(target, v);
    // Quieter first, louder last, so it's never briefly too loud.
    if (by < 0) await this.#applyVolume(target, v);
    const result = await change();
    if (by > 0) {
      const now2 = (await this._read()).volume;
      if (now2?.db !== v.db) throw new AmpError('Switched, but the volume changed meanwhile, so it was not raised to match');
      await this.#applyVolume(target, v);
    }
    return { result, volume: { volumeDb: target, previousDb: v.db, exactMatchDb: round1(exact) } };
  }

  #checkVolume(db, v) {
    if (!Number.isFinite(db)) throw new AmpError('Volume must be a number of dB');
    const max = Math.min(maxVolume(), v.max);
    if (db < v.min || (db > max && db > v.db)) throw new AmpError(`${round1(db)} dB is outside ${v.min} to ${max} dB. AMP_EQ_MAX_VOLUME sets the upper limit`);
  }

  async #applyVolume(db, v) {
    const rounded = Math.max(v.min, Math.floor(db / v.step + 1e-6) * v.step); // towards quieter
    if (rounded === v.db) return rounded;
    await this._setVolume(rounded, v);
    const after = (await this._read()).volume?.db;
    if (after !== rounded) throw new AmpError(`Asked for ${rounded} dB but the amp reports ${after} dB`);
    return rounded;
  }

  #writable() { if (this.readOnly) throw new AmpError('Opened read-only'); }

  #find(state, name) {
    const p = state.presets.find((x) => same(x.name, name));
    if (!p) throw new AmpError(`No preset called "${name}". Presets: ${state.presets.map((x) => x.name).join(', ')}`);
    return p;
  }

  async #select(index) {
    await this._select(index);
    const s = await this._read();
    if (s.active !== index || s.temporary) throw new AmpError('The amp did not switch presets');
    return s;
  }
}
