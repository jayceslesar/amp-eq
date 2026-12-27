import { AmpError } from './eq.js';

export { Amp } from './amp.js';
export * from './eq.js';

// name -> loader, so one driver's missing native module can't break the others.
export const DRIVERS = {
  'topping-dx5ii': () => import('./drivers/topping-dx5ii.js'),
  virtual: () => import('./drivers/virtual.js'),
};

async function driver(name) {
  if (!Object.hasOwn(DRIVERS, name)) throw new AmpError(`Unknown interface "${name}". Available: ${Object.keys(DRIVERS).join(', ')}`);
  return (await DRIVERS[name]()).default;
}

/** Find connected amps. The virtual amp only shows up when asked for by name. */
export async function detect(name) {
  const names = name ? [name] : Object.keys(DRIVERS).filter((n) => n !== 'virtual');
  const found = await Promise.all(names.map(async (n) => {
    try { return await (await driver(n)).detect(); } catch (e) {
      if (name) throw e;
      return [{ interface: n, channel: null, supported: false, note: `Driver failed: ${e.message}` }];
    }
  }));
  return found.flat();
}

/** What an amp model supports, without needing one connected. */
export const capabilities = async (name) => (await driver(name)).capabilities;

/** Open an amp. With no interface given, uses the one connected amp. */
export async function open({ interface: name = process.env.AMP_EQ_INTERFACE, channel = process.env.AMP_EQ_CHANNEL, readOnly = false } = {}) {
  if (!name) {
    const found = (await detect()).filter((d) => d.channel);
    if (!found.length) throw new AmpError('No supported amp is connected');
    if (found.length > 1) throw new AmpError(`Several amps are connected, so pick an interface and channel: ${found.map((d) => `${d.interface} ${d.channel}`).join('; ')}`);
    ({ interface: name, channel } = found[0]);
  }
  return (await driver(name)).open(channel, { readOnly });
}

export async function withAmp(options, fn) {
  const amp = await open(options);
  try { return await fn(amp); } finally { await amp.close(); }
}
