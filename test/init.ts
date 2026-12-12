/**
 * rpforge init and new component against a mocked instance (pure env sign-in, no profile store): the answers schema,
 * missing answers (exit 2 naming the flags), the dry run's request (app, update set, theme tokens from a brand color,
 * menus, access), no create without --yes, the two-step create (planHash + requestId), a new update set, a taken
 * slug, an instance from before the handshake, plus the request builder's unit checks and `new component`.
 *
 *   bun run test/init.ts            (source, Bun)
 *   bun run test/init.ts --dist     (dist/cli.mjs, Node)
 */
import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import {
    answersProblems,
    createRequest,
    slugFromName,
    mergeAnswers,
    invalidAnswers,
} from '@quixomatic/rpf-core/create/init.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = process.argv.includes('--dist');
const HOME = mkdtempSync(join(tmpdir(), 'rpforge-init-'));

let failures = 0;
function ok(label: string, cond: unknown, detail?: unknown): void {
    if (!cond) failures++;
    console.log(
        `${cond ? 'PASS' : 'FAIL'}  ${label}${cond ? '' : '  ' + String(JSON.stringify(detail)).slice(0, 700)}`
    );
}

/* ---------------- unit: the request builder ---------------- */
ok('slugFromName', slugFromName('HR Portal — Été') === 'hr-portal-ete', slugFromName('HR Portal — Été'));
ok('answersProblems: unknown key and bad enum', answersProblems({ nope: 1, source: { kind: 'x' } }).length === 2);
ok('answersProblems: a good file', answersProblems({ app: 'x_a', updateSet: { create: 'S' }, name: 'N' }).length === 0);
ok(
    'invalidAnswers: brand color with a theme key',
    invalidAnswers({ name: 'A b', theme: { color: '#f00', key: 'starter' } }).length === 1
);
const merged = mergeAnswers({ theme: { key: 'a', copy: true } }, { theme: { key: 'b' } });
ok('mergeAnswers: one level deep', merged.theme?.key === 'b' && merged.theme?.copy === true, merged);
const body = createRequest(
    {
        app: 'x_a',
        name: 'HR Portal',
        source: { kind: 'portal', portal: 'sp', pages: 'none' },
        navigation: { menus: { footer: false }, panels: ['help'] },
        brand: { icon: 'house', footer: '© HR' },
        access: { roles: [] },
        layoutOptions: { frame: 'flat' },
    },
    { updateSetRef: 'set1', dryRun: true }
);
ok(
    'createRequest: the create_portal body',
    body.slug === 'hr-portal' &&
        (body.source as any).portal === 'sp' &&
        (body.include as any).menus.footer === false &&
        (body.include as any).panels[0] === 'help' &&
        (body.chrome as any).footer.text === '© HR' &&
        Array.isArray((body.access as any).roles) &&
        (body.settings as any).layoutOptions.frame === 'flat' &&
        body.updateSet === 'set1',
    body
);

