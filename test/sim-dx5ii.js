// A DX5 II that exists only in memory. It speaks the 16-byte frames, so the real driver runs against it unchanged.
import { buildFrame, encodeBlock, parseFrame, CMD } from '../src/drivers/topping-dx5ii.js';

const W = 0x20;
export const flat = (name, preamp = 0) => {
  const c = () => ({ enabled: true, preamp, bands: [{ enabled: true, type: 'PK', freq: 1000, gain: -1, q: 1 }] });
  return { name, left: c(), right: c() };
};

export class SimDx5ii {
  constructor(presets = [flat('Harman', -6), flat('Dynamic', -3)]) {
    Object.assign(this, { blocks: presets.map(encodeBlock), active: 1, enabled: true, volume: 80, step: 0, lineMode: 0, highGain: 1, meta: [0x100, 0, 0], scratch: encodeBlock(flat('scratch')), out: [], sent: [], download: [], closed: false });
  }
  push(cmd, words) { words.forEach((w, i) => this.out.push(buildFrame(cmd, w, W, words.length, words.length === 1 ? 1 : i))); }
  async read() { return this.out.shift(); }
  async close() { this.closed = true; }
  async write(bytes) {
    if (bytes.length !== 17 || bytes[0] !== 0) throw new Error('bad report');
    const { cmd, data, total, index } = parseFrame(Buffer.from(bytes.slice(1)));
    const writing = bytes[3] === W;
    this.sent.push(cmd);
    this.push(0x7130, [1, 2]); // the real amp sends VU data all the time
    if (cmd === CMD.SETTINGS) {
      this.settingsRead = true;
      const w = Array(52).fill(0);
      [w[9], w[32], w[19], w[13]] = [this.volume, this.step, this.lineMode, this.highGain];
      this.push(cmd, w);
      this.push(CMD.PEQ_STATE, [this.enabled ? 1 : 0]);
    } else if (cmd === CMD.UPLOAD) {
      if (!this.settingsRead) return;
      this.push(CMD.BLOCK, [this.blocks.length, 0x5a445054]);
      this.blocks.slice(0, this.truncate ?? this.blocks.length).forEach((b) => this.push(CMD.BLOCK, b));
      this.push(CMD.CURRENT, [this.active]);
    } else if (cmd === CMD.PREVIEW) {
      if (writing) { if (!this.ignorePreview) this.meta[index] = data; } else this.push(cmd, this.meta);
    } else if (cmd === CMD.SWITCH) {
      this.select(data);
    } else if (cmd === CMD.PEQ_STATE) {
      this.enabled = data !== 0;
    } else if (cmd === CMD.VOLUME) {
      if (!this.ignoreVolume) this.volume = data;
      this.volumes = [...(this.volumes ?? []), [data, this.active]];
    } else if (cmd === CMD.GAIN) {
      if (!this.ignoreGain) this.highGain = data;
      this.volumeAtGain = this.volume;
    } else if (cmd === CMD.DELETE) {
      this.blocks.splice(data, 1);
      this.select(0);
    } else if (cmd === CMD.DOWNLOAD) {
      if (total !== 74) return; // other lengths are silently ignored
      this.download[index] = data;
      if (index === 73) { this.blocks.push([...this.download, 0, 0, 0, 0]); this.download = []; this.select(this.blocks.length - 1); }
    } else {
      this.live(cmd, data);
    }
  }
  select(i) { this.active = i; this.meta = [i << 8, 0, 0]; this.push(CMD.CURRENT, [i]); }
  live(cmd, data) {
    const w = this.meta[0] >>> 24 ? this.scratch : this.blocks[this.active];
    if (cmd >= 0x9c01) { w[[5, 4, 7, 6][cmd - 0x9c01]] = data; return; }
    const band = ((cmd >> 8) & 0xf) - 1, k = (cmd & 0xff) - 1, at = 8 + ((k >= 5 ? 11 : 0) + band) * 3;
    const byte = (shift, v) => { w[at] = ((w[at] & ~(0xff << shift)) | ((v & 0xff) << shift)) >>> 0; };
    [() => byte(8, data), () => { w[at + 1] = data; }, () => byte(16, data), () => { w[at + 2] = data; }, () => byte(0, data)][k % 5]();
  }
}
