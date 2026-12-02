# Verification

## RPG Rebuilder update — 2026-12-02

Windows, NW.js 0.120.0. `npm run test:all --prefix editor` passed against
this checkout's reference runtime, including editor tests, reproducible icon
generation, Lua storage, native event execution, validation and publication
guard tests. Optional full-game integrations remain explicitly skipped.

The public desktop editor opened the neutral example and its event page.
English and Simplified Chinese menus, window titles, About version, and all
23 toolbar/language image elements were checked in the running application.
Screenshots confirmed the new toolbar artwork, white-square application mark
and two-column event page. One browser `ResizeObserver` notification was
recorded when opening the event window; no other script error was recorded.
No graphical Defold playtest is claimed for the reference host.

The matching desktop event-editing suite passed 11 checks, including empty
groups, compound-dialogue drag/undo/redo, folded-group paste/drop, nested
common-event navigation, and map/common-event save and reopen. The public
editor and backend files for these operations match the verified implementation.

The UI and package are named RPG Rebuilder. Existing author filenames,
environment variables and project-lock discriminator are retained for
compatibility. Upstream license attribution is retained separately.

## Initial public snapshot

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
