#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { AmpError, detect, formatApo, parseApo, withAmp } from './index.js';
import { search } from './autoeq.js';
import { checkEq, resolveEq, withLibrary } from './tools.js';

const HELP = `amp-eq <command> [options]

Inspect
  detect                     List connected amps
  inspect                    EQ state, presets and limits
  show <preset>              Print a preset as Equalizer APO text
Modify
  write <preset> <EQ>        Store an EQ in a preset  [--overwrite] [--activate]
  select <preset>            Switch preset
  on | off                   Turn the EQ on or off
  delete <preset> --yes
  extra <name> [EQ]          Device-specific features, listed by inspect
Reset
  backup                     Save every preset to a file
  restore <file>             Put a backup's presets back
EQs
  search <headphones>        Search AutoEq
  check <EQ>                 Check an EQ for clipping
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
AMP_EQ_INTERFACE, AMP_EQ_CHANNEL and AMP_EQ_HOME set defaults.`;

const flag = { type: 'boolean' }, text = { type: 'string' };
async function main() {
  const { values: o, positionals: [cmd, ...args] } = parseArgs({
    allowPositionals: true,
    options: {
      interface: { ...text, short: 'i' }, channel: { ...text, short: 'c' }, 'read-only': flag, help: { ...flag, short: 'h' },
      file: text, saved: text, autoeq: text, by: text, headphones: text, overwrite: flag, activate: flag, yes: flag,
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
    case 'select': return amp((a) => a.select(need('a preset')));
    case 'on': case 'off': return amp((a) => a.setEnabled(cmd === 'on'));
    case 'delete': if (!o.yes) throw new AmpError('Add --yes to confirm'); return amp((a) => a.remove(need('a preset')));
    case 'extra': { const channel = hasEq && parseApo((await resolveEq(eqArgs)).apo); return amp((a) => a.extra(need('a name'), { channel })); }
    case 'backup': return amp((a) => a.backup());
    case 'restore': return amp((a) => a.restore(need('a backup file')));
    case 'search': return search(need('headphones'));
    case 'check': return checkEq(eqArgs, o.interface);
    case 'library': return withLibrary((l) => l.list().map(({ apo, ...e }) => e));
    case 'save': { const name = need('a name'), e = await resolveEq(eqArgs); return withLibrary((l) => l.save({ name, headphones: o.headphones ?? e.headphones ?? o.autoeq, source: e.source, apo: e.apo }, o)); }
    case 'forget': withLibrary((l) => l.remove(need('a name'))); return `Forgot ${args.join(' ')}`;
    case 'mcp': await (await import('./mcp.js')).serve(); return undefined;
    default: throw new AmpError(`Unknown command "${cmd}". Try --help`);
  }
}

main().then((r) => { if (r !== undefined) console.log(typeof r === 'string' ? r : JSON.stringify(r, null, 2)); },
  (e) => { console.error(`Error: ${e.message}`); process.exitCode = 1; });
