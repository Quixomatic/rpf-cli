# rpforge

React Portal from the terminal. `rpforge` (alias `rpf`) keeps instance profiles and sign-in for ServiceNow instances
running React Portal, sets up new draft portals (`init`), works on portals as local files (pull, status, diff, resolve,
check, push), checks an instance's health, and runs the Forge MCP server for Claude Code and Claude Desktop.

Needs Node 24 or newer, and React Portal on the instance with Forge enabled (`x_312987_portal.forge.mcp.enabled`).

```sh
npm i -g rpforge
rpforge auth add dev --instance dev12345 --kind oauth-code
rpforge auth login dev
rpforge doctor
rpforge init                      # a new draft portal and its workspace, step by step
rpforge pull my-portal --update-set "My portal"
cd my-portal && rpforge status
claude mcp add forge -- rpforge mcp --profile dev
```

## Profiles

| Command | What it does |
|---|---|
| `rpforge auth add [name]` | Instance and sign-in, asked step by step or given as flags; verified against the instance |
| `rpforge auth list` | Profiles, the default (`*`), token state. Never secrets |
| `rpforge auth use <name>` | Sets the default profile |
| `rpforge auth remove <name>` | Deletes a profile and its secrets (`--yes` without a terminal) |
| `rpforge auth login [name]` | `oauth-code`: browser sign-in with PKCE. Other OAuth kinds: gets a token now |
| `rpforge auth logout [name]` | Revokes and forgets cached OAuth tokens |
| `rpforge auth status [name]` | Which profile and why, the sign-in, who Forge runs as |

Sign-in kinds: `basic`, `oauth-password`, `oauth-client`, `oauth-code`, `bearer`, `apikey`, `mtls`, `session`.
Secrets are read from stdin (`--password-stdin`), an environment variable (`--password-env NAME`), a `.env` file
(`--from-env-file`) or a hidden prompt, never from a plain flag.

Profiles live in `~/.rpforge/config.json` (`RPFORGE_HOME` moves it). Secrets and OAuth tokens live in
`~/.rpforge/credentials.enc`, encrypted with AES-256-GCM under a key kept in the OS keyring (Windows Credential
Manager, macOS Keychain, Linux Secret Service). Without a keyring (CI, containers), set `RPFORGE_KEY_SOURCE=env` and
`RPFORGE_ENCRYPTION_KEY` (32 random bytes, base64), or skip profiles entirely: `RP_INSTANCE`, `FORGE_AUTH`, `RP_USER`,
`RP_PASSWORD`, `RP_TOKEN`, … in the environment are a complete configuration.

Which profile a command uses: `--profile`, else `RPFORGE_PROFILE`, else (inside a workspace) the profile whose
instance the workspace tracks, else the default.

## New portals

`rpforge init` asks for the owning application, the update set (an existing one, or a new one), the name and slug, where to start from (a template, a copy of a portal, or empty), the layout, the theme (keep, a theme or preset, an editable copy, or one made from a brand color), brand, navigation and audience, and the local folder. It shows the instance's dry-run plan, creates the portal as a draft (never published), and pulls it into the folder. Every question has a flag (`rpforge init --help`); `--answers <file>` supplies them all (`--answers-schema` prints the format), `--no-interactive` never prompts, `--yes` accepts the plan, `--dry-run` stops after it.

```bash
rpforge init --no-interactive --app x_acme_hr --new-update-set --name "HR Portal" --brand-color "#2563eb" --yes
```

## Workspaces

A workspace is a folder holding one portal as files (`portal.mjs`, `components/`, `themes/`, `assets/`), its
`forge.workspace.json` (the base state of every record; commit it with the files) and a gitignored `.forge/`.
Commands find the workspace from the current folder upwards (or `--dir`), and pick the profile whose instance the
workspace tracks.

