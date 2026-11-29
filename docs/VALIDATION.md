# Initial public snapshot verification

2026-11-29, Windows. The public checkout uses its own `reference-runtime/`;
the private game path was not supplied to its test run.

- Editor maintenance suite: 325 passed, 4 explicitly skipped full-game integrations.
  The skips are inventory/recruitment conversion, production presentation timing
  and complete graphical asset conversion; their private game host is not shipped.
- Lua storage and CLI: 11 groups passed.
- Native event VM: 37 tests passed.
- Static validation: 34 tests passed; scene-reference analysis also passed.
- Executable console example passed choice execution and cursor save/restore.
- Publication guard tests passed rejection of unknown/private paths, replaced
  assets, binary data disguised as source and credential-shaped strings.
- Real NW.js 0.120.0 opened the generated neutral example using only the reference
  host. The new title, map and successful author validation were visible. Save
  completed. Playtest reported that a full game connection is required.
  Startup stdout/stderr had no script errors. No private game was launched.

This is a source developer preview, not a packaged desktop release or a complete
Defold game. No cross-platform desktop acceptance is claimed.
