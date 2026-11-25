---
name: react-portal
description: Build and change React Portal portals on a ServiceNow instance with the rpforge CLI. Covers new draft portals (rpforge init), local workspaces (pull, status, diff, check, push), components (widgets, primitives, blocks, layouts, utilities) written as main.tsx, server.js and options.schema.json, and portal.mjs pages, menus, side panels and placements. Use it when the user works in a React Portal workspace (forge.workspace.json, portal.mjs, components/@ns/key folders), mentions rpforge, React Portal or Forge, or asks for a ServiceNow portal, page or widget built with React.
---

# React Portal with rpforge

React Portal is a ServiceNow application that serves React 19 portals. A portal is made of records on the instance:
pages, page variants, side panels, menus, placements, a theme, and **components**, which are React code compiled on
the instance. `rpforge` is the CLI that brings a portal into local files (a **workspace**), lets you edit it with
ordinary tools, and pushes the changes back through the instance's Forge API, as the signed-in user, with their roles.

Read the reference pages when the task needs them:

- [references/cli.md](references/cli.md): every command, the flags agents use, JSON output, exit codes.
- [references/workspace.md](references/workspace.md): the folder layout and the `portal.mjs` format.
- [references/components.md](references/components.md): component kinds and files, `@portal/runtime`, the host kit.
- [references/rules.md](references/rules.md): the hard rules, each with the failure it prevents. **Read before writing code.**
- [references/troubleshooting.md](references/troubleshooting.md): sign-in errors, the kill switch, stale plans, conflicts.
- Themes: the `react-portal-theme` skill.

## Ground rules

- **Drafts only. Never publish.** rpforge has no publish command. New portals are inactive drafts; a person with the
  publish capability publishes in Studio (Portals activity). Don't try to set `active: true` on a portal.
- **Never delete.** Pushes never delete records. To remove a page, placement, panel, variant or menu item, keep it in
  `portal.mjs` with `active: false`. Extra source files are deleted on the instance only when listed in
  `--remove-files`.
- **Every write is two steps.** Run the dry run, show the user the plan (what's created, updated, deactivated, the
  target application and update set), and only then write that exact plan with its hash. Don't add `--yes` on the
  user's behalf for anything beyond what they asked for.
- **`--force` overwrites other people's instance changes.** Use it only when the user asks, and only with
  `--yes --confirm <slug>`.
- **Don't route around Forge.** If the kill switch is off (`forge_mcp_disabled`, exit code 4), stop and tell the user;
  an admin turns it back on. Don't fall back to other APIs.
- **Commit the files and `forge.workspace.json` together.** The manifest holds the base state the files were written
  against.

## 1. Set up and check

```sh
rpforge auth add dev --instance dev12345 --kind oauth-code
rpforge auth login dev
rpforge doctor
```

`rpforge doctor` (add `--json` to parse it) checks the sign-in, the kill switch, the user's Studio capabilities
(`author` writes component code, `design` writes portals, pages and themes), and compatibility:

- **Forge API level.** The instance reports a level and rpforge speaks a range. Below the range: React Portal on the
  instance needs an update. Above it: update rpforge (`npm i -g rpforge`).
- **Global Helpers** (a small global-scope companion app): 1.3.0+ to write into an application and update set, 1.6.0+
  for images, **1.7.0+ to create a new update set** (`init --new-update-set`).

Profiles: `rpforge auth list`, `rpforge auth use dev`, `rpforge auth status`. Inside a workspace, rpforge picks the
profile whose instance the workspace tracks; `--profile` overrides.

## 2. A new portal: `rpforge init`

`init` asks for the owning application, the update set, name and slug, the starting point (a template, a copy of a
portal, or empty), layout, theme, brand, navigation and audience, then the local folder. It writes nothing until the
plan is confirmed. As an agent, run it in two steps:

```sh
rpforge init --no-interactive --app x_acme_hr --new-update-set --name "HR Portal" --brand-color "#2563eb"
rpforge init --no-interactive --app x_acme_hr --new-update-set --name "HR Portal" --brand-color "#2563eb" --yes --request-id hr-portal-1
```

- The first run is the dry run: it prints the instance's plan and how to create it. Show the plan to the user.
- The second run (same answers plus `--yes`) creates the draft and pulls it into `./hr-portal` (or `apps/hr-portal`
  when the folder has `apps/`; `--out` picks the folder). Use a fixed `--request-id`: a retry with the same id replays
  instead of creating a second portal.
