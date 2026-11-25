# Components

Every piece of portal code is a component record, compiled on the instance. In a workspace each one is a folder,
`components/@<ns>/<key>/`. Scaffold new ones with `rpforge new component acme/order-card --kind widget`;
`rpforge check` compiles them on the instance without saving; `rpforge push` creates them.

## Kinds

| Kind | For | Placed on pages? | Server script? | Imported as |
|---|---|---|---|---|
| `widget` | Content an admin drops on a page | yes | yes (`serverMode`) | `components:<ns>/<key>` (renders as an embedded instance) |
| `block` | Structure with drop zones (columns, grids, sections) | yes, and nests | no | `components:<ns>/<key>` |
| `layout` | The frame around pages: renders regions | chosen on the portal or page | optional | not importable |
| `primitive` | A building block other components compose (a field, a list, a dialog) | never | no | `components:<ns>/<key>` |
| `utility` | Code without UI (hooks, fetchers, formatting) | never | no | `utilities:<ns>/<key>` |

Choosing: something an admin places is a widget; page structure with zones is a block; anything two widgets would
share is a primitive (UI) or a utility (logic). Keep logic out of single widgets: export hooks and helpers from a
utility or primitive so other components can import them.

Namespace and key: lowercase letters, digits and dashes, starting with a letter. Use the customer's own namespace
(`acme`), never `app` (React Portal's).

## Files

| File | Record field | Notes |
|---|---|---|
| `component.json` | name, kind, description, tailwind, serverMode, placeable, active, regions, defaults | `defaults` is the default options object. `serverMode`: `on-load` (runs before first render and on every call), `on-demand` (only when the client calls), absent = none |
| `main.tsx` | client script | Required. **Default export = the component.** Named exports are what importers get |
| `server.js` | server script | Widgets and layouts |
| `options.schema.json` | options schema | JSON Schema; drives the page designer's form and embed filtering |
| `styles.css` | CSS | Unlayered, appended after Tailwind's output |
| anything else | extra source files | `.ts/.tsx/.js/.json` are bundled, `.css` appended in import order, `*.server.js` never reaches the client |

Reserved names that can't be extra files: `main.tsx`, `styles.css`, `server.js`, `options.schema.json`,
`options.defaults.json`, `regions.json`, `theme.css`, `tokens.json`. Limits: 1 MiB per file, 200 files per component.

## `main.tsx`

```tsx
import { useServer } from '@portal/runtime';
import { Button } from 'components:button';
import { Card, CardContent, CardHeader, CardTitle } from 'components:card';

type Options = { title?: string; limit?: number };
type Case = { sysId: string; number: string; shortDescription: string };

export default function MyCases({ options = {} }: { options?: Options }) {
    const { data, pending, server } = useServer();
    const cases = ((data && data.cases) || []) as Case[];
    return (
        <Card>
            <CardHeader>
                <CardTitle>{options.title || 'My cases'}</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-2">
                {cases.map((c) => (
                    <div key={c.sysId} className="flex items-center justify-between gap-3 text-sm">
                        <span className="truncate">
                            {c.number} {c.shortDescription}
                        </span>
                        <Button
                            size="sm"
                            variant="outline"
                            disabled={pending}
                            onClick={() => server.update({ action: 'close', sysId: c.sysId })}
                        >
                            Close
                        </Button>
                    </div>
                ))}
                {!cases.length && <p className="text-sm text-muted-foreground">Nothing open.</p>}
            </CardContent>
        </Card>
    );
}
```

Props by kind: widgets get `{ instanceId, options, region }`; layouts `{ regions, options }` and render
`<Region name="main" />`; blocks call `useBlock()` (`{ options, regions, rootProps }`, spread `rootProps` on the root);
primitives and utilities get whatever the importer passes and run inside the importing widget.

What you can import:

| Specifier | What |
|---|---|
| `react`, `react-dom`, `react/jsx-runtime` | The host's React 19 (`React` is injected; no import needed for JSX) |
| `@portal/runtime` | The runtime API (below) |
| `components:<name>`, `utilities:<name>` | The host kit: shadcn on Base UI, icons, data libraries |
| `components:app/<key>`, `utilities:app/<key>` | React Portal's record primitives and utilities |
| `components:<ns>/<key>`, `utilities:<ns>/<key>` | Other components on the instance |
| `./parts/row` | Extra files of this component |

npm packages can't be imported. Classes built at runtime (`'bg-' + color`) are invisible to the Tailwind compiler:
write full class names.

## `@portal/runtime` essentials

Check exact signatures with `rpforge api <name>`.

| Export | Use |
|---|---|
| `useServer()` (alias `useComponent()`) | `{ data, pending, error, options, server }`; `server.get(input)` (returns data, doesn't replace it), `server.update(input)` (replaces `data`), `server.refresh()`, `server.setInput(k, v)`, `server.pinInputs(obj)` |
| `usePortal()`, `usePortalLocation()` | The portal, page, path and URL params |
| `Link`, `useNavigate()` | Navigation inside the portal (`<Link to="orders">`) |
| `useRecord`, `useTableQuery` | Table data through the page's shared TanStack Query cache |
| `useRecordWatch` | Live updates when records change |
| `useUser`, `useProperty`, `useMessage`, `toast`, `format` | The user, system properties, translated messages, toasts, formatting |
| `useTheme` | Light / dark / system (`theme`, `setTheme`, `resolvedTheme`) |
| `useSidePanel` | Open and close side panels |
| `Embed`, `useGetWidget` | Embed another widget |
| `Region`, `useLayout`, `useBlock` | Layouts and blocks |
| `usePortalContainer` | The overlay element: target it if you create your own React portal (never `document.body`) |

## `server.js`

An IIFE that fills `data`, like a Service Portal server script:

```js
(function () {
    var limit = Math.min(parseInt(options.limit, 10) || 10, 50);
    if (input && input.action === 'close' && input.sysId) {
        var rec = new GlideRecordSecure('x_acme_hr_case');
        if (rec.get(input.sysId) && rec.canWrite()) {
            rec.setValue('state', 'closed');
            rec.update();
            $sp.addSuccessMessage('Case closed');
        }
    }
    var cases = [];
    var gr = new GlideRecordSecure('x_acme_hr_case');
    gr.addQuery('opened_by', gs.getUserID());
    gr.addActiveQuery();
    gr.orderByDesc('sys_created_on');
    gr.setLimit(limit);
    gr.query();
    while (gr.next()) {
        cases.push({
            sysId: gr.getUniqueValue(),
            number: gr.getValue('number'),
            shortDescription: gr.getValue('short_description'),
        });
    }
    data.cases = cases;
})();
```

| Variable | Contents |
|---|---|
| `input` | The call's input (pinned, then staged, then the call's own); `{}` on page load. Untrusted |
| `data` | **Empty on every call.** Mutate it; it's returned to the client. The client's data is never sent back |
| `options` | The instance's effective options (component defaults overlaid by the placement's) |
| `component`, `context` | Ids; the portal, page, route params, URL params (`context.client.params`, untrusted), user, panel, variant |
| `$sp` (also `$rp`) | The server API: `getValue`, `getParameter`, `getRecord`, `canReadRecord`, `getUser`, `addInfoMessage` / `addErrorMessage` / `addSuccessMessage` (shown as toasts), `getWidget` (server-side embeds), `log` |
| `gs`, `GlideRecordSecure`, … | The normal scoped server APIs, in the scope of the component's application |

