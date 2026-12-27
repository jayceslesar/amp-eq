import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { detect, formatApo, parseApo, withAmp } from './index.js';
import { search } from './autoeq.js';
import { checkEq, exportEq, EXPORTS, resolveEq, withLibrary } from './tools.js';

const amp = {
  interface: z.string().optional().describe('Driver name from list_amps. Leave out to use the connected amp'),
  channel: z.string().optional().describe('Which amp, if several are connected'),
};
const eq = {
  apo: z.string().optional().describe('EQ as Equalizer APO text: "Preamp: -3.5 dB" then "Filter 1: ON PK Fc 150 Hz Gain -3 dB Q 0.7" (PK, LSC, HSC)'),
  saved: z.string().optional().describe('Name of a saved EQ from list_saved_eqs'),
  autoeq: z.string().optional().describe('Exact headphone name from search_headphone_eqs'),
  autoeqSource: z.string().optional().describe('Who measured it, when AutoEq has several'),
};
const matchLoudness = z.boolean().default(false).describe('Also adjust the volume so it sounds about as loud as before. Use when the user is comparing EQs');
const READ = { readOnlyHint: true }, CHANGE = { readOnlyHint: false, destructiveHint: false }, DESTROY = { readOnlyHint: false, destructiveHint: true };

export function createServer() {
  const server = new McpServer({ name: 'amp-eq', version: '0.1.0' }, {
    instructions: 'Controls the parametric EQ inside headphone amps. For a request like "I\'m on my Porta Pros", look in list_saved_eqs and the amp\'s presets before searching AutoEq. Before activating an EQ, tell the user the volume may jump. Only overwrite or delete a preset the user named.',
  });
  // One amp command at a time: two at once would mix up their replies.
  let queue = Promise.resolve();
  const tool = (name, description, inputSchema, annotations, fn) => server.registerTool(name, { description, inputSchema, annotations }, (args) => {
    const run = queue.then(async () => {
      try {
        const r = await fn(args);
        return { content: [{ type: 'text', text: typeof r === 'string' ? r : JSON.stringify(r, null, 1) }] };
      } catch (e) {
        return { content: [{ type: 'text', text: e.message }], isError: true };
      }
    });
    queue = run;
    return run;
  });

  tool('list_amps', 'List connected amps, their firmware and whether they are supported. Sends nothing to the amp.', { interface: amp.interface }, READ, (a) => detect(a.interface));
  tool('inspect_amp', 'EQ on/off, volume, active preset, all presets, free slots, and what this amp supports, including device-specific extras.', amp, READ, (a) => withAmp({ ...a, readOnly: true }, (x) => x.inspect()));
  tool('get_preset', 'Read the filters stored in one preset.', { ...amp, preset: z.string() }, READ, async ({ preset, ...a }) => {
    const p = await withAmp({ ...a, readOnly: true }, (x) => x.preset(preset));
    return { name: p.name, left: formatApo(p.left), right: formatApo(p.right) };
  });

  tool('write_preset', 'Store an EQ in a preset on the amp. Backs up first, refuses EQs that can clip, and reads the result back.',
    { ...amp, ...eq, preset: z.string().describe('Preset name on the amp'), overwrite: z.boolean().default(false).describe('Replace an existing preset. Only when the user asked for that'), activate: z.boolean().default(false).describe('Also switch to it') },
    DESTROY, async ({ preset, overwrite, activate, interface: i, channel: c, ...e }) => {
      const channel = parseApo((await resolveEq(e)).apo);
      return withAmp({ interface: i, channel: c }, (x) => x.write(preset, channel, { overwrite, activate }));
    });
  tool('select_preset', 'Switch the amp to a stored preset. Does not turn EQ on if it is off.', { ...amp, preset: z.string(), matchLoudness }, CHANGE, ({ preset, matchLoudness: m, ...a }) => withAmp(a, (x) => x.select(preset, { matchLoudness: m })));
  tool('set_eq_enabled', 'Turn the amp\'s EQ on or off.', { ...amp, enabled: z.boolean(), matchLoudness }, CHANGE, ({ enabled, matchLoudness: m, ...a }) => withAmp(a, (x) => x.setEnabled(enabled, { matchLoudness: m })));
  tool('set_volume', 'Set the amp\'s volume, or change it. 0 dB is the loudest. Raises are limited to 3 dB per call. Never repeat calls to get past that unless the user agrees to each one.', { ...amp, to: z.number().max(0).optional().describe('Volume in dB, e.g. -40'), by: z.number().optional().describe('Change in dB, e.g. -2') }, CHANGE, ({ to, by, ...a }) => withAmp(a, (x) => x.setVolume({ to, by })));
  tool('delete_preset', 'Delete a preset from the amp, after backing up. Only when the user asked for that.', { ...amp, preset: z.string() }, DESTROY, ({ preset, ...a }) => withAmp(a, (x) => x.remove(preset)));
  tool('device_extra', 'Use a device-specific feature listed under capabilities.extras by inspect_amp, such as temporary previews.', { ...amp, ...eq, name: z.string() }, CHANGE,
    async ({ name, interface: i, channel: c, ...e }) => {
      const channel = e.apo || e.saved || e.autoeq ? parseApo((await resolveEq(e)).apo) : undefined;
      return withAmp({ interface: i, channel: c }, (x) => x.extra(name, { channel }));
    });

  tool('backup_amp', 'Save every preset on the amp to a file.', amp, READ, (a) => withAmp({ ...a, readOnly: true }, (x) => x.backup()));
  tool('restore_amp', 'Reset the amp\'s presets to a backup file. Presets made since the backup are kept.', { ...amp, file: z.string() }, DESTROY, ({ file, ...a }) => withAmp(a, (x) => x.restore(file)));

  tool('search_headphone_eqs', 'Search AutoEq for measured headphone EQs.', { headphones: z.string() }, READ, (a) => search(a.headphones));
  tool('check_eq', 'Read an EQ and check it for clipping, without an amp.', eq, READ, async (e) => ({ ...(await checkEq(e)), apo: (await resolveEq(e)).apo }));
  tool('export_eq', 'Convert an EQ to another player\'s preset format. Rockbox presets are .cfg files that go in .rockbox/eqs on the player.', { ...eq, to: z.enum(Object.keys(EXPORTS)) }, READ, ({ to, ...e }) => exportEq(e, to));
  tool('list_saved_eqs', 'List the user\'s saved EQs and the built-in ones.', {}, READ, () => withLibrary((l) => l.list()));
  tool('save_eq', 'Save an EQ on this computer for later.', { ...eq, name: z.string(), headphones: z.string().optional(), overwrite: z.boolean().default(false) }, CHANGE, async ({ name, headphones, overwrite, ...e }) => {
    const r = await resolveEq(e);
    return withLibrary((l) => l.save({ name, headphones: headphones ?? r.headphones ?? e.autoeq, source: r.source, apo: r.apo }, { overwrite }));
  });
  return server;
}

export const serve = () => createServer().connect(new StdioServerTransport());
