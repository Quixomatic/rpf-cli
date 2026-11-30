/**
 * The discovery tools (.plans/forge-portal-builder.md B3, §11.1) through rpf's front ends, against a local fake
 * instance that plays a React Portal 1.74 instance (data-discovery, catalog, patterns) and an older one (none):
 *   1. the CLI: `rpf data tables|table|query|sample|relations|stats|graphql`, `rpf catalog`, `rpf patterns`,
 *      `rpf patterns show`, `rpf usage`, with --json, on both instances (the fallbacks marked), and the sample policy
 *      off (GraphQL shape only, stats without group values);
 *   2. GraphQL mutations refused before anything reaches the instance;
 *   3. `rpf mcp` over stdio as Claude Code calls it: the tools listed read-only and answering, lookup_api's
 *      describe_component fallback, errors as MCP errors;
 *   4. `rpf orient` with the features on: the live catalog summary, the pattern index and the data recipes, within
 *      the token budgets, byte-identical on the second run (cached, no refetch).
 * Only GETs reach the fake, plus POST /api/now/graphql (counted). Runs the source on Bun, or with --dist the built CLI.
 *
 *   bun run test/discovery.ts [--dist]
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { approxTokens, ORIENT_BUDGETS, ORIENT_TOTAL_BUDGET } from '@quixomatic/rpf-core/orient.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// The React Portal app checkout (private): RP_APP_DIR, or react-portal next to this repo in the TurboForge workspace.
// These checks run against its docs; without it the file is skipped.
const REPO = process.env.RP_APP_DIR || join(ROOT, '..', 'react-portal');
const DIST = process.argv.includes('--dist');
const HOME = mkdtempSync(join(tmpdir(), 'rpforge-discovery-'));
// The repository's docs:patterns script renders the seeded pages the fake serves (test-only import).
const LIB = join(REPO, 'scripts', 'docs-patterns', 'patterns-lib.mjs');
if (!existsSync(LIB)) {
    console.log('SKIP  discovery: no React Portal checkout (set RP_APP_DIR)');
    process.exit(0);
}
const lib: any = await import(pathToFileURL(LIB).href);

let failures = 0;
/**
 * Records one check.
 * @param label what is checked
 * @param cond whether it holds
 * @param detail printed when it fails
 */
function ok(label: string, cond: unknown, detail?: unknown): void {
    if (!cond) failures++;
    console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${cond ? '' : '  ' + JSON.stringify(detail).slice(0, 900)}`);
}

const json = (s: string) => {
    try {
        return JSON.parse(s);
    } catch {
        return null;
    }
};

/* ---------------- fixtures ---------------- */

const PATTERNS: Record<string, string> = {
    // A frozen copy of the first list-page pattern: docs/patterns changes as the pattern lab writes it.
    'list-page': `---
id: list-page
title: Record list page
intents: [list, record list, my cases, my requests, table, records, browse records, search records]
area: lists
primitives: [app/list-view, app/data-table, utilities:app/list-data, app/condition-builder]
data: { source: graphql-list, tables: [any table the visitor can read], hooks: [useListData] }
options: { app/list-view: [table, fixedQuery, query, columns, recordPage, showSavedFilters, liveUpdates] }
examples:
  - { portal: starter, page: list, note: "the starter template's records page" }
  - { portal: app, page: incidents-list, note: "a fixed table (incident) with chosen columns" }
related: [record-page, my-items]
---

# Record list page

**When:** a page that lists records of one table.

**Pitfalls:**

1. A condition on a field that doesn't exist is dropped silently by the platform, so the list shows everything:
   check the query with \`data_query\` first.
2. A field the visitor can't read shows as an empty column: check the columns as the persona.

**How to adapt:** place \`app/list-view\` on the page.
`,
    'my-items': `---
id: my-items
title: My items
intents: [my items, my requests, my tickets, my cases]
area: home
primitives: [app/my-items, app/list-view]
examples:
  - { portal: app, page: incidents-list, note: "a fixed list" }
---

# My items

**Pitfalls:**

1. opened_by or requested_for: say which.
`,
    'data/hr': `---
id: data/hr
title: HR cases and services
intents: [hr, hr case, hr cases]
area: data
primitives: [app/list-view]
data: { tables: [sn_hr_core_case, sn_hr_core_service] }
examples:
  - { portal: app, page: incidents-list }
---

# HR data
`,
};

