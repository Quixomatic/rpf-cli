# Workspaces and `portal.mjs`

A workspace is one portal as files. `rpforge init` and `rpforge pull` write it; `rpforge push` sends it back.

## Folder layout

```text
hr-portal/
├── portal.mjs                pages, variants, side panels, menus, placements, audiences (pure data)
├── components/@<ns>/<key>/   one folder per component of the portal's application
│   ├── component.json        name, kind, description, tailwind, serverMode, placeable, active, regions, defaults
│   ├── main.tsx              the client code (default export = the component)
│   ├── server.js             the server script (widgets and layouts with a server)
│   ├── options.schema.json   the options form (JSON Schema)
│   ├── styles.css            author CSS (only when there is any)
│   └── *.ts, *.tsx, *.css    extra source files, imported with relative paths
├── themes/<key>/             theme.json, tokens.json, theme.css (a theme owned by the portal's application)
├── assets/                   images (png, jpeg, gif, webp, avif, ico, svg up to 2 MB) that the files name
├── forge.workspace.json      the manifest: the base state of every record. Commit it with the files
├── README.md, .gitignore, .prettierrc.json   local only, never pushed
└── .forge/                   gitignored: base snapshot, conflicts, the last plan, overwritten values
```

- Only records of the **portal's own application** are files. Components it uses from React Portal (the `app/*`
  primitives and widgets) or from other applications are references; the manifest records them as dependencies.
- Builds, releases and other derived records aren't files: the instance makes them on compile and reprocess.
- `.claude/`, `node_modules/`, `.git/` and `.forge/` are never part of the portal.
- A component's namespace and key can't change after it exists. To move one,
  `rpforge rename component:acme/old-card component:acme/new-card` copies the folder to the new key (a create on
  push) and marks the old one `"active": false`.

## `portal.mjs`

`export default { ... }`: pure data. No imports, logic, variables or comments (notes go in README.md); rpforge reads
it as a module, rewrites it on pull, and formats it with Prettier. Records are matched by natural key, never by
position, so reordering the file changes nothing; `order` fields decide the order.

```js
export default {
    slug: 'hr-portal',
    name: 'HR Portal',
    description: 'Employee self-service',
    app: 'x_acme_hr',
    updateSet: 'HR Portal (React Portal)',
    active: false,
    isDefault: false,
    isTemplate: false,
    roles: '',
    theme: 'hr-portal',
    layout: 'app-shell',
    home: 'home',
    settings: {
        contentWidth: '6xl',
        layoutOptions: { texture: 'plain', contentPadding: 'md' },
    },
    portalWidgets: [
        { c: 'app-sidebar', region: 'sidebar', order: 100, options: { brand: 'HR Portal', brandIcon: 'users' } },
        { c: 'app-header', region: 'header', order: 100, options: { sidebarTrigger: true } },
    ],
    pages: [
        {
            route: 'home',
            name: 'Home',
            order: 100,
            widgets: [
                {
                    key: 'welcome',
                    c: 'acme/welcome-card',
                    order: 100,
                    options: { title: 'Welcome' },
                },
                {
                    key: 'cases',
                    c: 'list-view',
                    order: 200,
                    options: { table: 'x_acme_hr_case', title: 'My cases', pageSize: 20, recordPage: 'record' },
                },
            ],
        },
        {
            route: 'record',
            name: 'Record',
            order: 200,
            contentWidth: 'full',
            widgets: [
                { key: 'header', c: 'record-header', order: 100 },
                { key: 'form', c: 'record-form', order: 200 },
            ],
            variants: [
                {
                    key: 'case',
                    name: 'Case',
                    order: 100,
                    condition: 'table=x_acme_hr_case',
                    widgets: [
                        {
                            key: 'layout',
                            c: 'split',
                            order: 100,
                            children: {
                                start: [{ key: 'form', c: 'record-form', order: 100 }],
                                end: [{ key: 'tabs', c: 'record-tabs', order: 100 }],
                            },
                        },
                    ],
                },
            ],
        },
    ],
    panels: [
        {
            key: 'help',
            title: 'Help',
            icon: 'circle-help',
            order: 100,
            widgets: [{ key: 'faq', c: 'acme/faq', order: 100 }],
        },
    ],
    menus: [
        {
            key: 'primary',
            name: 'Primary',
            items: [
                { page: 'home', label: 'Home', icon: 'house', order: 100 },
                { panel: 'help', label: 'Help', icon: 'circle-help', order: 200 },
                {
                    label: 'More',
                    order: 300,
                    children: [{ url: 'https://example.com/policies', label: 'Policies', order: 100, target: '_blank' }],
                },
            ],
        },
    ],
};
```