- A missing answer is exit code 2 naming the flag. `rpforge init --answers-schema` prints the answers file format;
  `rpforge init --answers init.json --no-interactive` takes them all from a file.
- The owning application can't be React Portal itself or Global: React Portal's own portals belong to its demo seed
  and can't be workspaces. Pick (or ask for) the customer's scoped application.

## 3. An existing portal: `rpforge pull`

```sh
rpforge portals
rpforge pull hr-portal --update-set "HR Portal (React Portal)"
```

The first pull needs the in-progress update set (of the portal's application) that pushes will write into. Pulling
again inside the workspace re-syncs it three ways: instance changes come in, local changes stay, conflicts are left
for `rpforge resolve`. A pull never writes to the instance.

## 4. The loop

1. **Look before you build.** Reuse what exists (see "Look it up live" below).
2. **Edit files.** `portal.mjs` for structure, `components/@<ns>/<key>/` for code, `themes/<key>/` for the theme. New
   component: `rpforge new component acme/order-card --kind widget` (kinds: widget, primitive, block, layout,
   utility).
3. **`rpforge status`**: local changes, instance changes made meanwhile (who and when), conflicts, untracked files.
   `rpforge diff page:home` shows one entry; `rpforge diff --against instance` compares with the instance now.
4. **`rpforge check`**: Prettier, a lint for the hard rules, the instance compiling every changed component (nothing
   saved), and the push dry run. Fix everything it reports. `rpforge check --tsc` adds a type check.
5. **Push in two steps:**

    ```sh
    rpforge push --no-interactive
    rpforge push --plan-hash 3f9c2a7e
    ```

    The first command prints the plan and its `planHash`. After the user agrees, the second writes exactly that plan.
    If anything changed in between (files or instance), it's refused: run the dry run again.
6. Commit the files and `forge.workspace.json`.

Conflicts: `rpforge resolve take-instance page:home`, `rpforge resolve take-local page:home` or
`rpforge resolve merge page:home`. Renames that keep the record (and its sys_id):
`rpforge rename page:pipeline page:deals`. Never rename by editing keys by hand: that reads as a new record plus a
removed one.

Pushes write into the portal's application and the workspace's update set (each request switches, verifies, writes and
restores the user's own picker). Compiles and one reprocess run in the same request, so the update set stays
self-sufficient.

## 5. Look it up live

The instance is the source of truth for what exists: its catalog and docs change with each React Portal upgrade, so
look them up instead of guessing.

```sh
rpforge components --kind primitive
rpforge components record form
rpforge components get app/record-form
rpforge docs server script
rpforge docs read authoring/server-script
rpforge api useServer
rpforge api components:card
```

- `components` searches the catalog (default 100 results; `--limit`, `--kind`). `components get` shows a component's
  import specifier, options schema, defaults, regions and exports.
- `docs` searches the React Portal guide and API reference on the instance; `docs read <path>` prints a page
  (`--heading` for one section). Good starting pages: `primitives/overview`, `concepts/component-kinds`,
  `authoring/client-script`, `authoring/server-script`, `authoring/options`, `authoring/styling`,
  `runtime-api/overview`, `runtime-api/host-kit`.
- `api` gives the exact signature of a hook, kit module or record component. Check it before importing anything.

Every lookup is read-only and takes `--json`.

## 6. The hard rules (summary)

Details and reasons in [references/rules.md](references/rules.md).

- Server code (`server.js`): **no array spread** (`[...a]`, `f(...args)`, `push(...x)`); use `concat` or loops, and
  test arrays with `arr && arr.length`. Follow the owning application's JavaScript mode (ES5 apps: `var`, no arrows).
- Never name a local, parameter or prop `exports`, `module` or `require`.
- Inline styles and SVG use `var(--card)`, `var(--primary)`, `var(--chart-1)`; there are **no `--color-*`
  variables**.
- Responsive display variants: write `sm:block!` / `max-sm:flex!` (important) when a widget toggles `hidden` / `block`
  / `flex` by breakpoint. `rpforge check` flags them.
- Prettier style: semicolons, single quotes, 4 spaces, 120 columns, es5 trailing commas, LF.
- Use the host's libraries (React 19, TanStack, shadcn on Base UI, Tailwind v4, TipTap, CodeMirror, Recharts, motion,
  dnd-kit) through their registry modules; npm packages can't be imported.
- Server scripts start with an empty `data` on every call; the client's data is never sent back. Put what the script
  needs in `input`.
- Never publish, never delete; two-step writes; `--force` only when asked.