const CATALOG = {
    reactPortal: '1.74.0',
    hash: 'cafe0001',
    counts: {},
    hostKit: [
        {
            id: 'components:dialog',
            name: 'Dialog',
            area: null,
            summary: 'Dialog, DialogContent',
            exports: [{ name: 'Dialog', kind: 'component' }],
            props: ['showCloseButton'],
        },
        { id: 'components:button', name: 'Button', summary: 'Buttons', exports: [{ name: 'Button' }], props: [] },
    ],
    components: [
        {
            uniqueId: 'app/list-view',
            kind: 'widget',
            scope: 'x_312987_portal',
            name: 'List View',
            summary: 'A record list widget',
            area: 'lists',
            exports: [],
            optionKeys: ['table', 'fixedQuery', 'columns'],
            usedOn: 19,
            buildState: 'ready',
            placeable: true,
        },
        {
            uniqueId: 'app/data-table',
            kind: 'primitive',
            scope: 'x_312987_portal',
            name: 'Data Table',
            summary: 'Record lists',
            area: 'lists',
            exports: ['RecordList'],
            optionKeys: [],
            usedOn: 0,
        },
        {
            uniqueId: 'app/app-shell',
            kind: 'layout',
            scope: 'x_312987_portal',
            name: 'App Shell',
            summary: '',
            area: '',
            exports: [],
            optionKeys: ['contentPadding'],
            usedOn: 0,
        },
        {
            uniqueId: 'x_acme_hr/greeting',
            kind: 'widget',
            scope: 'x_acme_hr',
            name: 'Greeting',
            summary: 'Says hello.',
            area: 'x_acme_hr',
            exports: [],
            optionKeys: ['name'],
            usedOn: 1,
        },
    ],
};

const PAGE = {
    ref: 'app:incidents-list',
    page: {
        title: 'Incident List',
        route: 'incidents-list',
        layoutOptions: { contentPadding: 'sm' },
        contentWidth: 'full',
    },
    layout: { uniqueId: 'app/app-shell', regions: [{ name: 'header' }, { name: 'main' }] },
    placements: {
        main: [
            {
                id: 'p1',
                region: 'main',
                order: 100,
                active: true,
                options: { table: 'incident', columns: 'number,short_description' },
                component: { uniqueId: 'app/list-view', kind: 'widget' },
            },
        ],
    },
    portalPlacements: {
        header: [{ region: 'header', order: 1, component: { uniqueId: 'app/app-header', kind: 'widget' } }],
    },
};

const TABLE = {
    table: 'incident',
    label: 'Incident',
    fields: [
        { name: 'sys_id', type: 'GUID' },
        { name: 'number', type: 'string' },
        { name: 'short_description', type: 'string' },
        { name: 'active', type: 'boolean' },
        { name: 'state', type: 'integer', choices: ['1', '2'], choiceLabels: [{ value: '1', label: 'New' }] },
        { name: 'u_secret', type: 'password2' },
        { name: 'work_notes', type: 'journal_input' },
        { name: 'sys_updated_on', type: 'glide_date_time' },
    ],
    extends: ['task'],
    displayField: 'number',
};

/* ---------------- a fake instance ---------------- */

const seen: string[] = [];
const graphqlBodies: string[] = [];
const fake = { mode: 'new' as 'new' | 'old', samples: true };
const NEW_FEATURES = ['component-workspaces', 'data-discovery', 'catalog', 'patterns'];
const missingRoute = () =>
    Response.json(
        { error: { message: 'Requested URI does not represent any resource', detail: '' }, status: 'failure' },
        { status: 400 }
    );

