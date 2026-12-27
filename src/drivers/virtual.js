// In-memory amp for trying the tools and tests without hardware. State lasts as long as the process.
import { Amp } from '../amp.js';

const flat = (name) => {
  const ch = () => ({ enabled: true, preamp: 0, bands: [] });
  return { name, left: ch(), right: ch() };
};
const amps = new Map();

export default class VirtualAmp extends Amp {
  static key = 'virtual';
  static label = 'Virtual amp';
  static capabilities = {
    bands: 10, slots: 10, nameBytes: 14, types: ['PK', 'LS', 'HS'],
    freq: [20, 20000], gain: [-12, 12], q: [0.1, 15], preamp: [-12, 0], extras: {},
  };

  static async detect() {
    return [{ interface: this.key, channel: 'default', product: this.label, firmware: null, supported: true, note: null }];
  }

  static async open(channel = 'default', options) {
    if (!amps.has(channel)) amps.set(channel, { enabled: false, active: 0, volume: -40, presets: [flat('Flat')] });
    return new VirtualAmp(channel, options);
  }

  get s() { return amps.get(this.channel); }
  async _read() {
    const { enabled, active, presets, volume } = structuredClone(this.s);
    return { enabled, active, temporary: false, volume: { db: volume, step: 0.5, min: -99, max: 0, muted: false }, presets: presets.map((p, index) => ({ ...p, index })), details: {} };
  }
  async _create(p) { this.s.presets.push(structuredClone(p)); }
  async _overwrite(i, p) { this.s.presets[i] = { ...structuredClone(p), name: this.s.presets[i].name }; }
  async _select(i) { this.s.active = i; }
  async _setEnabled(on) { this.s.enabled = on; }
  async _setVolume(db) { this.s.volume = db; }
  async _delete(i, next) { this.s.presets.splice(i, 1); this.s.active = next; }
}
