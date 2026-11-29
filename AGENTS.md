# Public authoring tool

- This is a public source repository. Never copy private game directories,
  history, assets, dialogue, screenshots, logs or build packages into it.
- The reference runtime is an explicitly selected snapshot. It is not a mirror
  of the private game. Keep game rules and content in their own repository.
- Work only with this checkout and explicitly selected user inputs. Do not
  search sibling private projects to make tests or examples pass.
- Public tests use `reference-runtime/`; external game tests require an explicit
  `IRONMOON_DEFOLD_ROOT`. Report unsupported features and skipped integrations.
- Preserve author files, identities, transactions and recovery behavior.
- Run `npm run test:all --prefix editor` and `node tools/check-publication.cjs`.
  UI changes also require real NW.js observation.
- Before pushing, check the complete outgoing commit history and the publication
  file manifest. New files and changed binary assets require explicit review.
- Do not broaden `.public-files.json` to silence a failed check without inspecting
  every added file. Hooks supplement repository separation; they are not a sandbox.
- Commit, push, releases and repository visibility require user authorization.
