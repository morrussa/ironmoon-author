# Publication boundary

This checkout is the public tool. Private game work stays in a different Git
repository with a different remote. No automatic reverse synchronization exists.
The initial source snapshot came from editor commit `0fd24ca` and selected
runtime modules at `3f0e538`; no private Git objects or game assets were imported.

Enable the local guard in a maintainer checkout:

```powershell
git config core.hooksPath .githooks
git config push.default simple
git config push.followTags false
```

`tools/check-publication.cjs` checks the explicit file inventory and the approved
hashes of binary assets. Its pre-push mode checks every commit reachable from the
outgoing revisions, not just HEAD. This catches files introduced and deleted
between commits. Only the named public repository is an accepted push target.
A fork maintainer must deliberately set their own target in the script.

New files and changed binary assets are denied until reviewed and added to
`.public-files.json`. Code diffs still need review: no filename list or automated
scan can determine whether arbitrary dialogue or images are suitable to publish.
Do not publish private screenshots, archives, logs, saves, maps or game code by
expanding the manifest to an entire private directory.

GitHub CI runs after upload and is not an upload barrier. Local hooks can also be
bypassed or absent in a fresh clone. The primary protection is that the public
checkout never contains the private game in the first place.
