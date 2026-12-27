#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { AmpError, detect, formatApo, parseApo, withAmp } from './index.js';
import { search } from './autoeq.js';
import { checkEq, exportEq, resolveEq, withLibrary } from './tools.js';

const HELP = `amp-eq <command> [options]

Inspect
  detect                     List connected amps
  inspect                    EQ state, presets and limits
  show <preset>              Print a preset as Equalizer APO text
Modify
  write <preset> <EQ>        Store an EQ in a preset  [--overwrite] [--activate]
  select <preset> [--match]  Switch preset. --match keeps the loudness the same
  on | off [--match]         Turn the EQ on or off
  volume                     Show the volume
  volume --to=<dB>           Set it, e.g. --to=-40
  up <dB> | down <dB>        Change it (at most 3 dB up at a time)
  delete <preset> --yes
  extra <name> [EQ]          Device-specific features, listed by inspect
Reset
  backup                     Save every preset to a file
  restore <file>             Put a backup's presets back
EQs
  search <headphones>        Search AutoEq
  check <EQ>                 Check an EQ for clipping
  export <EQ> --to rockbox   Print it as a preset for another player
  library                    List saved EQs
  save <name> <EQ>           Save an EQ  [--headphones <name>] [--overwrite]
  forget <name>
Other
  mcp                        Run the MCP server on stdio

<EQ> is one of: --file <path> | --saved <name> | --autoeq <headphones> [--by <who measured>]

Amp options
  -i, --interface <name>     topping-dx5ii, virtual (default: the connected amp)
  -c, --channel <id>         Which one, if there are several
  --read-only                Refuse anything that changes the amp
AMP_EQ_INTERFACE, AMP_EQ_CHANNEL and AMP_EQ_HOME set defaults.
AMP_EQ_MAX_VOLUME is the loudest it may set, in dB (default -10).`;

const flag = { type: 'boolean' }, text = { type: 'string' };
const number = (s) => {
  if (!/^-?\d+(\.\d+)?$/.test(s)) throw new AmpError(`"${s}" is not a number of dB`);
  return Number(s);
};
async function main() {
  const { values: o, positionals: [cmd, ...args] } = parseArgs({
    allowPositionals: true,
    options: {
      interface: { ...text, short: 'i' }, channel: { ...text, short: 'c' }, 'read-only': flag, help: { ...flag, short: 'h' },
      file: text, saved: text, autoeq: text, by: text, headphones: text, overwrite: flag, activate: flag, yes: flag, match: flag, to: text,
    },
  });
  if (!cmd || o.help) return HELP;
  const where = { interface: o.interface, channel: o.channel, readOnly: o['read-only'] };
  const amp = (fn) => withAmp(where, fn);
  const need = (what) => { if (!args[0]) throw new AmpError(`${cmd} needs ${what}`); return args.join(' '); };
  const eqArgs = { apo: o.file && readFileSync(o.file, 'utf8'), saved: o.saved, autoeq: o.autoeq, autoeqSource: o.by };
  const hasEq = o.file || o.saved || o.autoeq;

  switch (cmd) {
    case 'detect': return detect(o.interface);
    case 'inspect': return amp((a) => a.inspect());
    case 'show': { const p = await amp((a) => a.preset(need('a preset'))); return `Left\n${formatApo(p.left)}\n\nRight\n${formatApo(p.right)}`; }
    case 'write': { const name = need('a preset name'), eq = parseApo((await resolveEq(eqArgs)).apo); return amp((a) => a.write(name, eq, o)); }
    case 'select': return amp((a) => a.select(need('a preset'), { matchLoudness: o.match }));
    case 'on': case 'off': return amp((a) => a.setEnabled(cmd === 'on', { matchLoudness: o.match }));
    case 'volume': return amp(async (a) => (o.to === undefined ? (await a.inspect()).volume : a.setVolume({ to: number(o.to) })));
    case 'up': case 'down': { const n = number(need('a number of dB')); return amp((a) => a.setVolume({ by: cmd === 'up' ? n : -n })); }
    case 'delete': if (!o.yes) throw new AmpError('Add --yes to confirm'); return amp((a) => a.remove(need('a preset')));
    case 'extra': { const channel = hasEq && parseApo((await resolveEq(eqArgs)).apo); return amp((a) => a.extra(need('a name'), { channel })); }
    case 'backup': return amp((a) => a.backup());
    case 'restore': return amp((a) => a.restore(need('a backup file')));
    case 'search': return search(need('headphones'));
    case 'check': return checkEq(eqArgs, o.interface);
    case 'export': return (await exportEq(eqArgs, o.to)).trimEnd();
    case 'library': return withLibrary((l) => l.list().map(({ apo, ...e }) => e));
    case 'save': { const name = need('a name'), e = await resolveEq(eqArgs); return withLibrary((l) => l.save({ name, headphones: o.headphones ?? e.headphones ?? o.autoeq, source: e.source, apo: e.apo }, o)); }
    case 'forget': withLibrary((l) => l.remove(need('a name'))); return `Forgot ${args.join(' ')}`;
    case 'mcp': await (await import('./mcp.js')).serve(); return undefined;
    default: throw new AmpError(`Unknown command "${cmd}". Try --help`);
  }
}

main().then((r) => { if (r !== undefined) console.log(typeof r === 'string' ? r : JSON.stringify(r, null, 2)); },
  (e) => { console.error(`Error: ${e.message}`); process.exitCode = 1; });
