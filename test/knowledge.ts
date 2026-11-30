/**
 * The knowledge layer (.plans/forge-portal-builder.md B1), through every front end:
 *   1. the examples library: index vs files on disk, the size cap, every component compiles with the dev host's
 *      compiler, every import and every placed component id exists in the API manifest (docs/api-manifest), option
 *      keys and enum values match it, server scripts parse and use no array spread; the bundled catalog's ids exist;
 *   2. the per-kind templates: each kind compiles and imports only what the manifest has; a widget has server.js,
 *      options.schema.json, styles.css, placeable and serverMode "on-demand"; the CLI (`rpf new component`), the
 *      wizard / init path (writeNewComponent) and the MCP (`scaffold_component`) write identical files; `--from`
 *      renames an example and refuses an unmet `requires`;
 *   3. `rpf examples` (list, show, copy --ns / --as, refusals);
 *   4. `rpf orient`: offline, against a fake instance with features on and off, the cache key and file, the block
 *      budgets, the anatomy card extracted from components.md, layer stability (byte-identical text);
 *   5. `rpf mcp` as Claude Code sees it: orientation, examples and scaffold_component listed and called, and still
 *      working while Forge is disabled on the instance (the instance tools refuse).
 * No real instance: a local fake serves the read routes. Runs the source on Bun, or with --dist the built CLI.
 *
 *   bun run test/knowledge.ts [--dist]
 */
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs';
import { join, dirname, relative, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { compileComponent } from '@quixomatic/rpf-core/dev/compile.ts';
import { exampleFilesOnDisk, examplesDir, listExamples } from '@quixomatic/rpf-core/examples.ts';
import { KINDS, scaffold, scaffoldComponent } from '@quixomatic/rpf-core/create/scaffold.ts';
import {
    anatomyText,
    approxTokens,
    BUNDLED_CATALOG,
    markdownSection,
    ORIENT_BUDGETS,
    ORIENT_TOTAL_BUDGET,
    orient,
    orientationKey,
    renderOrientation,
} from '@quixomatic/rpf-core/orient.ts';
import { configureWorkspace } from '@quixomatic/rpf-core/workspace/layout.ts';
import { importPortalSource } from '@quixomatic/rpf-core/workspace/layout.ts';
import { writeNewComponent } from '#src/commands/new.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// The React Portal app checkout (private): RP_APP_DIR, or react-portal next to this repo in the TurboForge workspace.
// These checks run against its docs; without it the file is skipped.
const REPO = process.env.RP_APP_DIR || join(ROOT, '..', 'react-portal');
const DIST = process.argv.includes('--dist');
/** rpf-core's guides (the source of the built-in skills). */
const GUIDES = join(dirname(fileURLToPath(import.meta.resolve('@quixomatic/rpf-core/package.json'))), 'guides');
const HOME = mkdtempSync(join(tmpdir(), 'rpforge-knowledge-'));

let failures = 0;
/**
 * Records one check.
 * @param label what is checked
 * @param cond the result
 * @param detail printed on failure
 */
function ok(label: string, cond: unknown, detail?: unknown): void {
    if (!cond) failures++;
    console.log(
        `${cond ? 'PASS' : 'FAIL'}  ${label}${cond ? '' : '  ' + String(JSON.stringify(detail)).slice(0, 900)}`
    );
}

/* ---------------- the API manifest (the repo's docs/api-manifest: rpf's build snapshot) ---------------- */

interface ManifestEntry {
    id: string;
    kind: string;
    name: string;
    fields?: { name: string; type: string; enum?: string[] }[];
}
const MANIFEST_DIR = join(REPO, 'docs', 'api-manifest');
if (!existsSync(MANIFEST_DIR)) {
    console.log('SKIP  knowledge: no React Portal checkout with docs/api-manifest (set RP_APP_DIR)');
    process.exit(0);
}
const entries = new Map<string, ManifestEntry>();
/** Reads every manifest page's JSON block into `entries` (id → entry). */
function loadManifest(dir: string): void {
    for (const n of readdirSync(dir)) {
        const f = join(dir, n);
        if (statSync(f).isDirectory()) loadManifest(f);
        else if (n.endsWith('.md')) {
            const m = /```json\n([\s\S]*?)\n```/.exec(readFileSync(f, 'utf8'));
            if (!m) continue;
            try {
                for (const e of JSON.parse(m[1]).entries || []) entries.set(e.id, e);
            } catch {
                // A page without a parseable block isn't an API page.
            }
        }
    }
}
loadManifest(MANIFEST_DIR);
ok('API manifest loaded', entries.size > 1000 && entries.has('@portal/runtime#useServer'), entries.size);

/** Value imports of a source file: [specifier, names[]] (type-only imports and specifiers skipped). */
function importsOf(src: string): { spec: string; names: string[] }[] {
    const out: { spec: string; names: string[] }[] = [];
    for (const m of src.matchAll(/^import\s+(?!type\s)([\s\S]*?)\s+from\s+'([^']+)';/gm)) {
        const clause = m[1];
        const names: string[] = [];
        const braces = /\{([\s\S]*?)\}/.exec(clause);
        if (braces)
            for (const part of braces[1].split(',')) {
                const t = part.trim();
                if (!t || t.startsWith('type ')) continue;
                names.push(t.split(/\s+as\s+/)[0].trim());
            }
        out.push({ spec: m[2], names });
    }
    return out;
}

