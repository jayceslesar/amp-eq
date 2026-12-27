// Look up measured headphone EQs from the AutoEq project.
import { AmpError } from './eq.js';

const BASE = 'https://raw.githubusercontent.com/jaakkopasanen/AutoEq/master/results/';
let index;

async function get(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new AmpError(`AutoEq download failed: HTTP ${r.status}`);
  return r.text();
}

export function parseIndex(md) {
  return [...md.matchAll(/^- \[(.+?)\]\(\.\/(.+)\) by (.+)$/gm)].map(([, name, path, source]) => ({ name, source, path }));
}

const words = (s) => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

export async function search(query, limit = 15) {
  index ??= parseIndex(await get(`${BASE}INDEX.md`));
  const q = words(query);
  if (!q.length) throw new AmpError('Say which headphones to look for');
  return index.filter((e) => { const w = words(e.name); return q.every((t) => w.some((x) => x.startsWith(t))); })
    // Closest names first. oratory1990 goes first among equals: AutoEq prefers those measurements.
    .sort((a, b) => a.name.length - b.name.length || (b.source === 'oratory1990') - (a.source === 'oratory1990'))
    .slice(0, limit).map(({ name, source }) => ({ name, source }));
}

export async function fetchEq(name, source) {
  index ??= parseIndex(await get(`${BASE}INDEX.md`));
  const hits = index.filter((e) => e.name.toLowerCase() === name.toLowerCase());
  const hit = source ? hits.find((e) => e.source.toLowerCase() === source.toLowerCase()) : hits.find((e) => e.source === 'oratory1990') ?? hits[0];
  if (!hit) throw new AmpError(`AutoEq has no "${name}"${source ? ` by ${source}` : ''}. Search first and use the exact name`);
  const text = await get(`${BASE}${hit.path}/${hit.path.split('/').pop()}%20ParametricEQ.txt`);
  return { name: hit.name, source: `AutoEq, measured by ${hit.source}`, apo: text.trim() };
}
