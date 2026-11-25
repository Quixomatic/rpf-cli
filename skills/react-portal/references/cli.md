# rpforge command reference

`rpforge` (alias `rpf`) needs Node 24 or newer. `rpforge --help` and `rpforge <command> --help` list every flag; this
page covers what an agent needs.

## Global flags

They work before or after the command.

| Flag | Meaning |
|---|---|
| `-p, --profile <name>` | The profile to use (else `RPFORGE_PROFILE`, the workspace's instance, the default) |
| `--dir <folder>` | The workspace folder (default: the current folder and its parents); for a new pull, where it goes |
| `--json` | One JSON document on stdout, progress on stderr |
| `--no-interactive` | Never prompt: a missing answer is exit code 2 naming the flag that supplies it |
| `-y, --yes` | Accept plans and confirmations |
| `--dry-run` | Every write becomes a dry run |
| `-q, --quiet` | No progress output |
| `--no-color`, `--debug` | Plain output; stack traces on errors |

Without a terminal (an agent's shell, CI) rpforge never prompts, the same as `--no-interactive`.

## JSON and exit codes

With `--json` every command prints `{ "ok": true, "command": "...", ... }`. Workspace commands include `profile` and
`instance` and the same result object the Forge MCP's `workspace_*` tools return. Errors are
`{ "ok": false, "command": "...", "error": { "code", "message", "details" } }`.

| Exit code | Meaning |
|---|---|
| 0 | ok |
| 1 | refused, failed, a check that isn't ok, or open conflicts |
| 2 | usage or missing input |
| 3 | sign-in (401, login required, the credential store) |
| 4 | Forge is switched off on the instance (the kill switch), or the instance is incompatible |
| 5 | network |

## Profiles and health

| Command | What it does |
|---|---|
| `rpforge auth add dev --instance dev12345 --kind oauth-code` | Adds a profile. Kinds: `basic`, `oauth-password`, `oauth-client`, `oauth-code`, `bearer`, `apikey`, `mtls`, `session`. Secrets come from stdin, an environment variable or a hidden prompt, never a plain flag |
| `rpforge auth login dev` | Browser sign-in (oauth-code), or fetches a token now (other OAuth kinds) |
| `rpforge auth list` | Profiles and token state, never secrets |
| `rpforge auth use dev` | Sets the default profile |
| `rpforge auth status` | Which profile and why, who Forge runs as |
| `rpforge auth logout dev` | Revokes and forgets cached OAuth tokens |
| `rpforge doctor` | Local and instance health: sign-in, kill switch, capabilities, Forge API level, Global Helpers version, Prettier, installed skills. `--quick` skips the version checks |

Without a profile store (CI), the environment is a complete configuration: `RP_INSTANCE`, `FORGE_AUTH`, `RP_USER`,
`RP_PASSWORD`, `RP_TOKEN` and so on.

## New portals

`rpforge init` is a wizard; every question has a flag (`rpforge init --help`).

| Command | What it does |
|---|---|
| `rpforge init --no-interactive --app x_acme_hr --update-set "HR Portal (React Portal)" --name "HR Portal"` | The dry run: the instance's plan. Nothing is written |
| `rpforge init --no-interactive --app x_acme_hr --update-set "HR Portal (React Portal)" --name "HR Portal" --yes --request-id hr-1` | Creates the draft, pulls it into a workspace. The same `--request-id` on a retry replays instead of duplicating |
| `rpforge init --no-interactive --app x_acme_hr --new-update-set --name "HR Portal" --dry-run` | Plans a new update set too (needs Global Helpers 1.7.0+) |
| `rpforge init --answers-schema` | The JSON schema of an answers file |
| `rpforge init --answers init.json --no-interactive --yes` | Every answer from a file |
| `rpforge init --save-answers init.json --no-interactive --app x_acme_hr --name "HR Portal"` | Writes the answers (no secrets) for reuse on another instance |

Useful answer flags: `--from template|portal|empty`, `--source <portal>`, `--pages all|none|<routes>`,
`--layout <uid>`, `--theme <key>`, `--theme-copy`, `--brand-color <color>`, `--brand-icon <lucide name>`,
`--footer <text>`, `--roles <list>`, `--out <folder>`, `--no-pull`, `--no-git`.

## Workspaces

| Command | What it does |
|---|---|
| `rpforge pull hr-portal --update-set "HR Portal (React Portal)"` | A fresh pull into `<folder>/<slug>` (`--out` for the exact folder). Inside a workspace, `rpforge pull` re-syncs it three ways. Read-only on the instance |
| `rpforge pull hr-portal --out ./hr --mode adopt --update-set "HR Portal (React Portal)"` | Adopts a folder that already has files (nothing overwritten; the instance becomes the base) |
| `rpforge status` | Local changes, instance changes (who and when), conflicts, renames, untracked files. Exit 1 with open conflicts |
| `rpforge diff` | Unified diffs for files, field diffs for `portal.mjs` records |
| `rpforge diff page:home --against instance` | One entry against the instance now (`base`, `instance`, `local-instance`) |
| `rpforge resolve take-instance page:home` | The instance's version wins |
| `rpforge resolve take-local page:home` | Yours wins; the next push writes it over the instance |
| `rpforge resolve merge components/@acme/order-card/main.tsx` | Files through `git merge-file`, records field by field |
| `rpforge check` | Prettier, the lint, the instance compile of changed components, the push dry run. Writes nothing |
| `rpforge check --tsc` | Adds `tsc --noEmit` over the components with the host's types (informational) |
| `rpforge check --update-set` | Adds update-set coverage (needs read access to update sets, normally admin) |
| `rpforge push --no-interactive` | The dry run: the plan and its `planHash` |
| `rpforge push --plan-hash 3f9c2a7e` | Writes exactly that plan; refused if anything changed since |
| `rpforge push --yes` | Dry run, then push it if it succeeds (only when the user asked for a direct push) |
| `rpforge push --force --yes --confirm hr-portal` | Makes the instance match the files, overwriting instance changes (listed in the dry run, saved under `.forge/overwritten/`). Only when the user asks |
| `rpforge push --remove-files components/@acme/order-card/old-row.tsx` | Also deletes those source files on the instance |
| `rpforge push --reprocess` | Finishes an interrupted push (owed compiles and the reprocess) |
| `rpforge rename page:pipeline page:deals` | Renames a record so the push updates it (same sys_id) |
| `rpforge new component acme/order-card --kind widget` | Scaffolds `components/@acme/order-card/` in the house style |

Keys, as `status` lists them: `page:<route>`, `variant:<route>#<key>`, `panel:<key>`, `menu:<key>`,
`item:<menu>/<label>`, `placement:<owner>/<key>`, `component:<ns>/<key>`, `theme:<key>`, or a file path.

## Lookups (read-only)

| Command | What it does |
|---|---|
| `rpforge portals` | Portals: slug, name, draft or live, owning app |
| `rpforge components order` | Search the component catalog (name, unique id, description) |
| `rpforge components --kind primitive --limit 300` | Every primitive (`widget`, `primitive`, `block`, `layout`, `utility`) |
| `rpforge components get app/record-list` | Import specifier, options schema, defaults, regions, exports |
| `rpforge docs page variants` | Search the guide and API reference: path, title, snippet |
| `rpforge docs read concepts/page-variants` | Print a page |
| `rpforge docs read authoring/styling --heading "Cascade layers"` | Print one section |
| `rpforge api useTableQuery` | Exact API reference for a hook or function |
| `rpforge api components:dialog` | A host-kit module and its exports |
| `rpforge api components:app/record-form` | A record component's props |
| `rpforge themes` | Themes and presets, which portals use them |
| `rpforge themes get ocean-breeze` | A theme's `tokens.json` and `theme.css` |
| `rpforge themes generate --color "#2563eb"` | Contrast-checked light and dark tokens from a brand color, made locally |

## Skills and the MCP server

| Command | What it does |
|---|---|
| `rpforge skills install` | Copies these skills into the project's `.claude/skills/` |
| `rpforge skills install --global` | Into `~/.claude/skills/` |
| `rpforge skills update` | Brings installed skills up to this rpforge; files you edited are reported and left alone |
| `rpforge skills update --force` | Overwrites edited files, saving yours as `<file>.orig` |
| `rpforge skills list` | What ships, and what's installed where |
| `rpforge mcp --profile dev` | The Forge MCP server on stdio (`claude mcp add forge -- rpforge mcp --profile dev`) |