/**
 * Checks a component's imports against the manifest (and record imports against the ids the example provides).
 * @param label for messages
 * @param src main.tsx
 * @param local ids available locally (`example/stat-tile`)
 * @returns problems
 */
function importProblems(src: string, local: Set<string>): string[] {
    const problems: string[] = [];
    for (const { spec, names } of importsOf(src)) {
        if (spec === 'react' || spec.startsWith('react/') || spec.startsWith('./')) continue;
        const rec = /^(components|utilities):([a-z][a-z0-9_-]*\/[a-z][a-z0-9-]*)$/.exec(spec);
        if (rec && !rec[2].startsWith('app/') && !rec[2].startsWith('charts/')) {
            if (!local.has(rec[2])) problems.push(`${spec}: not a component of the example`);
            continue;
        }
        if (!entries.has(spec)) {
            problems.push(`${spec}: no such module in the API manifest`);
            continue;
        }
        for (const n of names) if (!entries.has(`${spec}#${n}`)) problems.push(`${spec}#${n}: not exported`);
    }
    return problems;
}

/** Every placement in a portal.mjs fragment (pages, variants, panels, portalWidgets, block children). */
function placementsOf(portal: any): any[] {
    const out: any[] = [];
    const walk = (list: any) => {
        for (const p of Array.isArray(list) ? list : []) {
            out.push(p);
            for (const zone of Object.values<any>(p.children || {})) walk(zone);
        }
    };
    walk(portal.portalWidgets);
    for (const pg of portal.pages || []) {
        walk(pg.widgets);
        for (const v of pg.variants || []) walk(v.widgets);
    }
    for (const pn of portal.panels || []) walk(pn.widgets);
    return out;
}

/** Checks one placement against the manifest's options entry of its component (when it documents one). */
function placementProblems(p: any, local: Set<string>): string[] {
    const c = String(p.c || '');
    const id = c.includes('/') ? c : `app/${c}`;
    if (!id.startsWith('app/')) return local.has(id) ? [] : [`${c}: not a component of the example`];
    if (!entries.has(`components:${id}`)) return [`${c}: no components:${id} in the API manifest`];
    const opts = entries.get(`components:${id}#options`);
    if (!opts || !p.options) return [];
    const problems: string[] = [];
    for (const [k, v] of Object.entries<any>(p.options)) {
        const f = (opts.fields || []).find((x) => x.name === k);
        if (!f) problems.push(`${c}: unknown option ${k}`);
        else if (f.enum && typeof v === 'string' && !f.enum.map((x) => JSON.parse(x)).includes(v))
            problems.push(`${c}: ${k}=${v} not one of ${f.enum.join(' ')}`);
    }
    return problems;
}

/* ---------------- 1. the examples library ---------------- */