/* ---------------- mock instance ---------------- */
let legacy = false;
/** An instance without the component-workspaces feature (older React Portal). */
let noComponents = false;
/** A newly installed app: no in-progress update set to preview the create against. */
let noSets = false;
const posts: { path: string; body: any }[] = [];
const snapshots: Record<string, string>[] = [];
const sets = [
    { id: 'a'.repeat(32), name: 'Default', isDefault: true, createdBy: 'admin', remembered: false },
    { id: 'b'.repeat(32), name: 'HR work', isDefault: false, createdBy: 'dev', remembered: true },
];
/** Two global applications (both scope `global`), plain Global, and two rows sharing one scope name. */
const GA = '8d9f7aed18864795ab9cbc12c4e6de04';
const GB = '7e0a5c29ad6945f2a02b738aad5ca0fb';
const globalRows = [
    { id: GA, scope: 'global', name: 'HR Global', version: '1.0.0' },
    { id: GB, scope: 'global', name: 'Spike B', version: '1.0.0' },
    { id: 'global', scope: 'global', name: 'Global', kind: 'global', label: 'Global (no application)' },
    { id: '1a'.repeat(16), scope: 'x_dup', name: 'Dup one' },
    { id: '2b'.repeat(16), scope: 'x_dup', name: 'Dup two' },
];
/** A global application's sets: no Default of its own, the instance may still list Global Default. */
const globalSets = [
    { id: '3'.repeat(32), name: 'Default', isDefault: true, writable: false, createdBy: 'admin', remembered: true },
    { id: '4'.repeat(32), name: 'HR Global work', isDefault: false, createdBy: 'dev', remembered: false },
];
const respond = (data: unknown) => Response.json({ result: { data } });
const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
        const u = new URL(req.url);
        const path = u.pathname.replace('/api/x_312987_portal/rp_forge', '');
        if (req.headers.get('x-rp-client') !== 'rpforge') return new Response('missing header', { status: 400 });
        if (path === '/status')
            return respond({
                enabled: true,
                user: 'dev',
                capabilities: { author: true, design: true, publish: false },
                ...(legacy
                    ? {}
                    : {
                          reactPortal: '1.53.0',
                          forgeApi: 1,
                          globalHelpers: '1.7.0',
                          features: noComponents ? [] : ['component-workspaces'],
                      }),
            });
        if (path === '/apps')
            return respond({
                admin: true,
                apps: [
                    {
                        id: 'c'.repeat(32),
                        scope: 'x_hr',
                        name: 'HR',
                        version: '1.0.0',
                        current: true,
                        reactPortal: false,
                    },
                    { id: 'd'.repeat(32), scope: 'x_312987_portal', name: 'React Portal', reactPortal: true },
                    ...globalRows,
                ],
            });
        if (path === '/update-sets') {
            const app = u.searchParams.get('app');
            if (app === GA || app === GB || app === 'global')
                return respond({ app: { id: app, scope: 'global' }, sets: globalSets });
            return respond({ app: { scope: 'x_hr' }, sets: noSets ? [] : sets });
        }
        if (path === '/portals/slug-available') {
            const slug = u.searchParams.get('slug');
            return respond(
                slug === 'taken'
                    ? { slug, available: false, takenBy: { name: 'Taken', active: false }, suggestion: 'taken-2' }
                    : { slug, available: true }
            );
        }
        if (path === '/portals')
            return respond([
                {
                    id: 'e'.repeat(32),
                    slug: 'starter',
                    name: 'Starter',
                    isTemplate: true,
                    isDefaultTemplate: true,
                    pageCount: 3,
                    defaultLayout: 'l1',
                },
                {
                    id: 'f'.repeat(32),
                    slug: 'sp',
                    name: 'Service Portal',
                    isTemplate: false,
                    pageCount: 30,
                    defaultLayout: 'l1',
                },
            ]);
        if (path === '/portal')
            return respond({
                portal: { roles: [], settings: {}, homePage: null },
                pages: [{ id: 'p1', route: 'home', title: 'Home', active: true }],
                menus: [{ key: 'footer', items: [] }],
                panels: [],
            });
        if (path === '/components') return respond([{ id: 'l1', uniqueId: 'app/app-shell', name: 'App Shell' }]);
        if (path === '/themes') return respond([{ key: 'ocean', name: 'Ocean', active: true, tokens: {} }]);
        if (path === '/icons') return respond({ names: ['house', 'house-plus'] });
        if (path === '/preview') return respond({ studioUrl: 'https://mock/studio' });
        // Component workspaces: the app + components snapshot (no portal), with one component of x_hr.
        if (path === '/workspace/snapshot') {
            const want = String(u.searchParams.get('components') || '')
                .split(',')
                .filter(Boolean);
            const card = {
                table: 'x_312987_portal_component',
                id: '7'.repeat(32),
                scope: 'c'.repeat(32),
                modCount: 1,
                updatedOn: '2026-11-28 10:00:00',
                updatedBy: 'dev',
                hash: 'h1',
                uniqueId: 'x_hr/card',
                revision: 1,
                files: [],
                fields: {
                    name: 'Card',
                    namespace: 'x_hr',
                    key: 'card',
                    unique_id: 'x_hr/card',
                    kind: 'widget',
                    client_script: 'export default function Card() {\n    return null;\n}\n',
                    tailwind: 'true',
                    active: 'true',
                    placeable: 'true',
                },
            };
            snapshots.push(Object.fromEntries(u.searchParams));
            return respond({
                format: 1,
                kind: 'component',
                reactPortal: '1.73.0',
                instance: u.origin,
                user: 'dev',
                portal: null,
                app: { id: 'c'.repeat(32), scope: 'x_hr', name: 'HR' },
                missing: want.filter((x) => x !== 'x_hr/card'),
                foreign: [],
                schema: {},
                records: [],
                theme: null,
                criteria: [],
                images: [],
                updateSets: sets.map((x) => ({ id: x.id, name: x.name })),
                usage: {},
                components: {
                    total: 1,
                    offset: 0,
                    items: want.includes('x_hr/card') ? [card] : [],
                    next: null,
                },
                refs: {},
            });
        }
        if (path.startsWith('/write/')) {
            const b = await req.json();
            posts.push({ path, body: b });
            if (path === '/write/create_update_set')
                return respond({
                    dryRun: b.dryRun,
                    plan: { creates: [{ table: 'sys_update_set', display: b.name }], warnings: [] },
                    result: b.dryRun ? undefined : { updateSet: { id: '9'.repeat(32), name: b.name } },
                });
            if (path === '/write/create_portal')
                return respond({
                    dryRun: b.dryRun,
                    plan: {
                        summary: `Create portal ${b.slug}`,
                        creates: [{ table: 'x_312987_portal_portal', display: b.slug }],
                        updates: [],
                        warnings: [],
                        hash: 'abc123',
                    },
                    ...(b.app === GA
                        ? {
                              dependency: {
                                  action: 'create',
                                  appId: GA,
                                  appLabel: 'HR Global · Global app',
                                  minVersion: '1.95.0',
                              },
                          }
                        : {}),
                    result: b.dryRun ? undefined : { id: '1'.repeat(32), slug: b.slug, active: false },
                });
        }
        return Response.json({ error: { message: 'not found ' + path } }, { status: 404 });
    },
});
const INSTANCE = `http://127.0.0.1:${server.port}`;

