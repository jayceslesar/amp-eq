# amp-eq

Inspect, change and reset the parametric EQ inside headphone amps and DACs, from a command line or from an AI assistant over [MCP](https://modelcontextprotocol.io).

The EQ runs on the amp itself, so it works with every app, including ones in exclusive mode.

> **Status: early.** On a real DX5 II (firmware 2.63), reading, backing up, adding a preset, switching presets, turning EQ on, volume and loudness matching all work. Turning EQ off, overwriting, deleting, restoring and previews have only been tested against a simulated amp. The protocol comes from [Topping-DX5II-cli](https://github.com/topkie/Topping-DX5II-cli). Turn the volume down before your first write.

| Interface | Amp | Needs |
|---|---|---|
| `topping-dx5ii` | Topping DX5 II, over USB | Firmware 2.39 or newer |
| `virtual` | In-memory amp for trying things out | |

## Install

Needs Node 20 or newer.

```
git clone https://github.com/jayceslesar/amp-eq
cd amp-eq
npm install
npm test
```

## Command line

```
node src/cli.js detect
node src/cli.js inspect
node src/cli.js write "Porta Pro" --saved porta-pro-light --activate
node src/cli.js on
node src/cli.js volume --to=-40
node src/cli.js select "Porta Pro" --match
node src/cli.js backup
node src/cli.js restore <backup file>
```

`--help` lists everything. `--read-only` refuses anything that would change the amp. `-i virtual` tries a command without hardware, though the virtual amp forgets everything when the command ends.

### Comparing EQs fairly

Louder nearly always sounds better, so `--match` moves the volume when you switch to cancel out the difference. The amount is estimated from the two EQ curves with BS.1770 loudness weighting and a music-like spectrum, then rounded to the amp's volume steps. Expect it to be within about 1 dB, depending on the music.

## MCP server

For Claude Code:

```
claude mcp add amp-eq -- node /full/path/to/amp-eq/src/cli.js mcp
```

Then ask for things like "I'm on my Porta Pros, set the EQ".

## EQs

EQs are plain [Equalizer APO](https://sourceforge.net/projects/equalizerapo/) text, the format [AutoEq](https://github.com/jaakkopasanen/AutoEq) publishes. To share one, send the text.

- **Built in:** the files in [`defaults/`](defaults). Pull requests welcome.
- **Yours:** saved in SQLite at `~/.amp-eq/library.db`. Set `AMP_EQ_HOME` to move it.
- **AutoEq:** `search` finds measured EQs for thousands of headphones.

### Rockbox players

```
node src/cli.js export --saved porta-pro-light --to rockbox > porta-pro-light.cfg
```

Copy the file to `.rockbox/eqs` on the player, then pick it under Sound Settings > Equalizer > Browse EQ Presets. The format comes from Rockbox's source code and hasn't been tried on a player yet.

## Safety

- Every write, delete and restore backs up the amp's presets to `~/.amp-eq/backups` first, then reads the result back.
- EQs whose preamp doesn't cover their boosts are refused, because they can clip.
- Existing presets are only replaced with `--overwrite`.
- Volume goes up by at most 3 dB per command, and never above -10 dB. Set `AMP_EQ_MAX_VOLUME` to change that ceiling. Loudness matching can raise it further in one go, but not past the ceiling.
- The DX5 II driver has an allowlist of commands. Factory reset and firmware mode are not on it.

Close Topping Tune and any Topping Home tab while using this. Two programs talking to the amp at once confuse each other.

## Adding an amp

The design borrows from [python-can](https://github.com/hardbyte/python-can): one common interface, and a small driver per device. Extend `Amp` from [`src/amp.js`](src/amp.js), which lists the methods to fill in, and register it in [`src/index.js`](src/index.js). [`src/drivers/virtual.js`](src/drivers/virtual.js) is the smallest example. Features only your amp has go in `capabilities.extras`.

[devicePEQ](https://github.com/jeromeof/devicePEQ) documents the protocols of many FiiO, Moondrop, JDS Labs, WiiM and other devices.

## Credits

MIT licensed. See [NOTICE](NOTICE) for the projects this builds on. Not affiliated with Topping.
