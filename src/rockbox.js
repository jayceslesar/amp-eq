// Export an EQ as a Rockbox preset (.cfg). Goes in .rockbox/eqs on the player.
import { AmpError, checkChannel } from './eq.js';

const LIMITS = { bands: 10, types: ['PK', 'LS', 'HS'], freq: [20, 22040], gain: [-24, 24], q: [0.1, 6.4], preamp: [-24, 0] };
const tenths = (v) => Math.round(v * 10);

/** Rockbox stores whole Hz and tenths of a dB and of Q. These setting names load in 3.15 and in newer builds. */
export function formatRockbox(channel) {
  const bands = channel.bands.filter((b) => b.enabled)
    .map((b) => ({ ...b, freq: Math.round(b.freq), gain: tenths(b.gain) / 10, q: tenths(b.q) / 10 }));
  const rounded = { ...channel, preamp: tenths(channel.preamp) / 10, bands };
  const { problems } = checkChannel(rounded, LIMITS);
  const of = (type) => bands.filter((b) => b.type === type);
  for (const [type, max, what] of [['LS', 1, 'low shelf'], ['HS', 1, 'high shelf'], ['PK', 8, 'peak']]) {
    if (of(type).length > max) problems.push(`${of(type).length} ${what} filters, but Rockbox has ${max}`);
  }
  if (problems.length) throw new AmpError(`Can't export to Rockbox: ${problems.join('; ')}`);

  // Unused filters are written too, with no gain, so nothing is left over from the previous preset.
  const line = (name, b, freq, q) => `${name}: ${b?.freq ?? freq}, ${tenths(b?.q ?? q)}, ${tenths(b?.gain ?? 0)}`;
  const peaks = of('PK');
  return ['eq enabled: on', `eq precut: ${Math.abs(tenths(rounded.preamp))}`,
    line('eq low shelf filter', of('LS')[0], 32, 0.7),
    ...[64, 125, 250, 500, 1000, 2000, 4000, 8000].map((f, i) => line(`eq peak filter ${i + 1}`, peaks[i], f, 1)),
    line('eq high shelf filter', of('HS')[0], 16000, 0.7), ''].join('\n');
}
