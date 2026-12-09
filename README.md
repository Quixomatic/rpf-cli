<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/react-portal-lockup-on-dark.svg">
    <img src="./assets/react-portal-lockup.svg" alt="React Portal" height="56">
  </picture>
</p>

# rpf

React Portal from the terminal. React Portal is a ServiceNow application for building portals with React. The
application is a paid product, sold separately; the rpf tools that work with it are free and MIT-licensed.

`rpf` (alias `rpforge`, npm package `@quixomatic/rpf`) works with ServiceNow instances that run React Portal: instance
profiles and sign-in, new draft portals, portals as local files you edit and push, a local preview with live data
(`rpf dev`), app packs onto other instances, live lookups and data discovery, built-in Claude Code skills, health
checks, and the Forge MCP server (`rpf mcp`). Forge, the local agent workspace, is an optional add-on (`rpf forge`).

Every call runs as your ServiceNow user through the instance's Forge API, so your React Portal roles apply. rpf never
publishes a portal and never deletes a record.

## Requirements

- Node 24 or newer.
- A ServiceNow instance with React Portal installed and Forge enabled, and a user with a React Portal Studio role.

## Install

```sh
npm i -g @quixomatic/rpf
```

## Usage

**React Portal sign-in** is the easiest way in: React Portal installs a public OAuth client (`react-portal-forge-mcp`,
PKCE, redirect `http://localhost:8765/callback`) on every instance, so `rpf auth add <instance URL> --oauth` needs
nothing else. The profile is named after the host; `--login` signs in right away (prompts ask instead), and
`--client-id` / `--redirect-uri` switch to an OAuth client of your own. The instance is checked first: one without
React Portal's client (not installed, or too old) stops with "This instance doesn't have React Portal's sign-in
client" (exit 4), and the interactive `rpf auth add` falls back to the other choices (your own OAuth client, a
password…). The other kinds (`--kind basic`, `oauth-password`, `oauth-client`, …) are unchanged.

```sh
rpf auth add https://acme-dev.service-now.com --oauth --login   # React Portal sign-in: just the URL, then the browser
rpf doctor

rpf init                                  # a new draft portal and its local workspace, step by step
cd hr-portal
rpf status                                # local changes, instance changes, conflicts
rpf check                                 # format, lint, the instance compile, the push dry run
rpf push                                  # the dry run, then the confirmed push of exactly that plan
rpf dev                                   # preview the portal locally; saving a file updates the page

rpf new component x_acme_hr/case-card     # scaffold a component in the workspace
rpf catalog "grid of records"             # what already exists that you can reuse
rpf data query incident "active=true^priority<=2"

rpf seed ./hr-portal --profile test       # an app pack onto another instance (plan first)
rpf skills install                        # the agent skills into .claude/skills
claude mcp add forge -- rpf mcp --profile dev
```

## Commands

