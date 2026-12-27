// What the CLI and the MCP server have in common.
import { capabilities, parseApo, checkChannel, AmpError } from './index.js';
import { fetchEq } from './autoeq.js';
import { Library } from './library.js';
import { formatRockbox } from './rockbox.js';

export const EXPORTS = { rockbox: formatRockbox };

export async function exportEq(eq, to) {
  if (!Object.hasOwn(EXPORTS, to ?? '')) throw new AmpError(`Export to one of: ${Object.keys(EXPORTS).join(', ')}`);
  return EXPORTS[to](parseApo((await resolveEq(eq)).apo));
}

export function withLibrary(fn) {
  const lib = new Library();
  try { return fn(lib); } finally { lib.close(); }
}

/** Get EQ text from exactly one of: literal text, a saved EQ, or AutoEq. */
export async function resolveEq({ apo, saved, autoeq, autoeqSource }) {
  if ([apo, saved, autoeq].filter(Boolean).length !== 1) throw new AmpError('Give exactly one EQ: text, a saved name, or an AutoEq headphone name');
  if (saved) return withLibrary((l) => l.get(saved));
  if (autoeq) return fetchEq(autoeq, autoeqSource);
  return { name: null, source: null, apo };
}

/** Check an EQ against one amp model's limits, or just for clipping if no model is given. */
export async function checkEq(eq, model) {
  const channel = parseApo((await resolveEq(eq)).apo);
  const { problems, peak } = checkChannel(channel, model ? await capabilities(model) : { bands: Infinity, types: ['PK', 'LS', 'HS', 'LP', 'HP'], freq: [10, 24000], gain: [-30, 30], q: [0.05, 50], preamp: [-60, 0],
  });
  return { ok: !problems.length, problems, peakBoostDb: peak && Math.round(peak.db * 10) / 10, preampDb: channel.preamp, filters: channel.bands.length };
}