const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
        const u = new URL(req.url);
        seen.push(`${req.method} ${u.pathname.replace('/api/x_312987_portal/rp_forge', '')}${u.search}`);
        if (u.pathname === '/api/now/graphql') {
            if (req.method !== 'POST') return Response.json({ error: { message: 'POST only' } }, { status: 405 });
            graphqlBodies.push(await req.text());
            return Response.json({
                data: { GlideRecord_Query: { incident: { _results: [{ number: { value: 'INC1' } }] } } },
            });
        }
        if (req.method !== 'GET')
            return Response.json({ error: { message: 'writes not allowed here' } }, { status: 405 });
        if (u.pathname.startsWith('/api/now/stats/')) {
            if (u.searchParams.get('sysparm_group_by'))
                return Response.json({
                    result: [
                        {
                            stats: { count: '7' },
                            groupby_fields: [{ field: 'state', value: '1', display_value: 'New' }],
                        },
                        {
                            stats: { count: '3' },
                            groupby_fields: [{ field: 'state', value: '2', display_value: 'In Progress' }],
                        },
                    ],
                });
            return Response.json({ result: { stats: { count: '10' } } });
        }
        if (u.pathname === '/api/now/table/sys_db_object')
            return Response.json({
                result: [
                    {
                        name: 'sn_hr_core_case',
                        label: 'HR Case',
                        'super_class.name': 'task',
                        'sys_scope.scope': 'sn_hr_core',
                    },
                ],
            });
        // A non-admin can't read the dictionary: rpf's term checks take the fields from the Forge API's GET /table.
        if (u.pathname === '/api/now/table/sys_dictionary')
            return Response.json({ error: { message: 'User Not Authorized' } }, { status: 403 });
        // A table the Table API refuses this user (no REST access): data query falls back to /data/query.
        if (u.pathname === '/api/now/table/x_refused')
            return Response.json({ error: { message: 'User Not Authorized' } }, { status: 403 });
        if (u.pathname.startsWith('/api/now/table/')) {
            const fields = (u.searchParams.get('sysparm_fields') || '').split(',');
            const row: Record<string, string> = {};
            for (const f of fields) row[f] = f === 'short_description' ? 'x'.repeat(300) : `${f}-value`;
            return Response.json({ result: [row, row] }, { headers: { 'X-Total-Count': '42' } });
        }
        const path = u.pathname.replace('/api/x_312987_portal/rp_forge', '');
        const q = (k: string) => u.searchParams.get(k) || '';
        const data = (d: unknown) => Response.json({ result: { data: d } });
        const isNew = fake.mode === 'new';
        if (path === '/status')
            return data({
                enabled: true,
                user: 'test.author',
                capabilities: { author: true, design: true, publish: false },
                instance: 'https://dev1.example.com',
                reactPortal: isNew ? '1.74.0' : '1.73.1',
                forgeApi: 1,
                features: isNew ? NEW_FEATURES : ['component-workspaces'],
                ...(isNew
                    ? { recordSamples: { enabled: fake.samples, property: 'x_312987_portal.forge.record_samples' } }
                    : {}),
            });
        if (path === '/components')
            return data(
                CATALOG.components.map((c) => ({
                    uniqueId: c.uniqueId,
                    kind: c.kind,
                    description: c.summary,
                    optionKeys: c.optionKeys,
                }))
            );
        if (path === '/component') {
            const c = CATALOG.components.find((x) => x.uniqueId === q('ref'));
            if (!c)
                return Response.json(
                    { result: { error: { code: 'not_found', message: 'No component' } } },
                    { status: 404 }
                );
            return data({
                uniqueId: c.uniqueId,
                kind: c.kind,
                name: c.name,
                description: c.summary,
                optionsSchema: {
                    type: 'object',
                    properties: Object.fromEntries(c.optionKeys.map((k) => [k, { type: 'string' }])),
                },
                exports: null,
            });
        }
        if (path === '/lookup')
            return data(
                q('symbol') === 'components:dialog'
                    ? {
                          symbol: 'components:dialog',
                          matches: [{ id: 'components:dialog', kind: 'module', name: 'Dialog' }],
                      }
                    : { symbol: q('symbol'), matches: [] }
            );
        if (path === '/table') return data(TABLE);
        if (path === '/page')
            return q('ref') === 'app:incidents-list'
                ? data(PAGE)
                : Response.json({ result: { error: { code: 'not_found', message: 'No page' } } }, { status: 404 });
        if (!isNew && (path.startsWith('/data/') || path === '/catalog' || path === '/usage')) return missingRoute();
        if (path === '/catalog') return data(CATALOG);
        if (path === '/usage')
            return data({
                component: q('component'),
                total: 1,
                placements: [
                    {
                        portal: 'app',
                        owner: 'page',
                        page: 'incidents-list',
                        region: 'main',
                        order: 100,
                        options: { table: 'incident' },
                    },
                ],
                more: false,
            });
        if (path === '/docs/search') {
            if (!isNew) return data([]);
            const all = Object.keys(PATTERNS).map((id) => ({
                path: `pat/${id}`,
                collection: 'patterns',
                title: id,
                score: 1,
            }));
            return data(
                q('q') === 'pattern'
                    ? [...all, { path: 'pat/index', collection: 'patterns', title: 'Patterns' }]
                    : all.slice(0, 1)
            );
        }
        if (path === '/doc') {
            const id = q('path').replace(/^pat\//, '');
            if (id === 'index') return data({ path: 'pat/index', markdown: '# Patterns\n\nThe index.' });
            const src = PATTERNS[id];
            if (!src)
                return Response.json({ result: { error: { code: 'not_found', message: 'No doc' } } }, { status: 404 });
            return data({ path: q('path'), markdown: lib.renderPatternBody(src) });
        }
        if (path === '/data/tables')
            return data({
                query: q('q'),
                tables: [{ name: 'sn_hr_core_case', label: 'HR Case', extends: ['task'], scope: 'sn_hr_core' }],
                more: false,
            });
        if (path === '/data/relations')
            return data({
                table: q('table'),
                references: [{ table: 'incident_task', field: 'incident', label: 'Incident' }],
                m2m: [],
                relatedLists: [],
                more: {},
            });
        if (path === '/data/query')
            return data({
                table: q('table'),
                query: q('query'),
                appliedQuery: 'active=true',
                invalidTerms: q('query').includes('caler_id')
                    ? [{ term: 'caler_id=x', field: 'caler_id', reason: "caler_id isn't a field of incident" }]
                    : [],
                count: 3,
                fields: ['sys_id', 'number'],
                sample: q('mode') === 'sample',
                samples: fake.samples,
                rows: fake.samples ? [{ sys_id: 'a', number: 'INC1' }] : undefined,
            });
        return Response.json({ error: { message: 'not found' } }, { status: 404 });
    },
});
const ENV = { RP_INSTANCE: `http://127.0.0.1:${server.port}`, RP_USER: 'dev', RP_PASSWORD: 'pw' };

