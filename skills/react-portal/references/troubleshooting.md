# Troubleshooting

Start with `rpforge doctor` (or `rpforge doctor --json`): one line per check, with the fix.

## Sign-in (exit code 3)

| Symptom | Fix |
|---|---|
| `unauthenticated`, HTTP 401 | The credentials were rejected. `rpforge auth status` shows the profile and kind. OAuth: `rpforge auth login dev`. Basic: re-add the profile with the right password (`rpforge auth add dev --force`) |
| `login_required` | An `oauth-code` profile without a token: `rpforge auth login dev` (a person at a browser) |
| `forbidden`, HTTP 403 without a Forge code | The platform refused: the token's scope, an API access policy, or the user lacks the Forge role. Ask an admin |
| `credential_store` | The OS keyring isn't reachable. In CI, set `RPFORGE_KEY_SOURCE=env` and `RPFORGE_ENCRYPTION_KEY`, or use `RP_*` environment variables without profiles |

Never print, log or commit secrets. Don't ask the user to paste passwords into the chat: they run `rpforge auth add`
themselves.

## The instance (exit code 4)

| Symptom | Fix |
|---|---|
| `forge_mcp_disabled` | The Forge kill switch is off (`x_312987_portal.forge.mcp.enabled`). It covers the CLI and the MCP alike. Stop and tell the user; only an admin turns it on. Don't work around it |
| `forge_api_missing` | React Portal isn't installed, or too old to have the Forge API |
| `forge_route_missing`, or doctor's Forge API level too old | The instance's React Portal is older than this rpforge: update React Portal on the instance |
| Forge API level too new | Update rpforge: `npm i -g rpforge` |
| Global Helpers missing or old | 1.3.0+ for writes into an app and update set, 1.6.0+ for images, 1.7.0+ for `init --new-update-set`. An admin installs or upgrades the Global Helpers app |

## Workspaces

| Symptom | Fix |
|---|---|
| "No workspace here" | Run inside the folder with `forge.workspace.json`, or pass `--dir <folder>` |
| The workspace "tracks another instance" | Pass `--profile` for the instance the workspace was pulled from |
| "matches several profiles" | Pass `--profile` |
| Push refused: conflicts or conflict markers | `rpforge status`, then `rpforge resolve take-instance <key>`, `take-local` or `merge`; remove leftover `<<<<<<<` markers |
| Push refused: stale plan (409) | Files or the instance changed after the dry run. Run `rpforge push --no-interactive` again and push the new hash |
| `wrong_scope` | A record belongs to another application than the workspace's. Workspaces write only records of the portal's own application |
| Update set not in progress | The workspace's set was completed. Re-pull with another in-progress set of the portal's application: `rpforge pull --update-set "<name>"` |
| A push failed part way | Earlier chunks stay written and become the new base. Fix the cause, then `rpforge push --reprocess` (or a normal push) finishes the owed compiles and reprocess |
| A rename shows as a create plus a removal | Undo the hand edit and use `rpforge rename <from> <to>` |
| Untracked files in `status` | Files outside the folder format (for example notes in `components/`). Move them out, or ignore the note |

## Compile and runtime errors

| Symptom | Fix |
|---|---|
| `check` reports a compile error with file, line and column | Fix it locally and run `rpforge check` again; nothing was saved |
| `the module has no default-exported component` | `main.tsx` must `export default` a component (utilities still need a default export of something) |
| Unresolved import | Look the specifier up: `rpforge components get acme/order-card`, `rpforge api components:select`. Record imports need the component to exist and be compiled |
| `script_error` (line N) | A server script threw at line N. Remember `data` starts empty, `input` is untrusted, and the rules in [rules.md](rules.md) |
| "Cannot read properties of undefined" at runtime from compiled code | Usually a local named `exports`, `module` or `require` |
| An SVG stroke or fill is invisible | `var(--color-*)` used; switch to `var(--primary)` style tokens |
| A responsive element shows on the wrong breakpoint | Make the display variant important (`sm:block!`) |
| A compiled widget doesn't render right | A clean compile doesn't prove rendering. Ask the user to look at the draft in Studio's preview |

## Draft portals

A draft (inactive) portal is visible only in Studio previews; visitors get "Portal not found" until someone publishes
it in Studio. That's expected: rpforge never publishes.
