# Integration boundary

`reference-runtime/main/rebuilder/` contains the native event VM, structural and
parameter validation, scene-reference analysis, conditions and typed state helpers.
These are executable source modules, not generated descriptions of private code.

The reference `tools/author_catalog.lua` supplies synthetic content identifiers.
Its Python CLI connects the existing editor backend to this local catalog and
validates saved author data. It does not export Defold assets or claim a successful
graphical playtest. `examples/choice.lua` runs the VM with a small console host.

## Event host

`event_vm.new({map, event, page})` creates an instruction cursor.
`event_vm.run(vm, api)` advances until completion, a budget limit or a yield.

- `api.resolve(source)` returns immutable native command rows.
- `api.condition(parameters, vm, where)` evaluates a condition.
- `api.execute(row, vm, where)` performs a host action; a serializable return value
  yields to the host.
- The host acknowledges ordinary waits with `resume`, choices with `select`,
  and battle outcomes with `battle_result`.
- `pack` and `restore` preserve cursor state and reject changed source programs.

See the module header and executable tests for the full contract. The console
example only implements text, choice and switch actions; unsupported actions fail
explicitly. Validation capability does not mean the example host renders or
executes every game command.

## Desktop game connection

Existing Defold integrations provide:

- `game.project` and `tools/run_reactor_map.ps1` for isolated game playtests.
- `tools/import_rpgmaker_maps.py` for `--editor-profile`, `--editor-status`,
  `--game-catalog` and author validation/export.
- `tools/author_catalog.lua` for the game's own content IDs.
- Compatible `main.rebuilder.validate`, `scene_analysis` and state contracts.

`Start-IronmoonEditor.ps1 -GameRoot PATH` selects that project explicitly.
Project-local `.ironmoon/local.json` can override the connection without rewriting
shared author files. The editor does not own battle formulas or game content.

The reference runtime is licensed independently of a consuming game. Publishing
this tool does not require publishing a game's assets, story or proprietary code.