const EX = examplesDir();
const examples = listExamples();
ok('examples: found next to the package', !!EX && existsSync(join(ROOT, 'examples', 'index.json')), EX);
ok(
    'examples: the ten of the plan',
    [
        'widget-server-user',
        'widget-options',
        'primitive-and-utility',
        'header-slot-widget',
        'layout-regions',
        'portal-list-page',
        'portal-record-page',
        'side-panel',
        'theme',
        'component-workspace',
    ].every((id) => examples.some((e) => e.id === id)),
    examples.map((e) => e.id)
);
let bytes = 0;
for (const e of examples) {
    const disk = exampleFilesOnDisk(e.id);
    ok(
        `examples/${e.id}: index lists exactly its files`,
        JSON.stringify(disk) === JSON.stringify([...e.files].sort()),
        {
            disk,
            index: e.files,
        }
    );
    for (const f of disk) bytes += statSync(join(EX, e.id, ...f.split('/'))).size;
    ok(
        `examples/${e.id}: README and requires`,
        disk.includes('README.md') && /^>=\d+\.\d+\.\d+$/.test(e.requires.reactPortal)
    );
    const comps = Array.from(
        new Set(e.files.map((f) => /^components\/@example\/([a-z0-9-]+)\//.exec(f)?.[1]).filter(Boolean) as string[])
    );
    const local = new Set(comps.map((k) => `example/${k}`));
    if (e.main) ok(`examples/${e.id}: main is one of its components`, local.has(e.main.replace('components/@', '')));
    for (const k of comps) {
        const dir = join(EX, e.id, 'components', '@example', k);
        const r = await compileComponent({ uniqueId: `example/${k}`, dir });
        ok(`examples/${e.id}: example/${k} compiles`, r.ok && !r.errors.length, r.errors);
        const src = readFileSync(join(dir, 'main.tsx'), 'utf8');
        const probs = importProblems(src, local);
        ok(`examples/${e.id}: example/${k} imports exist in the manifest`, !probs.length, probs);
        ok(
            `examples/${e.id}: example/${k} has no reserved-name locals`,
            !/\b(const|let|var|function)\s+(exports|module|require)\b|[{,]\s*(exports|module|require)\s*[,}]/.test(src)
        );
        const meta = JSON.parse(readFileSync(join(dir, 'component.json'), 'utf8'));
        if (existsSync(join(dir, 'server.js'))) {
            const js = readFileSync(join(dir, 'server.js'), 'utf8');
            let parses = true;
            try {
                new Function('input', 'data', 'options', '$sp', 'gs', 'GlideRecordSecure', js);
            } catch {
                parses = false;
            }
            ok(`examples/${e.id}: example/${k} server.js parses`, parses);
            ok(`examples/${e.id}: example/${k} server.js has no spread`, !/\.\.\.[A-Za-z_[]/.test(js));
            ok(`examples/${e.id}: example/${k} server.js runs (serverMode set)`, !!meta.serverMode);
        }
        ok(
            `examples/${e.id}: example/${k} uses no --color-* variables`,
            !/var\(--color-/.test(
                src + (existsSync(join(dir, 'styles.css')) ? readFileSync(join(dir, 'styles.css'), 'utf8') : '')
            )
        );
    }
    if (e.files.includes('portal.mjs')) {
        const portal = await importPortalSource(readFileSync(join(EX, e.id, 'portal.mjs')));
        const all = placementsOf(portal);
        const probs = all.flatMap((p) => placementProblems(p, local));
        ok(
            `examples/${e.id}: placed components and options exist in the manifest (${all.length})`,
            all.length && !probs.length,
            probs
        );
        ok(
            `examples/${e.id}: every placement has a key and order`,
            all.every((p) => p.key && typeof p.order === 'number')
        );
    }
}
ok(`examples: ${(bytes / 1024).toFixed(1)} KB, under the 150 KB cap`, bytes <= 150 * 1024, bytes);
const idsIn = (s: string) => Array.from(s.matchAll(/(?:(components|utilities):)?\b((?:app|charts)\/[a-z][a-z0-9-]*)/g));
const catalogProblems: string[] = [];
for (const [, list] of BUNDLED_CATALOG)
    for (const m of idsIn(list)) {
        const spec = `${m[1] || 'components'}:${m[2]}`;
        if (!entries.has(spec) && !entries.has(`${m[1] ? m[1] : 'utilities'}:${m[2]}`)) catalogProblems.push(spec);
    }
for (const kit of ['components:chart']) if (!entries.has(kit)) catalogProblems.push(kit);
ok('bundled catalog: every id exists in the manifest', !catalogProblems.length, catalogProblems);

/* ---------------- running the CLI ---------------- */

/**
 * Runs the CLI (source on Bun, or dist on Node) with a temp home.
 * @param args the arguments
 * @param opts cwd and extra env
 * @returns exit code and output
 */
function cli(
    args: string[],
    opts: { cwd?: string; env?: Record<string, string> } = {}
): Promise<{ code: number; out: string; err: string }> {
    const cmd = DIST ? 'node' : 'bun';
    const argv = DIST ? [join(ROOT, 'dist', 'cli.mjs'), ...args] : ['run', join(ROOT, 'src', 'cli.ts'), ...args];
    const env: Record<string, string> = {
        PATH: process.env.PATH || '',
        SystemRoot: process.env.SystemRoot || '',
        RPFORGE_HOME: join(HOME, '.rpforge'),
        RPFORGE_KEY_SOURCE: 'env',
        RPF_NO_UPDATE_CHECK: '1',
        NO_COLOR: '1',
        ...(opts.env || {}),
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
const json = (s: string) => {
    try {
        return JSON.parse(s);
    } catch {
        return null;
    }
};
/** A component workspace manifest for an app (scope x_acme_hr) synced against a React Portal version. */
function makeWorkspace(name: string, reactPortal = '1.73.1'): string {
    const ws = join(HOME, name);
    mkdirSync(ws, { recursive: true });
    writeFileSync(
        join(ws, 'forge.workspace.json'),
        JSON.stringify({
            format: 1,
            kind: 'component',
            ignore: [],
            images: [],
            instances: {
                dev1: {
                    url: 'https://dev1.example.com',
                    app: { scope: 'x_acme_hr', id: 'a1', name: 'Acme HR' },
                    updateSet: { name: 'HR', id: 's1' },
                    components: [],
                    reactPortal,
                    records: {},
                    images: {},
                    dependencies: {},
                },
            },
        })
    );
    return ws;
}
/** Every file under a folder, relative → content. */
function tree(dir: string): Record<string, string> {
    const out: Record<string, string> = {};
    const walk = (d: string) => {
        for (const n of readdirSync(d).sort()) {
            const f = join(d, n);
            if (statSync(f).isDirectory()) walk(f);
            else out[relative(dir, f).split(sep).join('/')] = readFileSync(f, 'utf8');
        }
    };
    if (existsSync(dir)) walk(dir);
    return out;
}

/* ---------------- a fake instance ---------------- */

const seen: string[] = [];
const fake = {
    enabled: true,
    version: '1.73.1',
    features: ['component-workspaces'] as string[],
};
const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
        const u = new URL(req.url);
        const path = u.pathname.replace('/api/x_312987_portal/rp_forge', '');
        if (req.method !== 'GET')
            return Response.json({ error: { message: 'writes not allowed here' } }, { status: 405 });
        seen.push(path + u.search);
        const data = (d: unknown) => Response.json({ result: { data: d } });
        if (path === '/status')
            return data(
                fake.enabled
                    ? {
                          enabled: true,
                          user: 'test.author',
                          capabilities: { author: true, design: true, publish: false },
                          instance: 'https://dev1.example.com',
                          reactPortal: fake.version,
                          forgeApi: 1,
                          features: fake.features,
                          globalHelpers: '1.7.0',
                      }
                    : {
                          enabled: false,
                          property: 'x_312987_portal.forge.mcp.enabled',
                          reactPortal: fake.version,
                          forgeApi: 1,
                      }
            );
        if (path === '/context')
            return fake.enabled
                ? data({ user: 'test.author', capabilities: { author: true, design: true } })
                : Response.json(
                      {
                          result: {
                              error: { code: 'forge_mcp_disabled', message: 'Forge is disabled on this instance' },
                          },
                      },
                      { status: 403 }
                  );
        if (path === '/components')
            return data([
                { uniqueId: 'app/list-view', kind: 'widget', description: 'A record list. With search.' },
                { uniqueId: 'app/data-table', kind: 'primitive', description: 'Tables of records.' },
                { uniqueId: 'x_acme_hr/greeting', kind: 'widget', description: 'Says hello.' },
            ]);
        return Response.json({ error: { message: 'not found' } }, { status: 404 });
    },
});
const ENV = { RP_INSTANCE: `http://127.0.0.1:${server.port}`, RP_USER: 'dev', RP_PASSWORD: 'pw' };

try {
    /* ---------------- 2. the per-kind templates ---------------- */

    configureWorkspace({ repo: '', apps: HOME, prettierConfigFrom: '', tsc: '', hostTypes: '', typesFrom: '' });
    const tws = makeWorkspace('templates');
    for (const kind of KINDS) {
        const uid = `x_acme_hr/t-${kind}`;
        const r = await scaffoldComponent(tws, { id: uid, kind });
        const dir = join(tws, 'components', '@x_acme_hr', `t-${kind}`);
        const c = await compileComponent({ uniqueId: uid, dir });
        ok(`template ${kind}: compiles`, c.ok && !c.errors.length, c.errors);
        const probs = importProblems(readFileSync(join(dir, 'main.tsx'), 'utf8'), new Set());
        ok(`template ${kind}: imports exist in the manifest`, !probs.length, probs);
        ok(`template ${kind}: next step named`, /next:/.test(r.next) && /dev_stage/.test(r.next), r.next);
    }
    const wdir = join(tws, 'components', '@x_acme_hr', 't-widget');
    const wmeta = JSON.parse(readFileSync(join(wdir, 'component.json'), 'utf8'));
    ok(
        'template widget: main.tsx, server.js, options.schema.json, styles.css, component.json',
        ['main.tsx', 'server.js', 'options.schema.json', 'styles.css', 'component.json'].every((f) =>
            existsSync(join(wdir, f))
        )
    );
    ok(
        'template widget: placeable, serverMode on-demand',
        wmeta.placeable === true && wmeta.serverMode === 'on-demand',
        wmeta
    );
    const wmain = readFileSync(join(wdir, 'main.tsx'), 'utf8');
    ok(
        'template widget: useServer with a pending state (data undefined)',
        /useServer\(\)/.test(wmain) && /d === undefined/.test(wmain) && /Skeleton/.test(wmain)
    );
    const wserver = readFileSync(join(wdir, 'server.js'), 'utf8');
    ok(
        'template widget: server.js names input, data, options, $sp.getParameter, GlideRecordSecure, no spread',
        /input/.test(wserver) &&
            /data\./.test(wserver) &&
            /options/.test(wserver) &&
            /\$sp\.getParameter/.test(wserver) &&
            /GlideRecordSecure/.test(wserver) &&
            !/\.\.\.[A-Za-z_[]/.test(wserver.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, ''))
    );
    const lmeta = JSON.parse(readFileSync(join(tws, 'components', '@x_acme_hr', 't-layout', 'component.json'), 'utf8'));
    const lmain = readFileSync(join(tws, 'components', '@x_acme_hr', 't-layout', 'main.tsx'), 'utf8');
    ok(
        'template layout: regions with acceptsContributions, <Region>, <SidePanelRegion>',
        lmeta.regions.every((r: any) => 'acceptsContributions' in r) &&
            /<Region name="main"/.test(lmain) &&
            /<SidePanelRegion/.test(lmain)
    );
    ok(
        'template block: useBlock + Region',
        /useBlock\(\)/.test(readFileSync(join(tws, 'components', '@x_acme_hr', 't-block', 'main.tsx'), 'utf8'))
    );
    const trackedAfter = JSON.parse(readFileSync(join(tws, 'forge.workspace.json'), 'utf8')).instances.dev1.components;
    ok(
        'templates: a component workspace tracks the new ids',
        KINDS.every((k) => trackedAfter.includes(`x_acme_hr/t-${k}`)),
        trackedAfter
    );
    ok(
        'template: a name with quotes stays valid JSX',
        /'O\\'Brien\\\\x'/.test(scaffold('a/b', 'widget', "O'Brien\\x", '')['main.tsx'])
    );
    let existed = '';
    try {
        await scaffoldComponent(tws, { id: 'x_acme_hr/t-widget', kind: 'widget' });
    } catch (e) {
        existed = String((e as Error).message);
    }
    ok('scaffold: an existing folder is refused', /already exists/.test(existed), existed);

    // The CLI, the wizard / init path and (below) the MCP write identical files.
    const cliWs = makeWorkspace('cli-path');
    let r = await cli(['new', 'component', 'x_acme_hr/same', '--kind', 'widget', '--json'], { cwd: cliWs });
    ok('rpf new component (widget) --json', r.code === 0 && json(r.out)?.files?.length === 5, r);
    const wizWs = makeWorkspace('wizard-path');
    await writeNewComponent(wizWs, 'x_acme_hr/same', 'widget');
    const cliFiles = tree(join(cliWs, 'components'));
    ok(
        'CLI and wizard paths: identical files',
        JSON.stringify(cliFiles) === JSON.stringify(tree(join(wizWs, 'components'))),
        Object.keys(cliFiles)
    );

    r = await cli(['new', 'component', 'x_acme_hr/me-card', '--from', 'widget-server-user', '--json'], { cwd: cliWs });
    const from = json(r.out);
    const fdir = join(cliWs, 'components', '@x_acme_hr', 'me-card');
    ok(
        'new component --from: the example renamed',
        r.code === 0 &&
            from?.kind === 'widget' &&
            from?.from === 'widget-server-user' &&
            /components:x_acme_hr\/me-card/.test(readFileSync(join(fdir, 'main.tsx'), 'utf8')) &&
            /GlideRecordSecure\('sys_user'\)/.test(readFileSync(join(fdir, 'server.js'), 'utf8')),
        r
    );
    ok('new component --from: no example namespace left', !/example\//.test(Object.values(tree(fdir)).join('\n')));
    r = await cli(['new', 'component', 'x_acme_hr/x', '--from', 'portal-list-page', '--json'], { cwd: cliWs });
    ok('new component --from a portal fragment → exit 2', r.code === 2 && /not one component/.test(r.out), r);
    r = await cli(['new', 'component', 'x_acme_hr/x', '--from', 'nope', '--json'], { cwd: cliWs });
    ok('new component --from an unknown example → exit 2', r.code === 2 && /No example/.test(r.out), r);
    const oldWs = makeWorkspace('old-instance', '1.60.0');
    r = await cli(['new', 'component', 'x_acme_hr/x', '--from', 'widget-server-user', '--json'], { cwd: oldWs });
    ok(
        'new component --from an example the instance is too old for → exit 2',
        r.code === 2 && /needs React Portal >=1\.73\.0/.test(r.out),
        r
    );

    /* ---------------- 3. rpf examples ---------------- */

    r = await cli(['examples', '--json']);
    ok('examples --json: the list', r.code === 0 && json(r.out)?.examples?.length === examples.length, r);
    r = await cli(['examples', 'show', 'widget-server-user']);
    ok(
        'examples show: the README and files',
        r.code === 0 && /Widget with a server script/.test(r.out) && /server\.js/.test(r.out),
        r
    );
    r = await cli(['examples', 'show', 'widget-server-user', 'components/@example/user-card/server.js']);
    ok('examples show <file>', r.code === 0 && /GlideRecordSecure/.test(r.out), r);
    r = await cli(['examples', 'show', 'nope']);
    ok('examples show <unknown> → exit 2', r.code === 2, r);
    const cpWs = makeWorkspace('copy');
    r = await cli(['examples', 'copy', 'primitive-and-utility', '--json'], { cwd: cpWs });
    const cp = json(r.out);
    const kpi = join(cpWs, 'components', '@x_acme_hr', 'work-summary', 'main.tsx');
    ok(
        'examples copy: the namespace becomes the app’s, imports follow',
        r.code === 0 &&
            cp?.components?.length === 3 &&
            existsSync(kpi) &&
            /components:x_acme_hr\/stat-tile/.test(readFileSync(kpi, 'utf8')),
        r
    );
    const cpc = await compileComponent({ uniqueId: 'x_acme_hr/work-summary', dir: dirname(kpi) });
    ok(
        'examples copy: the copied widget compiles',
        cpc.ok && cpc.records.includes('components:x_acme_hr/stat-tile'),
        cpc.errors
    );
    r = await cli(['examples', 'copy', 'primitive-and-utility', '--json'], { cwd: cpWs });
    ok('examples copy again: refused (never overwrites)', r.code === 2 && /already exists/.test(r.out), r);
    r = await cli(['examples', 'copy', 'side-panel', '--as', 'x_acme_hr/help', '--json'], { cwd: cpWs });
    ok(
        'examples copy --as: one component renamed, portal.mjs reported, not merged',
        r.code === 0 &&
            existsSync(join(cpWs, 'components', '@x_acme_hr', 'help', 'main.tsx')) &&
            json(r.out)?.skipped?.some((s: any) => s.file === 'portal.mjs') &&
            !existsSync(join(cpWs, 'portal.mjs')),
        r
    );
    r = await cli(['examples', 'copy', 'primitive-and-utility', '--as', 'x_acme_hr/one', '--json'], { cwd: cpWs });
    ok('examples copy --as on a multi-component example → exit 2', r.code === 2, r);
    r = await cli(['examples', 'copy', 'theme', '--json'], { cwd: cpWs });
    ok('examples copy theme', r.code === 0 && existsSync(join(cpWs, 'themes', 'teal-harbor', 'tokens.json')), r);

    /* ---------------- 4. rpf orient ---------------- */

    const skill = readFileSync(join(GUIDES, 'react-portal', 'SKILL.md'), 'utf8');
    const compMd = readFileSync(join(GUIDES, 'react-portal', 'references', 'components.md'), 'utf8');
    const card = anatomyText(compMd);
    ok(
        'anatomy card: extracted from components.md',
        card.length > 500 && card === markdownSection(compMd, 'The anatomy card')
    );
    ok(
        'anatomy card: names serverMode and server_mode, useServer, GlideRecordSecure, dev_stage',
        /serverMode/.test(card) &&
            /server_mode/.test(card) &&
            /useServer/.test(card) &&
            /GlideRecordSecure/.test(card) &&
            /dev_stage/.test(card)
    );
    ok('skill: step 0 is orient', /Step 0: orient/.test(skill) && /rpforge orient/.test(skill));

    r = await cli(['orient', '--json'], { cwd: cliWs });
    let o = json(r.out);
    ok(
        'orient offline: every block, the instance unreachable',
        r.code === 0 &&
            o?.blocks?.length === 9 &&
            /Not reachable/.test(o.blocks.find((b: any) => b.id === 'instance').text),
        r
    );
    ok('orient: the anatomy block is the card', o?.blocks?.find((b: any) => b.id === 'anatomy')?.text === card);
    ok(
        'orient: the workspace block (component workspace, app, components)',
        /component workspace/.test(o?.text) && /x_acme_hr/.test(o?.text) && /x_acme_hr\/same/.test(o?.text),
        o?.text?.slice(0, 400)
    );
    r = await cli(['orient', '--topic', 'anatomy'], { cwd: cliWs });
    ok(
        'orient --topic anatomy: the whole components.md',
        r.code === 0 && /## `server.js`/.test(r.out),
        r.out.slice(0, 200)
    );
    r = await cli(['orient', '--topic', 'nope']);
    ok('orient --topic <unknown> → exit 2', r.code === 2, r);

    const orWs = makeWorkspace('orient-ws');
    seen.length = 0;
    r = await cli(['orient', '--json'], { cwd: orWs, env: ENV });
    o = json(r.out);
    ok(
        'orient online: version, features, user',
        r.code === 0 &&
            /React Portal 1\.73\.1/.test(o?.text) &&
            /component-workspaces/.test(o?.text) &&
            /test\.author \(author, design\)/.test(o?.text),
        r
    );
    ok(
        'orient online: instance catalog counts and the app’s own components',
        /3 active components/.test(o?.text) && /x_acme_hr\/greeting \(widget\)/.test(o?.text),
        o?.text
    );
    ok(
        'orient online: patterns stubbed while the feature is off',
        /Not on this instance yet/.test(o?.blocks?.find((b: any) => b.id === 'patterns').text)
    );
    ok(
        'orient: only GETs, /components fetched once',
        seen.filter((s) => s.startsWith('/components')).length === 1,
        seen
    );
    const cacheFile = join(orWs, '.forge', 'orientation.json');
    ok(
        'orient: the catalog cached in .forge/orientation.json',
        existsSync(cacheFile) && json(readFileSync(cacheFile, 'utf8'))?.key
    );
    r = await cli(['orient', '--json'], { cwd: orWs, env: ENV });
    ok(
        'orient again: the cache is used (no second /components), same text',
        seen.filter((s) => s.startsWith('/components')).length === 1 && json(r.out)?.text === o?.text,
        seen
    );
    fake.features = ['component-workspaces', 'patterns'];
    r = await cli(['orient', '--json'], { cwd: orWs, env: ENV });
    const o2 = json(r.out);
    ok(
        'orient: a features change changes the key and refetches',
        o2?.key !== o?.key && seen.filter((s) => s.startsWith('/components')).length === 2,
        [o?.key, o2?.key]
    );
    ok(
        'orient: patterns block follows the feature',
        /patterns collection/.test(o2?.blocks?.find((b: any) => b.id === 'patterns').text)
    );
    fake.features = ['component-workspaces'];
    ok(
        'orientation key: version, features and user move it',
        orientationKey('0.3.2', { reactPortal: '1.73.1', features: ['a'] }) !==
            orientationKey('0.3.2', { reactPortal: '1.74.0', features: ['a'] }) &&
            orientationKey('0.3.2', null) === orientationKey('0.3.2', null)
    );

    // Budgets and stability, from source (the same function Forge's layer uses).
    const full = await orient({ rpfVersion: '0.3.2', dir: orWs, client: null, surface: 'forge' });
    const text = renderOrientation(full);
    const over = full.blocks
        .filter((b) => approxTokens(b.text) > ORIENT_BUDGETS[b.id])
        .map((b) => `${b.id} ${approxTokens(b.text)}`);
    ok('orient: every block within its token budget', !over.length, over);
    ok(
        `orient: the whole text within ${ORIENT_TOTAL_BUDGET} tokens (${approxTokens(text)})`,
        approxTokens(text) <= ORIENT_TOTAL_BUDGET
    );
    const again = renderOrientation(await orient({ rpfVersion: '0.3.2', dir: orWs, client: null, surface: 'forge' }));
    ok('orient (forge): byte-identical between builds (a cacheable prompt layer)', text === again);
    ok('orient (forge): no dev server line (volatile)', !/Dev server/.test(text));

    /* ---------------- 5. rpf mcp as Claude Code sees it ---------------- */

    const mcpWs = makeWorkspace('mcp-ws');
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
        cwd: mcpWs,
        stderr: 'pipe',
    });
    const client = new Client({ name: 'rpf-knowledge-test', version: '0.1.0' });
    await client.connect(transport);
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    ok(
        'mcp: orientation, examples and scaffold_component listed',
        ['orientation', 'examples', 'scaffold_component'].every((n) => names.includes(n)),
        names
    );
    const sc = tools.find((t) => t.name === 'scaffold_component');
    ok('mcp: scaffold_component is not read-only (a local write)', sc?.annotations?.readOnlyHint === false);
    const call = async (name: string, args: any) => {
        const res: any = await client.callTool({ name, arguments: args });
        return { isError: !!res.isError, body: json(String(res.content?.[0]?.text || '')) };
    };
    let c = await call('orientation', {});
    ok(
        'mcp orientation: the workspace the server runs in, the anatomy card, the instance',
        !c.isError &&
            /Component anatomy/.test(c.body?.text) &&
            /x_acme_hr/.test(c.body?.text) &&
            c.body?.reactPortal === '1.73.1',
        c
    );
    c = await call('orientation', { topic: 'examples' });
    ok('mcp orientation { topic }', !c.isError && /## widget-server-user/.test(c.body?.text), c);
    c = await call('examples', {});
    ok(
        'mcp examples: the list',
        !c.isError &&
            c.body?.examples?.length === examples.length &&
            c.body.examples.find((e: any) => e.id === 'layout-regions')?.scaffoldFrom,
        c
    );
    c = await call('examples', { id: 'widget-server-user', file: 'components/@example/user-card/server.js' });
    ok('mcp examples { id, file }', !c.isError && /GlideRecordSecure/.test(c.body?.text), c);
    c = await call('scaffold_component', { workspace: mcpWs, id: 'x_acme_hr/same', kind: 'widget' });
    ok(
        'mcp scaffold_component: a widget with every file',
        !c.isError && c.body?.files?.length === 5 && /dev_stage/.test(c.body?.next),
        c
    );
    ok(
        'CLI and MCP paths: identical files',
        JSON.stringify(tree(join(mcpWs, 'components'))) === JSON.stringify(tree(join(wizWs, 'components')))
    );
    c = await call('scaffold_component', { workspace: mcpWs, id: 'greeter', from: 'widget-server-user' });
    ok(
        'mcp scaffold_component { from }: a bare key takes the app namespace',
        !c.isError &&
            c.body?.uniqueId === 'x_acme_hr/greeter' &&
            existsSync(join(mcpWs, 'components', '@x_acme_hr', 'greeter', 'server.js')),
        c
    );
    c = await call('scaffold_component', { workspace: mcpWs, id: 'app/nope' });
    ok('mcp scaffold_component: a React Portal namespace is refused', c.isError, c);
    c = await call('scaffold_component', { workspace: mcpWs, id: 'x_acme_hr/same' });
    ok(
        'mcp scaffold_component: an existing folder is refused',
        c.isError && /already exists/.test(JSON.stringify(c.body)),
        c
    );
    // Forge disabled on the instance: the local knowledge tools keep working, instance tools refuse.
    fake.enabled = false;
    c = await call('get_context', {});
    ok(
        'mcp, Forge disabled: instance tools refuse',
        c.isError && /forge_mcp_disabled|forge_unavailable/.test(c.body?.error?.code),
        c
    );
    c = await call('get_context', {});
    ok('mcp, Forge disabled: and keep refusing (blocked)', c.isError && c.body?.error?.code === 'forge_unavailable', c);
    c = await call('examples', {});
    const c2 = await call('scaffold_component', { workspace: mcpWs, id: 'x_acme_hr/offline-one', kind: 'utility' });
    const c3 = await call('orientation', {});
    ok(
        'mcp, Forge disabled: examples, scaffold_component and orientation still work',
        !c.isError && !c2.isError && !c3.isError && /disabled/.test(c3.body?.text),
        [c, c2, c3]
    );
    // B4 plans: plan_check_file works without the instance (the checks that need it become warnings).
    mkdirSync(join(mcpWs, '.plans'), { recursive: true });
    writeFileSync(
        join(mcpWs, '.plans', 'demo.md'),
        '<!-- forge-plan -->\n# Demo\n\n## Phases\n### Phase 1: One\n- [ ] P1.1 First\n- [ ] Second\n'
    );
    c = await call('plan_check_file', { workspace: mcpWs, path: '.plans/demo.md' });
    ok(
        'mcp plan_check_file: the unnamed item is an error, offline',
        !c.isError && c.body?.ok === false && c.body.problems.some((p: any) => p.code === 'item_id'),
        c
    );
    fake.enabled = true;
    await client.close();

    // `rpf plan check` (the same checks): exit 1 with errors, 0 once fixed, --json carries the report.
    const bad = await cli(['plan', 'check', '.plans/demo.md', '--offline', '--json'], { cwd: mcpWs });
    const badJson = json(bad.out);
    ok(
        'rpf plan check: errors exit 1 with the report',
        bad.code === 1 && badJson?.ok === false && badJson.errors === 1 && badJson.phases?.[0]?.items === 1,
        bad
    );
    writeFileSync(
        join(mcpWs, '.plans', 'demo.md'),
        '<!-- forge-plan -->\n# Demo\n\n## Phases\n### Phase 1: One\n- [ ] P1.1 First\n- [ ] P1.2 Second\n'
    );
    const good = await cli(['plan', 'check', '.plans/demo.md', '--offline'], { cwd: mcpWs });
    ok('rpf plan check: a clean plan exits 0', good.code === 0 && /Approve would be enabled/.test(good.out), good);
} catch (e) {
    ok('knowledge test threw', false, String((e as Error).stack || e));
} finally {
    server.stop(true);
    rmSync(HOME, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} failure(s)` : '\nall passed');
process.exit(failures ? 1 : 0);