### Fields

- **Portal:** `slug`, `name`, `description`, `app` (owning scope), `updateSet` (where pushes write), `active` (leave
  it `false`: publishing happens in Studio), `roles` (comma-separated audience roles; empty = every signed-in user),
  `theme` (a theme key), `layout` (the default layout component), `home` (a page route), `settings`
  (`contentWidth`, `layoutOptions`, …), `nav`, `availableFor` / `notAvailableFor` (user criteria by name).
- **Component references** (`c`, `layout`): React Portal's own `app/*` components drop the `app/` prefix
  (`'list-view'` is `app/list-view`); everything else is `<ns>/<key>` (`'acme/welcome-card'`).
- **Placements** (`portalWidgets` on every page, `widgets` on pages, variants and panels):
  `{ key, c, region?, order, active?, roles?, options?, layout?, style?, visibility?, classes?, children?, availableFor?, notAvailableFor? }`.
  `region` defaults to `main` (or, for children, the zone they're listed under). `key` is stable and unique within its
  page, variant, panel or the portal: give every new placement one. `children` maps a block's drop zones to
  placements.
- **Pages:** `{ route, name, title?, order, active?, roles?, defaultPanel?, layout?, contentWidth?, layoutOptions?, widgets, variants? }`.
  Routes can have params (`orders/:id`).
- **Page variants:** `{ key, name, title?, order, active?, roles?, condition, defaultPanel?, layout?, contentWidth?, layoutOptions?, widgets }`.
  The first matching variant (by `order`) replaces the page's placements. Conditions test URL params
  (`table=x_acme_hr_case`). Read `rpforge docs read concepts/page-variants` for the operators.
- **Side panels:** `{ key, title, icon?, pages?, width?, body?, roles?, order, active?, widgets }`. `pages` lists
  routes (none = every page); `body: 'full'` gives the widgets the whole panel.
- **Menus:** `{ key, name, items }`. An item is one of `page` (a route), `panel` (a panel key), `route`, `url`, or a
  group with `children`, plus `label`, `icon` (Lucide name), `order`, `active?`, `roles?`, `tooltip?`,
  `match: 'exact'`, `target`, `badge`, `condition`, `availableFor`.
- **Audiences:** `roles` everywhere is a comma-separated string. `availableFor` / `notAvailableFor` name user criteria
  records; a push makes the links match the list (the criteria records themselves are never changed).
- **Removing something:** set `active: false` and push. Deleting the entry from the file only reports it as removed
  locally; nothing on the instance is deleted.

Layouts own regions (`header`, `sidebar`, `main`, …) and options (`layoutOptions`). Look them up:
`rpforge components --kind layout` and `rpforge components get app/app-shell`.

## Themes in a workspace

`themes/<key>/theme.json` (`key`, `name`, `source`, `order`, `active`, `description`) and `tokens.json`
(`{ "light": {...}, "dark": {...} }`). A new folder plus `theme: '<key>'` in `portal.mjs` creates the theme on push.
Presets and themes of other applications are referenced by key only. See the `react-portal-theme` skill.

## Images

Files in `assets/` become images of the portal's application, referenced by file name (`logo: '/hr-logo.svg'`). SVGs
with scripts, event handlers, external references or DOCTYPE declarations are refused. Image writes need Global
Helpers 1.6.0+.