/**
 * Runs the CLI (source on Bun, or the built CLI) against the fake.
 * @param args the arguments
 * @param opts the folder to run in
 * @returns the exit code and outputs
 */
function cli(args: string[], opts: { cwd?: string } = {}): Promise<{ code: number; out: string; err: string }> {
    const cmd = DIST ? 'node' : 'bun';
    const argv = DIST ? [join(ROOT, 'dist', 'cli.mjs'), ...args] : ['run', join(ROOT, 'src', 'cli.ts'), ...args];
    const env: Record<string, string> = {
        PATH: process.env.PATH || '',
        SystemRoot: process.env.SystemRoot || '',
        RPFORGE_HOME: join(HOME, '.rpforge'),
        RPFORGE_KEY_SOURCE: 'env',
        RPF_NO_UPDATE_CHECK: '1',
        NO_COLOR: '1',
        ...ENV,
    };
    return new Promise((done) => {
        const p = spawn(cmd, argv, { env, cwd: opts.cwd || HOME });
        let out = '';
        let err = '';
        p.stdout.on('data', (d) => (out += d));
        p.stderr.on('data', (d) => (err += d));
        p.on('close', (code) => done({ code: code ?? -1, out, err }));
        p.stdin.end('');
    });
}

/**
 * A workspace folder: a component workspace of x_acme_hr, or a portal workspace (portal.mjs) of portal "hr".
 * @param name the folder name
 * @param portal write a portal workspace
 */
function makeWorkspace(name: string, portal = false): string {
    const ws = join(HOME, name);
    mkdirSync(ws, { recursive: true });
    writeFileSync(
        join(ws, 'forge.workspace.json'),
        JSON.stringify({
            format: 1,
            ...(portal ? {} : { kind: 'component' }),
            ignore: [],
            images: [],
            instances: {
                dev1: {
                    url: 'https://dev1.example.com',
                    app: { scope: 'x_acme_hr', id: 'a1', name: 'Acme HR' },
                    ...(portal ? { portal: { slug: 'hr', id: 'p1' } } : {}),
                    updateSet: { name: 'HR', id: 's1' },
                    components: [],
                    records: {},
                    images: {},
                    dependencies: {},
                },
            },
        })
    );
    if (portal)
        writeFileSync(
            join(ws, 'portal.mjs'),
            [
                'export default {',
                '    pages: [',
                "        { route: 'home', placements: [{ key: 'hero', component: 'app/hero-search' }] },",
                '        {',
                "            route: 'incidents',",
                "            placements: [{ key: 'list', component: 'app/list-view', options: { table: 'incident' } }],",
                '        },',
                '    ],',
                '};',
                '',
            ].join('\n')
        );
    return ws;
}

const count = (prefix: string) => seen.filter((s) => s.startsWith(prefix)).length;