| Command | What |
|---|---|
| `auth add \| list \| use \| remove \| login \| logout \| status` | Profiles: an instance and a sign-in (`basic`, `oauth-password`, `oauth-client`, `oauth-code`, `bearer`, `apikey`, `mtls`, `session`). Secrets are encrypted at rest under a key in the OS keyring |
| `doctor` | Node, Prettier, git, the credential store, the profile, and the instance (kill switch, roles, versions, Forge API level) |
| `init` | A new draft portal in an application and update set you pick, pulled into a workspace. Every question has a flag; `--component` makes a component-only workspace |
| `pull`, `status`, `diff`, `resolve`, `check`, `push`, `rename` | The workspace loop: one portal as files (`portal.mjs`, `components/`, `themes/`, `assets/`), three-way status, two-step pushes with plan hashes |
| `new component <ns>/<key>` | Scaffolds a component folder with every file its kind needs (a widget: `main.tsx` with `useServer`, `server.js`, `options.schema.json`, `styles.css`, `component.json`); `--from <example>` starts from an example |
| `orient` | What an agent should know before working: the hard rules, the workspace, the instance, the component anatomy, the examples, a catalog summary and a reading list; `--topic <id>` expands one block |
| `examples`, `examples show <id> [file]`, `examples copy <id>` | Small, complete React Portal setups in the exact workspace formats |
| `seed <pack>` | Puts an app pack onto an instance that doesn't have its portal yet: preflight, one plan, then the empty draft and the push, all in the target update set |
| `portals`, `components`, `docs`, `api`, `themes` | Read-only lookups on the instance; `themes generate` makes contrast-checked tokens from a brand color locally |
| `catalog [words...]` | Search everything you can reuse (the host kit and every component) by meaning, with synonyms |
| `patterns [intent...]`, `patterns show` | How the portals already build a page or a piece, and a pattern's example page live |
| `usage <component>` | Where a component is placed, with each placement's options |
| `data tables \| table \| query \| sample \| relations \| stats \| graphql` | ServiceNow data as you, read-only: find tables, describe one, run a validated encoded query (terms on fields that don't exist are flagged), sample records, relations, counts, GraphQL queries |
| `plan check <file>`, `plan item <item> <status>` | Check a plan file the way Forge does before approval, and record parity checklist results |
| `refs list \| add \| capture \| show \| set \| remove \| compare \| facts` | Design references in `references/` (never pushed): capture a page, compare it with a route of the running `rpf dev` (source values, computed styles, pixels) |
| `reuse` | How much of a build reused existing components |
| `annotations list \| show <id>` | What the user pointed at in the preview and wants changed |
| `skills install \| update \| list` | The built-in `react-portal` and `react-portal-theme` skills for Claude Code |
| `dev` | A local preview of the workspace's portal: components compiled on your machine, live instance data through a session rpf holds, saving a file updates the page. A diagnostics dock shows problems, staged server scripts, server calls, record watch and caches |
| `preview [route]` | Opens a route of the running `rpf dev` server in a browser rpf controls (read-only), waits until it's idle, and reports problems, console errors and server calls; `--screenshot`, `--a11y`, `--snapshot` (text lines with refs; `--interactive`, `--scope <selector>`), `--show`, `--attach <cdp url>` |
| `mcp` | The Forge MCP server on stdio, with a profile's settings (see [rpf-mcp](https://github.com/Quixomatic/rpf-mcp) for the tools) |
| `forge [dir]` | Forge, the local agent workspace, in your browser. Needs the add-on (below) |
| `update` | Updates rpf (npm, pnpm, bun or yarn, whichever installed it); `--check` only reports |

`rpf <command> --help` lists every flag. For agents and CI: `--json` (one JSON document on stdout),
`--no-interactive`, `--yes`, `--dry-run`, and fixed exit codes (0 ok, 1 refused or failed, 2 usage, 3 sign-in,
4 Forge off or incompatible, 5 network). `--profile`, `--instance` and `--dir` pick the instance and workspace; the
profile otherwise comes from `RPFORGE_PROFILE`, the workspace's instance, or the default profile.

## Forge (add-on)

`rpf forge` opens Forge, a local agent workspace for React Portal projects (chats with Claude, a live preview, plans,
references, diffs and pushes), in your browser. Forge ships separately as
[`@quixomatic/rpf-forge`](https://github.com/Quixomatic/rpf-forge), installed next to rpf:

```sh
npm i -g @quixomatic/rpf-forge
rpf forge ./hr-portal
```

When the add-on is missing, `rpf forge` offers to install it (with `--json`, without a terminal or in CI it prints
the install command instead). The rest of rpf, `rpf mcp` and `rpf dev` included, works without it. Keep the two at
the same version; when the add-on doesn't match, rpf says which one to update. There is also a desktop app,
[React Portal Forge](https://github.com/Quixomatic/rpf-desktop), which bundles both.

## Documentation

The full guide ships with React Portal on your instance, in the Studio section of the React Portal docs, or from the
terminal:

```sh
rpf docs read studio/rpforge
rpf docs read studio/rpf-dev
rpf docs read studio/forge-mcp
```

## Compatibility

The instance reports a Forge API level, and rpf checks it on every command: an older React Portal is refused with
"update React Portal on the instance", a newer one gets a warning to update rpf. `rpf doctor` shows both. rpf 1.x
speaks Forge API level 1 (React Portal 1.53.0 or later); some features (examples, discovery) need newer React Portal
versions and say so. What changed: [CHANGELOG.md](./CHANGELOG.md).

## How it fits

| Repository | npm | What |
|---|---|---|
| [rpf-core](https://github.com/Quixomatic/rpf-core) | `@quixomatic/rpf-core` | The shared core, TypeScript source |
| [rpf-dev-host](https://github.com/Quixomatic/rpf-dev-host) | `@quixomatic/rpf-dev-host` | The browser host behind `rpf dev` |
| [rpf-mcp](https://github.com/Quixomatic/rpf-mcp) | bundled in `@quixomatic/rpf` (not on npm) | The Forge MCP server |
| [rpf-cli](https://github.com/Quixomatic/rpf-cli) (this one) | `@quixomatic/rpf` | The `rpf` command |
| [rpf-forge](https://github.com/Quixomatic/rpf-forge) | `@quixomatic/rpf-forge` | `rpf forge`, the local agent workspace (add-on) |
| [rpf-desktop](https://github.com/Quixomatic/rpf-desktop) | not on npm | React Portal Forge, the desktop app |

The CLI bundles rpf-core, rpf-mcp and the rpf-dev-host build, so `@quixomatic/rpf` is the one package most people
install. Forge is an add-on installed next to it. The desktop app bundles rpf and rpf-forge. All public packages are
released in lockstep with the same version (1.x).

## Contributing / development

The rpf repositories are developed side by side in one folder, linked by a pnpm workspace:

```yaml
# pnpm-workspace.yaml, in the folder that holds the checkouts
packages:
  - rpf-core
  - rpf-dev-host
  - rpf-mcp
  - rpf-cli
  - rpf-forge
  - rpf-desktop
nodeLinker: hoisted
```

`pnpm install` at the workspace root links them; dependencies between the packages are `workspace:*` (publishing
replaces them with the exact version). The package scripts run with Bun, so install Bun 1.4+ as well. `pnpm dev
<command>` runs rpf from source; `pnpm dev forge` runs the linked rpf-forge server sources with its built client
(`dist/app`, from `pnpm build` in rpf-forge).

**Dev vs official.** A source or workspace run is the *dev identity* (`RPFORGE_IDENTITY=dev`): its rpf home is
`~/.rpforge-dev`, so its profiles, credentials, Forge lock and port, chats and caches never touch the official install's
`~/.rpforge`, and it never updates itself from npm (`rpf update` refuses; Forge's update button is off). Both can run
at once:

| | Official | Dev |
|---|---|---|
| Command | `rpf` / `rpforge` (npm install) | `pnpm dev <command>` here, or `pnpm rpf-dev <command>` at the workspace root (the built `dist/cli.mjs`) |
| Forge | `rpf forge` | `pnpm rpf-dev forge` (its own lock and port) |
| rpf home | `~/.rpforge` | `~/.rpforge-dev` (`RPFORGE_HOME` may point at another dev home, never at `~/.rpforge`) |
| Updates | `rpf update`, Forge's update button | none: `git pull` and `pnpm build` |

`pnpm rpf-dev:seed` at the workspace root copies your instance profiles and credentials into the dev home once (it
only reads `~/.rpforge`). Folders outside the rpf home are shared on purpose: `~/rpf-projects` (new projects) and
Claude Code's `~/.claude` (where `rpf skills install` writes).

- **Imports.** This repository's own code is imported through the `#src/*` alias (package.json
  `"imports": { "#src/*": "./src/*" }` plus the matching tsconfig `paths`), never through `../` chains. Other packages
  are imported by name, e.g. `@quixomatic/rpf-core/workspace/push.ts`.
- **Style.** Prettier with the shared `.prettierrc.json`: semicolons, single quotes, 4 spaces, 120 columns. JSDoc on
  every function.
- **Changelog.** Every change gets a `CHANGELOG.md` entry.
- **Synced files.** The logo files in `assets/` are copies from the React Portal application (listed in
  `.sync-manifest.json`); `pnpm sync:check` fails on hand edits.

Scripts:

| Script | What |
|---|---|
| `pnpm build` | Builds `dist/cli.mjs` (rpf-core and rpf-mcp bundled in) and copies the skills, the examples and the dev host build |
| `pnpm dev <command>` | Runs rpf from source, as the dev identity (`~/.rpforge-dev`, no self-update) |
| `pnpm test` | The unit and command tests |
| `pnpm test:dist` | The same tests against the built `dist/` |
| `pnpm typecheck` | `tsc --noEmit` |
| `pnpm check:pack` | Builds and checks the npm tarball |
| `pnpm test:mcp`, `test:workspace`, `test:live` | MCP and workspace tests (`test:live` uses the configured instance) |
| `pnpm sync:check` | Checks that the synced files are untouched |

## License

MIT © TurboForge LLC (see [LICENSE](./LICENSE)). React Portal itself, the ServiceNow application, is a separate
proprietary product: its component records are fetched from your instance with your own rights and are never part of
this package. The `rpf dev` host bundles React, Base UI, lucide, TanStack, sonner, cva, clsx, tailwind-merge, dnd-kit,
Recharts, CodeMirror and TipTap, under their own licenses (MIT, ISC, Apache-2.0 for cva, BSD-3-Clause parts in
Recharts' d3 build); their notices are in `assets/dev-host/THIRD_PARTY_NOTICES.txt`. The React Portal logo in the
host kit is a trademark: the license covers the code, not the mark for use in other products.