- Use `GlideRecordSecure` (or `$sp.getRecord` / `$sp.canReadRecord`) so the user's ACLs apply.
- Store plain values (`gr.getValue(...)`), not GlideElements: `data` is normalized to JSON.
- The script follows the owning application's JavaScript mode. In ES5 (compatibility) mode only ES5 parses: `var`,
  `function`, no arrows, template literals, `let` / `const` or classes. Check the app before using ES2015+ syntax.
- Errors become `500 script_error` with your line number, toasted to developers; for the details:
  `rpforge docs read authoring/server-script`.
- Read [rules.md](rules.md) for the runtime limits (no array spread, sealed `globalThis`, Promise timing).

## `options.schema.json` and defaults

```json
{
    "type": "object",
    "properties": {
        "title": { "type": "string", "title": "Title" },
        "limit": { "type": "integer", "title": "Rows", "minimum": 1, "maximum": 50, "default": 10 },
        "density": { "type": "string", "title": "Density", "enum": ["compact", "normal"] },
        "table": { "type": "string", "title": "Table", "x-embed": "server" }
    }
}
```

- Effective options = `component.json` `defaults` overlaid (shallowly) by the placement's `options`.
- The designer form supports strings (`enum`, `format: "textarea" | "color" | "url"`), numbers, booleans and arrays of
  objects; anything else is a JSON editor.
- `"x-presets"`: quick-value buttons (and palette chips for blocks). `"x-css-var": "--acme-cols"`: the option becomes a
  CSS custom property on the placement. `"x-embed": "server"`: only a parent's server script can set it (use it for
  anything that grants authority, like a table or a query).

## The host kit and the record primitives

Two layers, always:

1. **The host kit** (`components:button`, `components:card`, `components:dialog`, `components:select`,
   `components:tabs`, `components:combobox`, `components:icon`, `components:chart`, `components:rich-text-editor`,
   `components:code-editor`, `utilities:react-query`, `utilities:react-table`, `utilities:react-virtual`,
   `utilities:dnd-kit`, `utilities:cn`, …): generic shadcn / Base UI pieces with no domain logic.
2. **Record primitives** (`components:app/record-form`, `components:app/record-list`, `components:app/field`, …):
   ServiceNow-aware pieces built on the kit. Your own domain pieces belong here too, as your own primitives
   (`components:acme/<key>`), not buried in a widget.

The catalog changes with each React Portal release, so look it up on the instance:
`rpforge components --kind primitive`, `rpforge components get app/record-form`, `rpforge api components:select`,
`rpforge docs read primitives/overview`, `rpforge docs read runtime-api/host-kit`.

Heavy libraries (charts, rich text, code editor) load lazily the first time a component uses them, so portals that
don't use them pay nothing.

## Styling

- Tailwind v4 classes are compiled on the server for exactly the classes you use. Theme colors are utilities:
  `bg-background`, `text-foreground`, `bg-card`, `bg-primary text-primary-foreground`, `text-muted-foreground`,
  `border-border`, `bg-destructive`, `text-chart-1`, `bg-success`. `dark:` follows the user's mode.
- `styles.css`: prefix class names (`acme-cases__row`): every component's CSS shares one shadow root. Use theme tokens
  as `var(--primary)`.
- Let the root element take the full width of its slot and don't hard-code outer margins: admins style placements
  (padding, background, grid position, classes) in the designer.
- Floating UI (menus, popovers, dialogs) must render into the overlay layer; the kit's pieces already do.