try {
    /* ---------------- 1. the CLI on a 1.74 instance ---------------- */

    const ws = makeWorkspace('hr-components');
    let r = await cli(['data', 'tables', 'hr', 'case', '--json']);
    let o = json(r.out);
    ok(
        'rpf data tables: the route, readable tables',
        r.code === 0 && o?.tables?.[0]?.name === 'sn_hr_core_case' && count('GET /data/tables') === 1,
        r
    );
    r = await cli(['data', 'table', 'incident', '--include', 'hierarchy', '--json']);
    o = json(r.out);
    ok(
        'rpf data table --include hierarchy: extends kept, displayField and choiceLabels dropped',
        r.code === 0 &&
            o?.extends?.[0] === 'task' &&
            o.displayField === undefined &&
            !o.fields.find((f: any) => f.choiceLabels),
        o
    );
    r = await cli(['data', 'query', 'incident', 'active=true^caler_id=x', '--fields', 'number', '--json']);
    o = json(r.out);
    ok(
        'rpf data query: validated (invalidTerms, appliedQuery)',
        r.code === 0 &&
            o?.invalidTerms?.length === 1 &&
            o.invalidTerms[0].term === 'caler_id=x' &&
            o.appliedQuery === 'active=true' &&
            o.validated === true &&
            o.source === 'table-api',
        r
    );
    ok(
        'rpf data query: through the Table API like now-sdk (applied query, fields, limit, offset, raw values)',
        seen.some(
            (s) =>
                s.startsWith('GET /api/now/table/incident?') &&
                s.includes(
                    'sysparm_query=active%3Dtrue&sysparm_limit=10&sysparm_offset=0&sysparm_display_value=false'
                ) &&
                s.includes('sysparm_exclude_reference_link=true') &&
                s.includes('sysparm_fields=number')
        ),
        seen.filter((s) => s.includes('/api/now/table/incident'))
    );
    ok(
        'rpf data query: X-Total-Count with a short page is approximate',
        o?.count === 42 && o.countApproximate === true,
        o
    );
    r = await cli(['data', 'query', 'incident', 'active=true^caler_id=x']);
    ok(
        'rpf data query (text): the invalid term is shown',
        r.code === 0 && /invalid term caler_id=x/.test(r.out),
        r.out
    );
    r = await cli(['data', 'sample', 'incident', '--json']);
    ok(
        'rpf data sample: 5 rows with display values',
        r.code === 0 &&
            json(r.out)?.sample === true &&
            seen.some(
                (s) =>
                    s.startsWith('GET /api/now/table/incident?') &&
                    s.includes('sysparm_limit=5') &&
                    s.includes('sysparm_display_value=true')
            ),
        r
    );
    r = await cli(['data', 'query', 'x_refused', 'active=true', '--json']);
    o = json(r.out);
    ok(
        'rpf data query: a Table API 403 falls back to /data/query (source forge-api)',
        r.code === 0 &&
            o?.source === 'forge-api' &&
            /403/.test(o.tableApiError) &&
            seen.some((s) => s.startsWith('GET /data/query') && s.includes('table=x_refused')),
        o
    );
    r = await cli(['data', 'query', 'incident', 'caller_id=javascript:gs.getUserID()']);
    ok('rpf data query: javascript: refused before sending', r.code !== 0 && /javascript/.test(r.err + r.out), r);
    r = await cli(['data', 'relations', 'incident', '--json']);
    ok('rpf data relations', r.code === 0 && json(r.out)?.references?.[0]?.table === 'incident_task', r);
    r = await cli(['data', 'stats', 'incident', 'active=true', '--group-by', 'state', '--json']);
    o = json(r.out);
    ok(
        'rpf data stats --group-by: groups largest first with labels',
        r.code === 0 && o?.count === 10 && o.groups?.[0]?.label === 'New' && o.groups[0].count === 7,
        o
    );
    const gqlBefore = graphqlBodies.length;
    r = await cli(['data', 'graphql', 'mutation { insert(x: 1) { id } }']);
    ok(
        'rpf data graphql: a mutation is refused, nothing sent',
        r.code !== 0 && /refused/.test(r.err + r.out) && graphqlBodies.length === gqlBefore,
        r
    );
    r = await cli(['data', 'graphql', 'subscription { x }']);
    ok(
        'rpf data graphql: a subscription is refused, nothing sent',
        r.code !== 0 && graphqlBodies.length === gqlBefore,
        r
    );
    r = await cli([
        'data',
        'graphql',
        '{ GlideRecord_Query { incident { _results { number { value } } } } }',
        '--json',
    ]);
    ok(
        'rpf data graphql: a query runs',
        r.code === 0 && json(r.out)?.data?.GlideRecord_Query && graphqlBodies.length === gqlBefore + 1,
        r
    );

    r = await cli(['catalog', 'modal', '--json'], { cwd: ws });
    o = json(r.out);
    ok(
        'rpf catalog modal → components:dialog (GET /catalog)',
        r.code === 0 && o?.results?.[0]?.id === 'components:dialog' && o.source === 'instance',
        o
    );
    ok('rpf catalog: cached in the workspace (.forge/catalog.json)', existsSync(join(ws, '.forge', 'catalog.json')));
    r = await cli(['catalog', 'grid', 'of', 'records', '--json'], { cwd: ws });
    ok(
        'rpf catalog again: from the cache (one /catalog)',
        r.code === 0 && count('GET /catalog') === 1,
        seen.filter((s) => s.includes('catalog'))
    );
    ok(
        'rpf catalog "grid of records" → app/data-table',
        json(r.out)?.results?.[0]?.id === 'app/data-table',
        json(r.out)?.results
    );
    r = await cli(['catalog', 'dialog', '--kind', 'host-kit', '--json'], { cwd: ws });
    ok(
        'rpf catalog --kind host-kit',
        r.code === 0 && json(r.out)?.results?.every((h: any) => h.kind === 'host-kit'),
        r
    );
    r = await cli(['catalog', '--json'], { cwd: ws });
    ok('rpf catalog (no words): the counts', r.code === 0 && json(r.out)?.kinds?.['host-kit'] === 2, r);

    r = await cli(['patterns', 'my', 'hr', 'cases', '--json'], { cwd: ws });
    o = json(r.out);
    const top2 = (o?.patterns || []).slice(0, 2).map((p: any) => p.id);
    ok(
        'rpf patterns "my hr cases" → list-page / my-items',
        r.code === 0 && top2.includes('list-page') && top2.includes('my-items'),
        o
    );
    ok(
        'rpf patterns: a hit has why, primitives, examples and at most 3 pitfalls',
        o?.patterns?.[0]?.why?.length &&
            o.patterns[0].primitives.length &&
            o.patterns[0].examples.length &&
            o.patterns[0].pitfalls.length <= 3,
        o?.patterns?.[0]
    );
    ok('rpf patterns: the index page is not a pattern', !(o?.patterns || []).some((p: any) => p.id === 'index'));
    r = await cli(['patterns', '--json'], { cwd: ws });
    ok(
        'rpf patterns (no intent): every pattern, from the cache (3 patterns + the index page read once)',
        r.code === 0 && json(r.out)?.patterns?.length === 3 && count('GET /doc?') === 4,
        [json(r.out), count('GET /doc?')]
    );
    r = await cli(['patterns', 'show', 'my-items', '--json'], { cwd: ws });
    o = json(r.out);
    ok(
        'rpf patterns show: the example page live (layout, placements with full options, component info)',
        r.code === 0 &&
            o?.page?.layout === 'app/app-shell' &&
            o.placements?.[0]?.component === 'app/list-view' &&
            o.placements[0].options.columns === 'number,short_description' &&
            o.components?.['app/list-view']?.optionKeys?.includes('fixedQuery') &&
            o.portalChrome?.[0]?.component === 'app/app-header',
        o
    );
    r = await cli(['patterns', 'show', 'app:incidents-list', '--json'], { cwd: ws });
    ok('rpf patterns show portal:page', r.code === 0 && json(r.out)?.example?.portal === 'app', r);
    r = await cli(['usage', 'app/list-view', '--json']);
    ok(
        'rpf usage: GET /usage',
        r.code === 0 && json(r.out)?.placements?.[0]?.page === 'incidents-list' && count('GET /usage') === 1,
        r
    );

    /* ---------------- samples off ---------------- */

    fake.samples = false;
    r = await cli(['data', 'graphql', '{ a }', '--json']);
    o = json(r.out);
    ok(
        'samples off: GraphQL returns the shape only',
        r.code === 0 && o?.samples === false && o.shape && !o.data && JSON.stringify(o.shape).includes('(string)'),
        o
    );
    r = await cli(['data', 'stats', 'incident', '--group-by', 'state', '--json']);
    o = json(r.out);
    ok(
        'samples off: stats without group values',
        r.code === 0 && o?.groupCount === 2 && !o.groups && o.count === 10,
        o
    );
    fake.samples = true;

    /* ---------------- 1b. an older instance (fallbacks) ---------------- */

    fake.mode = 'old';
    const portalWs = makeWorkspace('hr-portal', true);
    mkdirSync(join(portalWs, 'patterns'), { recursive: true });
    writeFileSync(join(portalWs, 'patterns', 'my-items.md'), PATTERNS['my-items']!);
    r = await cli([
        'data',
        'query',
        'incident',
        'active=true',
        '--fields',
        'number,short_description,u_secret,work_notes',
        '--json',
    ]);
    o = json(r.out);
    ok(
        'old instance: data query reads the Table API, terms checked with the describe route',
        r.code === 0 && o?.validated === true && o.source === 'table-api' && o.count === 42,
        o
    );
    ok(
        'old instance: password and journal fields left out (by type), strings cut at 200',
        o?.sensitiveFields?.[0] === 'u_secret' &&
            o.journalFields?.[0] === 'work_notes' &&
            !seen.some((s) => s.includes('u_secret') && s.startsWith('GET /api/now/table/incident')) &&
            o.rows?.[0]?.short_description?.length === 200,
        o
    );
    r = await cli(['data', 'tables', 'hr', '--json']);
    ok(
        'old instance: data tables falls back to sys_db_object, marked',
        r.code === 0 && json(r.out)?.source === 'table-api' && /no "data-discovery"/.test(json(r.out)?.note),
        r
    );
    r = await cli(['data', 'relations', 'incident']);
    ok('old instance: data relations says it needs 1.74', r.code !== 0 && /1\.74/.test(r.err + r.out), r);
    r = await cli(['catalog', 'modal', '--json'], { cwd: portalWs });
    o = json(r.out);
    ok(
        'old instance: the fallback catalog (bundled kit + /components) still finds components:dialog',
        r.code === 0 &&
            o?.source === 'fallback' &&
            o.results?.[0]?.id === 'components:dialog' &&
            /no "catalog"/.test(o.note),
        o
    );
    r = await cli(['usage', 'app/list-view', '--json'], { cwd: portalWs });
    o = json(r.out);
    ok(
        "old instance: usage greps the workspace's portal.mjs",
        r.code === 0 &&
            o?.source === 'workspace' &&
            o.placements?.[0]?.page === 'incidents' &&
            o.placements[0].portal === 'hr',
        o
    );
    r = await cli(['patterns', 'my', 'cases', '--json'], { cwd: portalWs });
    o = json(r.out);
    ok(
        'old instance: patterns come from the workspace patterns/ only, with a note',
        r.code === 0 &&
            o?.patterns?.[0]?.id === 'my-items' &&
            o.patterns[0].source === 'workspace' &&
            /no patterns collection/.test(o.note),
        o
    );
    fake.mode = 'new';

    /* ---------------- 3. rpf mcp over stdio ---------------- */

    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (typeof v === 'string') env[k] = v;
    Object.assign(env, ENV, {
        RPFORGE_HOME: join(HOME, '.rpforge'),
        RPFORGE_KEY_SOURCE: 'env',
        RPF_NO_UPDATE_CHECK: '1',
    });
    const transport = new StdioClientTransport({
        command: DIST ? 'node' : 'bun',
        args: DIST ? [join(ROOT, 'dist', 'cli.mjs'), 'mcp'] : ['run', join(ROOT, 'src', 'cli.ts'), 'mcp'],
        env,
        cwd: ws,
        stderr: 'pipe',
    });
    const client = new Client({ name: 'rpf-discovery-test', version: '0.1.0' });
    await client.connect(transport);
    const { tools } = await client.listTools();
    const NEW = [
        'data_find_tables',
        'data_relations',
        'data_query',
        'data_sample',
        'data_stats',
        'data_graphql',
        'data_table_api',
        'find_pattern',
        'show_example',
        'search_catalog',
        'where_used',
    ];
    ok(
        'mcp: the discovery tools are listed, read-only',
        NEW.every((n) => tools.find((t) => t.name === n)?.annotations?.readOnlyHint === true),
        NEW.filter((n) => tools.find((t) => t.name === n)?.annotations?.readOnlyHint !== true)
    );
    const call = async (name: string, args: any) => {
        const res: any = await client.callTool({ name, arguments: args });
        return { isError: !!res.isError, body: json(String(res.content?.[0]?.text || '')) };
    };
    let c = await call('find_pattern', { intent: 'my hr cases' });
    ok(
        'mcp find_pattern "my hr cases" → list-page / my-items',
        !c.isError && ['list-page', 'my-items'].includes(c.body?.patterns?.[0]?.id),
        c
    );
    c = await call('search_catalog', { query: 'modal' });
    ok(
        'mcp search_catalog "modal" → components:dialog',
        !c.isError && c.body?.results?.[0]?.id === 'components:dialog',
        c
    );
    c = await call('show_example', { pattern: 'list-page' });
    ok(
        'mcp show_example { pattern }: a pattern without a live example says so (starter:list is not on the fake)',
        c.isError && /No page|not_found/.test(JSON.stringify(c.body)),
        c
    );
    c = await call('show_example', { pattern: 'list-page', page: 'incidents-list' });
    ok('mcp show_example { pattern, page }: that example', !c.isError && c.body?.placements?.length === 1, c);
    c = await call('data_query', { table: 'incident', query: 'active=true^caler_id=x', limit: 5 });
    ok('mcp data_query: invalidTerms', !c.isError && c.body?.invalidTerms?.length === 1, c);
    const before = graphqlBodies.length;
    c = await call('data_graphql', { query: 'mutation { x }' });
    ok(
        'mcp data_graphql: mutation refused (an MCP error), nothing sent',
        c.isError && c.body?.error?.code === 'graphql_refused' && graphqlBodies.length === before,
        c
    );
    c = await call('data_stats', { table: 'incident' });
    ok('mcp data_stats: the total', !c.isError && c.body?.count === 10, c);
    c = await call('data_table_api', { table: 'incident', fields: ['number'], limit: 2 });
    ok(
        'mcp data_table_api: rows, validated false',
        !c.isError && c.body?.rows?.length === 2 && c.body.validated === false,
        c
    );
    c = await call('where_used', { component: 'app/list-view' });
    ok('mcp where_used', !c.isError && c.body?.total === 1, c);
    c = await call('lookup_api', { symbol: 'components:dialog' });
    ok(
        'mcp lookup_api: the manifest answers',
        !c.isError && c.body?.matches?.[0]?.id === 'components:dialog' && !c.body.source,
        c
    );
    c = await call('lookup_api', { symbol: 'x_acme_hr/greeting' });
    ok(
        'mcp lookup_api: a component without a manifest entry falls back to describe_component',
        !c.isError && c.body?.source === 'describe_component' && c.body.matches?.[0]?.optionKeys?.includes('name'),
        c
    );
    c = await call('describe_table', { table: 'incident' });
    ok('mcp describe_table: the extended fields', !c.isError && c.body?.displayField === 'number', c);
    c = await call('data_query', { table: 'incident', limit: 50 });
    ok('mcp data_query: the schema refuses limit 50', c.isError && c.body?.error?.code === 'invalid_input', c);
    await client.close();

    /* ---------------- 4. rpf orient with the features on ---------------- */

    const ows = makeWorkspace('orient-ws');
    const before2 = { catalog: count('GET /catalog'), doc: count('GET /doc?') };
    r = await cli(['orient', '--json'], { cwd: ows });
    o = json(r.out);
    const block = (id: string) => o?.blocks?.find((b: any) => b.id === id)?.text || '';
    ok(
        'orient: the live catalog summary (counts, areas, the app’s own, other apps)',
        r.code === 0 &&
            /2 host-kit modules, 4 active components/.test(block('catalog')) &&
            /lists \(2\): app\/list-view/.test(block('catalog')) &&
            /x_acme_hr\/greeting \(widget\)/.test(block('catalog')),
        block('catalog')
    );
    ok(
        'orient: the pattern index (UI patterns with an example; the recipe in its own block)',
        /`list-page` Record list page/.test(block('patterns')) &&
            /`my-items`/.test(block('patterns')) &&
            !/data\/hr/.test(block('patterns')),
        block('patterns')
    );
    ok(
        'orient: the data recipes with their tables',
        /`data\/hr`.*sn_hr_core_case/.test(block('recipes')),
        block('recipes')
    );
    const over = (o?.blocks || [])
        .filter((b: any) => approxTokens(b.text) > (ORIENT_BUDGETS as any)[b.id])
        .map((b: any) => `${b.id} ${approxTokens(b.text)}`);
    ok('orient: every block within its budget', !over.length, over);
    ok(
        `orient: the whole text within ${ORIENT_TOTAL_BUDGET} tokens (${approxTokens(o?.text || '')})`,
        approxTokens(o?.text || '') <= ORIENT_TOTAL_BUDGET
    );
    ok(
        'orient: the key carries the catalog and patterns hashes',
        String(o?.key || '').split('.').length === 3 && o.key.includes('cafe0001'),
        o?.key
    );
    const r2 = await cli(['orient', '--json'], { cwd: ows });
    ok('orient again: byte-identical text', json(r2.out)?.text === o?.text);
    ok(
        'orient again: catalog and patterns from the cache (fetched once)',
        count('GET /catalog') === before2.catalog + 1 && count('GET /doc?') === before2.doc + 4,
        [count('GET /catalog') - before2.catalog, count('GET /doc?') - before2.doc]
    );
    r = await cli(['orient', '--topic', 'patterns'], { cwd: ows });
    ok(
        'orient --topic patterns: every pattern in full',
        r.code === 0 && /## my-items: My items/.test(r.out) && /## data\/hr/.test(r.out),
        r.out.slice(0, 300)
    );

    ok(
        'only GETs and GraphQL POSTs reached the fake',
        seen.every((s) => s.startsWith('GET ') || s.startsWith('POST /api/now/graphql')),
        seen.filter((s) => !s.startsWith('GET '))
    );
} finally {
    server.stop(true);
    rmSync(HOME, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} failure(s)` : '\nall passed');
process.exit(failures ? 1 : 0);
