# The hard rules

Each rule comes from a real failure. `rpforge check` catches some of them; the rest are on you.

## Server code

### No array spread in server code

**Rule.** In `server.js` (and anything else that runs on the instance), don't use array spread: `[...a]`,
`f(...args)`, `out.push(...items)`. Use `a.concat(b)`, `a.slice()`, loops, or `Array.prototype.push.apply(out, items)`.
Don't test an array with `if (arr)`: use `arr && arr.length` or `Array.isArray(arr)`.

**Why.** The instance transpiles spread into a helper that checks its argument for truthiness. Inside some Promise
callbacks of the instance's runtime an empty array evaluates as falsy, so the helper throws "Invalid attempt to spread
non-iterable instance" on `[]`, and only on pages or records where the list happens to be empty.

### Follow the scoped runtime's limits

- `globalThis` is sealed: you can't add globals. Keep state in local variables.
- Promise callbacks run when the **outermost** script finishes, not inside your script. Don't build a server script
  around `then()` chains that must finish before `data` is returned.
- Blocked in scoped code: `gs.sleep` (even reading it throws), `gs.print`, `gs.getImpersonatingUserName()` (use
  `$sp.getUser().impersonatedBy`).
- No streaming: a server call returns one buffered response, and outbound HTTP reads whole bodies. For progress on long
  work, write progress to a record and watch it from the client (`useRecordWatch`); requests time out at about
  300 seconds.
- Script errors are caught for you and reported as `script_error` with your line number. Don't swallow errors with an
  empty `catch`: the user then sees nothing.
- Respect the owning application's JavaScript mode: ES5 (compatibility) apps parse only ES5 in `server.js`.

### `data` starts empty on every call

The client's `data` is never sent to the server, and the script always starts from `{}`. Put everything the script
needs in `input` (`server.update({ action: 'close', sysId })`), and treat `input` and URL params as untrusted: validate
ids (`/^[0-9a-f]{32}$/`), use `GlideRecordSecure` or `$sp.getRecord`, and check `canWrite()` before writing.

## Client code

### Never name anything `exports`, `module` or `require`

**Rule.** No local variable, parameter, destructured prop or import alias may be called `exports`, `module` or
`require`.

**Why.** The compiler turns each file into a CommonJS-style module and rewrites references to the file's own exported
constants as `exports.NAME`. A local `exports` shadows the module object and the component crashes at runtime with an
unrelated-looking error ("Cannot read properties of undefined"). `rpforge check` reports it (`reserved-name`).

```tsx
function Menu({ exports }) {}        // breaks
function Menu({ exportOptions }) {}  // works
```

### Theme colors in inline styles and SVG: `var(--card)`, never `var(--color-card)`

**Rule.** In inline `style` props, SVG `fill` / `stroke` and `styles.css`, use the theme tokens directly:
`var(--background)`, `var(--card)`, `var(--primary)`, `var(--muted-foreground)`, `var(--chart-1)` … `var(--chart-5)`.

**Why.** The Tailwind theme is declared `@theme inline`, so utilities like `bg-card` compile straight to `var(--card)`
and no `--color-*` variables exist at runtime. `var(--color-card)` resolves to nothing and the stroke or fill silently
disappears.

Related, for charts: Recharts' `<Customized>` and a `<Label>` inside `<Pie>` render nothing in the host. Use HTML
overlays or plain SVG children. Prefer `components:chart` (shadcn charts with the host's Recharts) over raw Recharts.

### Responsive display variants: make them important

**Rule.** When a widget shows or hides something by breakpoint with a display utility (`hidden sm:block`,
`max-sm:flex`, `sm:hidden`), write the variant as important: `hidden sm:block!`, `max-sm:flex!`.

**Why.** Every component build ships its own Tailwind layer, and same-named layers merge across stylesheets. A widget
injected later can re-emit `.hidden` or `.flex` and beat an earlier widget's `sm:block` at equal specificity. Newer
React Portal versions compile one utilities sheet per portal, but a component's own sheet is still used in Studio
previews and right after a save. The important form is safe everywhere. `rpforge check` reports these
(`display-variant`).

### Use the host's libraries

React Portal ships a fixed library set: React 19, TanStack Query / Table / Virtual, shadcn on Base UI, Tailwind v4,
sonner toasts, TipTap (rich text), CodeMirror 6 (code), Recharts 3 (charts), motion, dnd-kit and Lucide icons. Import
them through their registry modules (`components:*`, `utilities:*`). npm packages can't be imported, and you never
bundle a second copy of something the host provides.

### Layering and preferences

- Generic UI comes from the kit (`components:tabs`). Anything domain-aware built on it is its own primitive record
  (`components:acme/case-tabs`) that widgets import. Don't wire widgets straight to kit pieces for domain behavior, and
  don't bury reusable logic inside one widget: export hooks and helpers.
- Store your UI state (collapsed sections, chosen views) under your application's own user preferences or local
  storage keys. Never read or write the platform's own preferences (form tab settings, workspace layouts, list views).

### Don't hand-roll floating UI

Menus, popovers, dialogs and tooltips must render into the host's overlay layer. Use the kit's components, or
`createPortal(children, usePortalContainer())`, never `document.body`.

## Style

All code (components, server scripts, `portal.mjs`) uses the workspace's Prettier config, which `init` writes:
semicolons always, single quotes, 4-space indent (no tabs), 120 columns, es5 trailing commas, LF line endings. Never
the semicolon-free style some ServiceNow SDK samples use. `rpforge check` runs Prettier on changed files, and pushes
format what they write, so unformatted files show up as changes.

## Writes

- **Never publish.** No command publishes; portals stay inactive drafts until a person publishes in Studio.
- **Never delete.** `active: false` deactivates; records removed from the files are reported and left on the
  instance. Source files are deleted on the instance only with `--remove-files`.
- **Two steps.** Dry run, show the plan, then push the exact `--plan-hash`. A plan is refused if the files or the
  instance changed since.
- **`--force` only when asked.** It overwrites other people's instance changes (listed in the dry run with who and
  when) and needs `--yes --confirm <slug>`.
- **Don't edit `forge.workspace.json` or `.forge/` by hand.** They are rpforge's record of the base state. Commit the
  manifest with the files.
- **Update sets.** Pushes write into the workspace's update set, which must stay in progress. Don't switch the user's
  application or update set yourself; rpforge does it per request and restores it.