function cli(args: string[], cwd = HOME): Promise<{ code: number; out: string; err: string }> {
    const cmd = DIST ? 'node' : 'bun';
    const argv = DIST ? [join(ROOT, 'dist', 'cli.mjs'), ...args] : ['run', join(ROOT, 'src', 'cli.ts'), ...args];
    const env: Record<string, string> = {
        PATH: process.env.PATH || '',
        SystemRoot: process.env.SystemRoot || '',
        RPFORGE_HOME: join(HOME, '.rpforge'),
        RPFORGE_KEY_SOURCE: 'env',
        RP_INSTANCE: INSTANCE,
        RP_USER: 'dev',
        RP_PASSWORD: 'pw',
        NO_COLOR: '1',
    };
    return new Promise((done) => {
        const p = spawn(cmd, argv, { env, cwd });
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
const BASE = ['init', '--json', '--no-interactive', '--app', 'x_hr', '--name', 'HR Portal'];

try {
    let r = await cli(['init', '--answers-schema']);
    ok('--answers-schema prints the schema', r.code === 0 && json(r.out)?.title === 'rpforge init answers', r);

    r = await cli(['init', '--json', '--no-interactive', '--name', 'X y']);
    ok(
        'missing answers → exit 2 naming the flags',
        r.code === 2 && /--app/.test(r.out) && /--update-set/.test(r.out),
        r
    );

    posts.length = 0;
    r = await cli(
        BASE.concat([
            '--update-set',
            'HR work',
            '--from',
            'portal',
            '--source',
            'sp',
            '--brand-color',
            '#2563eb',
            '--brand-icon',
            'house',
            '--drop-menu',
            'account',
            '--drop-item',
            'footer:Legal',
            '--rename-item',
            'footer:Help=Support',
            '--available-for',
            'HR staff',
            '--dry-run',
        ])
    );
    const dry = json(r.out);
    const sent = posts.find((x) => x.path === '/write/create_portal')?.body;
    ok(
        'dry run: exit 0, plan returned, nothing created',
        r.code === 0 && dry?.dryRun === true && dry.plan.hash === 'abc123' && posts.length === 1,
        r
    );
    ok(
        'dry run request: app, the set by name → id, source, generated tokens, menus, access',
        sent &&
            sent.dryRun === true &&
            sent.app === 'x_hr' &&
            sent.updateSet === 'b'.repeat(32) &&
            sent.source.kind === 'portal' &&
            sent.source.portal === 'sp' &&
            sent.theme &&
            typeof sent.theme.tokens.light.primary === 'string' &&
            sent.theme.brand === '#2563eb' &&
            sent.include.menus.account === false &&
            sent.include.menus.footer.drop[0] === 'Legal' &&
            sent.include.menus.footer.rename.Help === 'Support' &&
            sent.access.can[0] === 'HR staff',
        sent
    );

    ok(
        'dry run: the local steps include the agent skills (default yes)',
        Array.isArray(dry?.local) && dry.local.some((l: string) => /agent skills/.test(l)),
        dry?.local
    );
    r = await cli(BASE.concat(['--update-set', 'Default', '--no-skills', '--dry-run']));
    ok(
        '--no-skills: no skills step, and the answers say so',
        r.code === 0 &&
            !json(r.out)?.local?.some((l: string) => /agent skills/.test(l)) &&
            json(r.out)?.answers?.extras?.skills === false,
        r
    );

    posts.length = 0;
    r = await cli(BASE.concat(['--update-set', 'Default', '--no-pull']));
    ok(
        'no --yes in non-interactive mode → the plan only',
        r.code === 0 && json(r.out)?.next === 'add --yes to create' && posts.length === 1,
        r
    );

    posts.length = 0;
    r = await cli(BASE.concat(['--update-set', 'Default', '--no-pull', '--yes', '--request-id', 'req-1']));
    const real = posts.filter((x) => x.path === '/write/create_portal');
    ok(
        '--yes: dry run then the create with planHash and requestId',
        r.code === 0 &&
            real.length === 2 &&
            real[1].body.dryRun === false &&
            real[1].body.planHash === 'abc123' &&
            real[1].body.requestId === 'req-1' &&
            json(r.out)?.created?.slug === 'hr-portal',
        { r, real }
    );

    posts.length = 0;
    r = await cli(BASE.concat(['--new-update-set', '--no-pull', '--yes']));
    const us = posts.filter((x) => x.path === '/write/create_update_set');
    const cp = posts.filter((x) => x.path === '/write/create_portal');
    ok(
        '--new-update-set: planned, created, and the create uses the new set',
        r.code === 0 &&
            us.length === 2 &&
            us[0].body.name === 'HR Portal (React Portal)' &&
            us[1].body.dryRun === false &&
            cp[0].body.updateSet === 'a'.repeat(32) &&
            cp[1].body.updateSet === '9'.repeat(32),
        { r, us, cp }
    );

    posts.length = 0;
    noSets = true;
    r = await cli(BASE.concat(['--new-update-set', '--no-pull', '--yes']));
    noSets = false;
    const cpNew = posts.filter((x) => x.path === '/write/create_portal');
    ok(
        'a brand-new app without sets: planned in the current app without a set, created in the new set',
        r.code === 0 &&
            cpNew.length === 2 &&
            cpNew[0]!.body.updateSet === undefined &&
            cpNew[0]!.body.app === 'x_hr' &&
            cpNew[1]!.body.updateSet === '9'.repeat(32) &&
            cpNew[1]!.body.planHash === 'abc123',
        { r, cpNew }
    );

    r = await cli(BASE.concat(['--update-set', 'Default', '--slug', 'taken', '--no-pull']));
    ok('taken slug → exit 1 with the suggestion', r.code === 1 && /taken-2/.test(r.out), r);

    r = await cli(BASE.concat(['--update-set', 'Nope', '--no-pull']));
    ok('unknown update set → exit 2 listing the sets', r.code === 2 && /HR work/.test(r.out), r);

    legacy = true;
    r = await cli(BASE.concat(['--update-set', 'Default', '--no-pull']));
    ok('instance before the handshake → exit 4', r.code === 4, r);
    legacy = false;

    /* ---- global applications, plain Global, shared scope names ---- */
    const G = ['init', '--json', '--no-interactive', '--name', 'HR Global Portal', '--no-pull'];
    r = await cli(G.concat(['--app', 'x_dup', '--update-set', 'HR work']));
    ok(
        'a scope name two apps share → exit 2 listing both by id',
        r.code === 2 && r.out.includes('1a'.repeat(16)) && r.out.includes('Dup two'),
        r
    );
    r = await cli(G.concat(['--app', GA, '--update-set', 'HR Global work']));
    ok('global app without --namespace → exit 2 naming it', r.code === 2 && /--namespace/.test(r.out), r);
    r = await cli(G.concat(['--app', 'global', '--namespace', 'sn', '--update-set', 'HR Global work']));
    ok('a restricted namespace → exit 2', r.code === 2 && /reserved/.test(r.out), r);
    r = await cli(G.concat(['--app', GA, '--namespace', 'x_hr', '--update-set', 'HR Global work']));
    ok("another app's scope as the namespace → exit 2", r.code === 2 && /scope name of HR/.test(r.out), r);
    r = await cli(G.concat(['--app', GA, '--namespace', 'hr-global', '--update-set', 'Default']));
    ok('a Default set of a global app → exit 2', r.code === 2 && /Default update set/.test(r.out), r);
    posts.length = 0;
    r = await cli(G.concat(['--app', GA, '--namespace', 'hr-global', '--update-set', 'HR Global work']));
    const gSent = posts.find((x) => x.path === '/write/create_portal')?.body;
    const gDry = json(r.out);
    ok(
        'global app dry run: app by sys_id, its named set, the planned dependency',
        r.code === 0 &&
            gSent?.app === GA &&
            gSent.updateSet === '4'.repeat(32) &&
            gDry?.plan?.dependency?.action === 'create' &&
            gDry.answers.namespace === 'hr-global',
        { r, gSent }
    );
    r = await cli([
        'init',
        '--no-interactive',
        '--name',
        'HR Global Portal',
        '--no-pull',
        '--app',
        GA,
        '--namespace',
        'hr-global',
        '--update-set',
        'HR Global work',
    ]);
    ok(
        'global app dry run (text): label, namespace and dependency lines',
        r.code === 0 &&
            /HR Global · Global app/.test(r.out) &&
            /namespace hr-global/.test(r.out) &&
            /dependency HR Global · Global app gets a dependency on React Portal 1\.95\.0/.test(r.out),
        r
    );
    posts.length = 0;
    r = await cli(G.concat(['--app', 'global', '--namespace', 'hr', '--update-set', 'HR Global work']));
    ok(
        'plain Global: app global, no dependency planned',
        r.code === 0 &&
            posts.find((x) => x.path === '/write/create_portal')?.body.app === 'global' &&
            !json(r.out)?.plan?.dependency,
        r
    );

    /* ---- new component ---- */
    const ws = join(HOME, 'ws');
    mkdirSync(ws, { recursive: true });
    writeFileSync(join(ws, 'forge.workspace.json'), JSON.stringify({ format: 1, instances: {} }));
    r = await cli(['new', 'component', 'acme/order-card', '--json'], ws);
    const dir = join(ws, 'components', '@acme', 'order-card');
    const cj = existsSync(join(dir, 'component.json'))
        ? JSON.parse(readFileSync(join(dir, 'component.json'), 'utf8'))
        : null;
    ok(
        'new component (widget): component.json, main.tsx, options.schema.json',
        r.code === 0 &&
            cj?.kind === 'widget' &&
            cj?.name === 'Order Card' &&
            existsSync(join(dir, 'main.tsx')) &&
            existsSync(join(dir, 'options.schema.json')),
        r
    );
    ok(
        'new component: Prettier style (semicolons, 4 spaces)',
        /;\n/.test(readFileSync(join(dir, 'main.tsx'), 'utf8')) &&
            /\n {4}"name"/.test(readFileSync(join(dir, 'component.json'), 'utf8')),
        readFileSync(join(dir, 'main.tsx'), 'utf8')
    );
    r = await cli(['new', 'component', 'acme/helpers', '--kind', 'utility', '--json'], ws);
    ok(
        'new component (utility): no options schema',
        r.code === 0 && !existsSync(join(ws, 'components', '@acme', 'helpers', 'options.schema.json')),
        r
    );
    r = await cli(['new', 'component', 'acme/order-card', '--json'], ws);
    ok('new component: an existing folder → exit 2', r.code === 2, r);
    r = await cli(['new', 'component', 'Acme/x', '--json'], ws);
    ok('new component: a bad id → exit 2', r.code === 2, r);
    // The shared id rules: the workspace app's scope is the default namespace, React Portal's namespaces are refused.
    const ws2 = join(HOME, 'ws2');
    mkdirSync(ws2, { recursive: true });
    writeFileSync(
        join(ws2, 'forge.workspace.json'),
        JSON.stringify({ format: 1, instances: { dev1: { app: { id: 'a1', name: 'Acme CRM', scope: 'x_acme_crm' } } } })
    );
    r = await cli(['new', 'component', 'order-list', '--json'], ws2);
    ok(
        'new component: a bare key takes the app scope as namespace',
        r.code === 0 && existsSync(join(ws2, 'components', '@x_acme_crm', 'order-list', 'main.tsx')),
        r
    );
    r = await cli(['new', 'component', 'app/order-list', '--json'], ws2);
    ok('new component: a React Portal namespace in another app → exit 2', r.code === 2, r);
    r = await cli(['new', 'component', 'acme/order_list', '--json'], ws2);
    ok('new component: an underscore in the key → exit 2', r.code === 2, r);
    r = await cli(['new', 'component', 'acme/x-y', '--json', '--no-interactive']);
    ok('new component outside a workspace → exit 2', r.code === 2, r);

    /* ---------- init --component (component workspaces) ---------- */
    const CW = ['init', '--component', '--json', '--no-interactive', '--no-git', '--no-skills'];
    r = await cli([...CW, '--update-set', 'HR work']);
    ok('init --component without --app → exit 2', r.code === 2 && /--app/.test(r.out), r);
    r = await cli([...CW, '--app', 'x_hr']);
    ok('init --component without an update set → exit 2', r.code === 2 && /--update-set/.test(r.out), r);
    r = await cli([...CW, '--app', 'x_hr', '--update-set', 'HR work', '--pull', 'Bad/Id']);
    ok('init --component: a bad --pull id → exit 2', r.code === 2 && /--pull/.test(r.out), r);
    r = await cli([...CW, '--app', 'x_312987_portal', '--update-set', 'HR work']);
    ok("init --component: React Portal's own app → exit 2", r.code === 2 && /React Portal itself/.test(r.out), r);
    noComponents = true;
    r = await cli([...CW, '--app', 'x_hr', '--update-set', 'HR work']);
    ok(
        'init --component on a React Portal without the feature → incompatible',
        r.code !== 0 && /no component workspaces/.test(r.out),
        r
    );
    noComponents = false;
    const cwDir = join(HOME, 'hr-components');
    r = await cli([
        ...CW,
        '--app',
        'x_hr',
        '--update-set',
        'HR work',
        '--pull',
        'x_hr/card',
        '--new',
        'x_hr/badge',
        '--kind',
        'primitive',
        '--out',
        cwDir,
    ]);
    const cwOut = json(r.out);
    ok('init --component: pull + new', r.code === 0 && cwOut && cwOut.ok && cwOut.kind === 'component', r);
    ok(
        'init --component: asked the app and the component, no portal',
        snapshots.some((q) => q.app === 'c'.repeat(32) || q.app === 'x_hr') && snapshots.every((q) => !q.portal),
        snapshots
    );
    const cwMan = JSON.parse(readFileSync(join(cwDir, 'forge.workspace.json'), 'utf8'));
    const cwInst: any = Object.values(cwMan.instances)[0];
    ok(
        'init --component: manifest kind, set and components',
        cwMan.kind === 'component' &&
            cwInst.updateSet.name === 'HR work' &&
            cwInst.components.join() === 'x_hr/badge,x_hr/card',
        cwMan
    );
    ok(
        'init --component: the pulled and the new component',
        existsSync(join(cwDir, 'components', '@x_hr', 'card', 'main.tsx')) &&
            existsSync(join(cwDir, 'components', '@x_hr', 'badge', 'main.tsx'))
    );
    ok('init --component: no portal.mjs', !existsSync(join(cwDir, 'portal.mjs')));
    r = await cli([...CW, '--app', 'x_hr', '--update-set', 'HR work', '--out', cwDir]);
    ok('init --component into a non-empty folder → exit 2', r.code === 2, r);
    /* ---- global applications and plain Global ---- */
    r = await cli([...CW, '--app', GB, '--update-set', 'HR Global work', '--out', join(HOME, 'gb-components')]);
    ok(
        'init --component in a global app without --namespace → exit 2 naming it',
        r.code === 2 && /--namespace/.test(r.out),
        r
    );
    r = await cli([
        ...CW,
        '--app',
        GB,
        '--namespace',
        'spike-b',
        '--update-set',
        'Default',
        '--out',
        join(HOME, 'gb-components'),
    ]);
    ok('init --component: a Default set of a global app → exit 2', r.code === 2 && /Default update set/.test(r.out), r);
    r = await cli([
        ...CW,
        '--app',
        GB,
        '--namespace',
        'spike-b',
        '--update-set',
        'HR Global work',
        '--out',
        join(HOME, 'gb-components'),
        '--dry-run',
    ]);
    const gbDry = json(r.out);
    ok(
        'init --component in a global app: by id, label, namespace in the plan',
        r.code === 0 &&
            gbDry?.app?.id === GB &&
            gbDry.app.label === 'Spike B · Global app' &&
            gbDry.plan.some((l: string) => /Spike B · Global app.*namespace spike-b/.test(l)),
        r
    );

    r = await cli(['pull', '--component', 'Nope', '--json', '--no-interactive'], cwDir);
    ok('pull --component: a bad id → exit 2', r.code === 2, r);
    r = await cli(['new', 'component', 'x_hr/third', '--json'], cwDir);
    const after = JSON.parse(readFileSync(join(cwDir, 'forge.workspace.json'), 'utf8'));
    ok(
        'new component in a component workspace joins the tracked list',
        r.code === 0 && (Object.values(after.instances)[0] as any).components.includes('x_hr/third'),
        r
    );
} finally {
    server.stop(true);
}
console.log(failures ? `\n${failures} failure(s)` : '\nall passed');
process.exit(failures ? 1 : 0);