| Command | What it does |
|---|---|
| `rpforge pull [portal]` | A fresh pull into `<folder>/<slug>` (`--out` for an exact folder; the first pull needs `--update-set`), adopting a folder that has files, or a three-way re-sync of the current workspace. Read-only on the instance |
| `rpforge status` | Local changes, instance changes (who and when), conflicts, renames, untracked files |
| `rpforge diff [key…]` | Unified diffs for files, field diffs for `portal.mjs` records (`--against base|instance|local-instance`) |
| `rpforge resolve <take-instance|take-local|merge> <key…>` | Settles entries locally |
| `rpforge check` | Prettier, lint, the instance compile and the push dry run, without writing (`--tsc`, `--update-set`) |
| `rpforge push` | The dry run (the instance's plan and its hash), then, confirmed, exactly that plan. `--plan-hash <h>` pushes a plan seen earlier. `--force` overwrites instance changes and needs the portal slug typed back (`--confirm <slug>`, with `--yes` when nobody is at a terminal) |
| `rpforge rename <from> <to>` | Renames a record so a push updates it instead of creating a new one |
| `rpforge new component <ns>/<key>` | Scaffolds `components/@<ns>/<key>/` (`component.json`, `main.tsx`, an options schema for widgets, blocks and layouts); `--kind widget|primitive|block|layout|utility`. `check` compiles it, `push` creates it |

Where new workspaces go: `--dir`, else the profile's saved folder, else `./apps` when it exists, else the current
folder. Pushes never delete records and never publish.

## Lookups

Read-only, so agents (and you) look things up on the instance instead of relying on copies that go stale.

| Command | What it does |
|---|---|
| `rpforge portals` | Portals: slug, name, draft or live, owning app |
| `rpforge components [query]` | Search the component catalog (`--kind widget|primitive|block|layout|utility`, `--limit`) |
| `rpforge components get <ns/key>` | A component's import specifier, options schema, defaults, regions, exports |
| `rpforge docs <query>` | Search the React Portal guide and API reference on the instance |
| `rpforge docs read <path>` | Print a doc page (`--heading` for one section) |
| `rpforge api <symbol>` | Exact API reference: `useServer`, `components:card`, `components:app/record-form` |
| `rpforge themes` / `rpforge themes get <key>` | Themes and presets; a theme's tokens and stylesheet |
| `rpforge themes generate --color <c>` | A contrast-checked light and dark token set from a brand color, made locally (`--out tokens.json`) |

## Agent skills

rpforge ships two Claude Code skills: `react-portal` (the workspace loop, the folder and `portal.mjs` formats,
component conventions, the rules that keep code working on the instance) and `react-portal-theme` (designing themes).

| Command | What it does |
|---|---|
| `rpforge skills install` | Copies them into the project's `.claude/skills/` (`--global`: `~/.claude/skills/`) |
| `rpforge skills update` | Brings them up to this rpforge. A file you edited is left alone and reported (`--force` overwrites it, saving yours as `.orig`) |
| `rpforge skills list` | What ships, and what's installed where |

`.claude/skills/.rpforge-skills.json` records the version and each file's hash as written. `rpforge doctor` warns when
installed skills are older than the CLI.

## Agents and CI

`--json` prints one JSON document on stdout (for workspace commands, the same result object the Forge MCP's
`workspace_*` tools return). `--no-interactive` never prompts. `--yes` accepts confirmations. `--dry-run` (or
`FORGE_DRY_RUN=1`) turns every push into a dry run.

| Exit code | Meaning |
|---|---|
| 0 | ok |
| 1 | refused, failed, a check that isn't ok, or open conflicts (status, resolve) |
| 2 | usage or missing input |
| 3 | sign-in (401, login required, the credential store) |
| 4 | Forge is switched off on the instance, or the instance is incompatible |
| 5 | network |

## License

MIT (copyright TurboForge LLC) for this package. React Portal itself (the ServiceNow application) is a separate, proprietary product.
