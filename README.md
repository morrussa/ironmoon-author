# RPG Rebuilder

A focused 2D map, event and story presentation editor, independently maintained
from [RPG Reactor v0.99.6](https://github.com/Psychronic-Games/RPGReactor).

This first public release is a **developer preview**. It includes the desktop
editor, Lua author backend, a native event interpreter and a small executable
reference example. It does not include a complete game, game assets, combat
rules, or a ready-to-play Defold game.

## What it does

- Paint 2D maps and edit event pages and common events.
- Edit map-event page properties beside a compact, indented command list.
- Create empty event groups, drag or paste commands into them, and follow common-event calls back to their callers.
- Copy a selected passage with its nested common-event definitions as text.
- Save Lua author data with stable identities, undo, recovery and external-edit checks.
- Reference content supplied by a connected game instead of duplicating its rules.
- Validate and execute native event instructions through a Lua host contract.

The fork removes the upstream 3D, online, Forge and game-distribution workflows.
It does not promise full RPG Maker or upstream Reactor compatibility.

## Try the editor

Requirements: Node.js 22+, LuaJIT 2.1, Python 3, and a compatible NW.js desktop
runtime. Windows with NW.js 0.120.0 is the tested desktop configuration.
OGG import additionally needs FFmpeg/ffprobe on PATH. No private repository is required.

```powershell
npm ci --prefix editor
node tools/create-example.cjs
# Put an official NW.js Windows runtime in nwjs-win/, or use -RuntimePath.
pwsh -File Start-IronmoonEditor.ps1 -Project .local/example
```

The example contains one neutral tile and a short event. You can edit and save it,
use references and validate author data. The bundled reference host has no Defold
renderer: the editor's Playtest command requires your own connected game.

Run the independent event example, including a choice and cursor save/restore:

```powershell
npm run example --prefix editor
npm run test:all --prefix editor
```

The toolbar uses original SVG artwork rendered into PNGs. Edit `editor/artwork/toolbar.svg`
and run `npm run icons --prefix editor` to rebuild them. The application currently uses a plain white square.

The test report explicitly identifies optional full-game integration checks;
these are not part of the bundled reference runtime. For an existing compatible
game, set `IRONMOON_DEFOLD_ROOT` explicitly when running its integration tests.
There is no automatic search for a neighboring private project.

## Connect your game

The game owns rendering, inventory, battle rules, saves and presentation.
The editor owns author data and editing. See [the integration contract](docs/INTEGRATION.md)
and [Lua storage format](docs/lua-author-storage.md).

```powershell
pwsh -File Start-IronmoonEditor.ps1 -GameRoot C:\Projects\MyGame -Project C:\Projects\MyStory
```

Author Lua files and connected game code are trusted local source, not a security
sandbox. Do not open untrusted projects as if they were passive documents.

## Source and license

Derived from RPG Reactor v0.99.6 by Psychronic, with a narrower scope and substantial
editor changes. Original copyrights and third-party notices are retained.
Original code and the new editor/runtime contributions are MIT licensed; bundled
third-party components retain their own licenses. See [LICENSE](LICENSE) and
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

This repository starts from a reviewed source snapshot. It contains no private
game Git history and does not automatically import future game development.
Maintainers: [publication boundary](docs/PUBLISHING.md).
