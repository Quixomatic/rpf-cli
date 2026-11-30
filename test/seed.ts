/**
 * rpforge seed against a mocked instance (pure env sign-in, no profile store):
 *   - the pack inventory (units, components, dependencies from placements, layouts and imports, images) and the
 *     portal.mjs re-targeting (slug, name, app, update set, /site/<slug> links);
 *   - usage errors (no portal.mjs, no update set in non-interactive mode, a pack that tracks another instance);
 *   - the plan: only dry runs are sent, the plan hash, the follow-up command; --dry-run; --plan-hash mismatch;
 *   - failed checks (a pack component or theme already on the instance, a missing or unbuilt dependency, a taken
 *     slug) stop with exit 1 before any write;
 *   - --yes: the update set, then the draft (requestId, planHash), the copy (--out), portal.mjs re-targeted, the
 *     instance tracked with an empty base and an open seed mark; the mocked push then fails, so a re-run is the
 *     resume path (it finishes the push).
 *
 *   bun run test/seed.ts            (source, Bun)
 *   bun run test/seed.ts --dist     (dist/cli.mjs, Node)
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { packInventory, retargetPortal, retargetPreview } from '@quixomatic/rpf-core/workspace/seed.ts';
import { compileOrder } from '@quixomatic/rpf-core/workspace/push.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = process.argv.includes('--dist');
const HOME = mkdtempSync(join(tmpdir(), 'rpforge-seed-'));

let failures = 0;
function ok(label: string, cond: unknown, detail?: unknown): void {
    if (!cond) failures++;
    console.log(
        `${cond ? 'PASS' : 'FAIL'}  ${label}${cond ? '' : '  ' + String(JSON.stringify(detail)).slice(0, 900)}`
    );
}
const json = (s: string) => {
    try {
        return JSON.parse(s);
    } catch {
        return null;
    }
};

/* ---------------- a fixture pack ---------------- */

function writePack(dir: string): void {
    const put = (rel: string, text: string) => {
        mkdirSync(dirname(join(dir, rel)), { recursive: true });
        writeFileSync(join(dir, rel), text);
    };
    put(
        'portal.mjs',
        `// Acme portal.\nexport default ${JSON.stringify(
            {
                slug: 'acme',
                name: 'Acme',
                app: 'x_acme',
                updateSet: 'Acme (React Portal)',
                active: false,
                theme: 'acme',
                layout: 'app-shell',
                home: 'home',
                pages: [
                    {
                        route: 'home',
                        name: 'Home',
                        order: 100,
                        widgets: [{ key: 'hello', c: 'acme/hello', order: 100 }],
                    },
                    {
                        route: 'list',
                        name: 'List',
                        order: 200,
                        widgets: [{ key: 'list', c: 'list-view', order: 100, availableFor: ['Acme staff'] }],
                    },
                ],
                menus: [
                    {
                        key: 'primary',
                        name: 'Primary',
                        items: [
                            { label: 'List', page: 'list', order: 100 },
                            { label: 'Docs', url: '/x/312987/portal/site/acme/params/page-id/docs', order: 200 },
                        ],
                    },
                ],
            },
            null,
            4
        )};\n`
    );
    put(
        'components/@acme/hello/component.json',
        JSON.stringify({ name: 'Hello', kind: 'widget', description: 'Says hello.' }, null, 4) + '\n'
    );
    put(
        'components/@acme/hello/main.tsx',
        "import { RecordForm } from 'components:app/record-form';\nexport default function Hello() {\n    return <RecordForm />;\n}\n"
    );
    put('components/@acme/hello/util.ts', 'export const x = 1;\n');
    put('themes/acme/theme.json', JSON.stringify({ key: 'acme', name: 'Acme', active: true }, null, 4) + '\n');
    put('themes/acme/tokens.json', JSON.stringify({ light: { primary: 'oklch(0.5 0.1 250)' } }, null, 4) + '\n');
    put('assets/acme-logo.svg', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>\n');
}

const PACK = join(HOME, 'pack');
writePack(PACK);

/* ---------------- unit: inventory and re-targeting ---------------- */

const inv = await packInventory(PACK);
ok(
    'inventory: units, components, theme, images',
    inv.slug === 'acme' &&
        inv.units.page === 2 &&
        inv.units.placement === 2 &&
        inv.units.item === 2 &&
        inv.components.length === 1 &&
        inv.components[0].uid === 'acme/hello' &&
        inv.sourceFiles === 1 &&
        inv.themes.join() === 'acme' &&
        inv.images.join() === 'acme-logo.svg' &&
        inv.problems.length === 0,
    inv
);
ok(
    'inventory: dependencies from placements, the layout and imports (own components excluded)',
    inv.dependencies.join(',') === 'app/app-shell,app/list-view,app/record-form',
    inv.dependencies
);
ok(
    'inventory: the empty draft records (portal, Home, primary) are overwrites; footer and account are left alone',
    inv.draftKeys.join(',') === 'portal:acme,page:home,menu:primary' &&
        inv.draftLeftovers.join(',') === 'menu:footer,menu:account' &&
        !inv.createKeys.includes('page:home') &&
        inv.createKeys.includes('page:list'),
    inv
);
ok('inventory: criteria names', inv.criteria.join() === 'Acme staff', inv.criteria);

{
    const copy = join(HOME, 'retarget');
    writePack(copy);
    const target = { slug: 'acme-test', name: 'Acme test', app: 'x_other', updateSet: 'Other' };
    const preview = await retargetPreview(copy, target);
    ok('retargetPreview: four fields and one link', preview.length === 5 && /1 link/.test(preview[4]), preview);
    ok(
        'retargetPreview writes nothing',
        readFileSync(join(copy, 'portal.mjs'), 'utf8').includes("slug: 'acme'") ||
            readFileSync(join(copy, 'portal.mjs'), 'utf8').includes('"slug": "acme"')
    );
    const r = await retargetPortal(copy, target);
    const text = readFileSync(join(copy, 'portal.mjs'), 'utf8');
    ok(
        'retargetPortal: portal.mjs follows (slug, name, app, set, /site/ links), header kept, Prettier style',
        r.changed.length === 5 &&
            text.startsWith('// Acme portal.\n') &&
            text.includes("slug: 'acme-test'") &&
            text.includes("app: 'x_other'") &&
            text.includes('/site/acme-test/params/page-id/docs') &&
            !text.includes('/site/acme/'),
        { r, text: text.slice(0, 400) }
    );
}

{
    // The push compiles new components in import order: a dependency before the components that import it.
    const dir = join(HOME, 'order');
    const comp = (uid: string, imports: string[]) => {
        const d = join(dir, 'components', '@' + uid);
        mkdirSync(d, { recursive: true });
        const lines = imports.map((x, i) => `import { X${i} } from '${x}';`);
        writeFileSync(join(d, 'main.tsx'), lines.concat(['export default () => null;', '']).join('\n'));
    };
    comp('ns/aaa-editor', ['components:ns/zzz-core', 'components:app/record-form']);
    comp('ns/mmm-board', ['utilities:ns/kkk-util', 'components:ns/zzz-core']);
    comp('ns/kkk-util', []);
    comp('ns/zzz-core', ['utilities:ns/kkk-util']);
    mkdirSync(join(dir, 'components', '@ns', 'aaa-editor'), { recursive: true });
    writeFileSync(
        join(dir, 'components', '@ns', 'aaa-editor', 'types.ts'),
        "import type { T } from 'components:ns/mmm-board';\n"
    );
    const order = compileOrder(
        { dir },
        ['ns/aaa-editor', 'ns/kkk-util', 'ns/mmm-board', 'ns/zzz-core'].map((uid) => ({ uid }))
    ).map((g) => g.uid);
    ok(
        'compileOrder: dependencies first (type-only imports ignored), alphabetical otherwise',
        order.join(',') === 'ns/kkk-util,ns/zzz-core,ns/aaa-editor,ns/mmm-board',
        order
    );
}

/* ---------------- mock instance ---------------- */

const state = {
    existing: new Set<string>(),
    unbuilt: new Set<string>(),
    themes: new Set<string>(),
    slugTaken: false,
};
const posts: { path: string; body: any }[] = [];
const respond = (data: unknown) => Response.json({ result: { data } });
const notFound = (what: string) =>
    Response.json({ result: { error: { code: 'not_found', message: `No ${what}` } } }, { status: 404 });
const APP = { id: 'c'.repeat(32), scope: 'x_acme', name: 'Acme', version: '1.0.0', current: false, reactPortal: false };
const OTHER = { id: 'e'.repeat(32), scope: 'x_other', name: 'Other', version: '1.0.0', reactPortal: false };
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
                reactPortal: '1.54.1',
                forgeApi: 1,
                globalHelpers: '1.7.0',
            });
        if (path === '/apps') return respond({ admin: true, apps: [APP, OTHER] });
        if (path === '/update-sets')
            return respond({
                sets: [{ id: 'a'.repeat(32), name: 'Default', isDefault: true, createdBy: 'admin' }],
            });
        if (path === '/portals/slug-available') {
            const slug = u.searchParams.get('slug');
            return respond(
                state.slugTaken
                    ? { slug, available: false, takenBy: { name: 'Taken', active: false }, suggestion: slug + '-2' }
                    : { slug, available: true }
            );
        }
        if (path === '/component') {
            const ref = u.searchParams.get('ref') || '';
            const isDep = ref.startsWith('app/');
            if ((isDep && !state.existing.has('!' + ref)) || state.existing.has(ref))
                return respond({
                    id: '1'.repeat(32),
                    uniqueId: ref,
                    build: { state: state.unbuilt.has(ref) ? 'failed' : 'ready' },
                });
            return notFound(`component "${ref}"`);
        }
        if (path === '/theme') {
            const ref = u.searchParams.get('ref') || '';
            return state.themes.has(ref) ? respond({ key: ref }) : notFound(`theme "${ref}"`);
        }
        if (path === '/preview') return respond({ studioUrl: 'https://mock/studio' });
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
                        creates: [
                            { table: 'x_312987_portal_portal', display: b.slug },
                            { table: 'x_312987_portal_page', display: 'home' },
                        ],
                        updates: [],
                        warnings: ['Created in Acme, update set "Default".'],
                        hash: 'cp-hash-1',
                    },
                    result: b.dryRun ? undefined : { id: '2'.repeat(32), slug: b.slug, active: false },
                });
        }
        // The workspace snapshot isn't mocked: the push after the create fails, which the test uses.
        return Response.json(
            { result: { error: { code: 'not_mocked', message: 'not mocked ' + path } } },
            { status: 500 }
        );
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
const SEED = ['seed', PACK, '--json', '--no-interactive'];
const writes = () => posts.filter((x) => x.body && x.body.dryRun === false);

try {
    let r = await cli(['seed', join(HOME, 'nope'), '--json', '--no-interactive']);
    ok('no portal.mjs → exit 2', r.code === 2 && /no portal\.mjs/.test(r.out), r);

    r = await cli(SEED);
    ok(
        'no update set named on the target, non-interactive → exit 2 naming --new-update-set',
        r.code === 2 && /--new-update-set/.test(r.out),
        r
    );

    posts.length = 0;
    r = await cli(SEED.concat(['--new-update-set']));
    let j = json(r.out);
    ok(
        'the plan: exit 0, checks ok, both plans, a plan hash and the follow-up command; nothing written',
        r.code === 0 &&
            j?.dryRun === true &&
            j.checks.every((c: any) => c.level === 'ok') &&
            j.plan.create.hash === 'cp-hash-1' &&
            j.plan.push.creates.components === 1 &&
            j.plan.push.overwrites.join(',') === 'portal:acme,page:home,menu:primary' &&
            /^[0-9a-f]{16}$/.test(j.plan.hash) &&
            j.next.includes('--yes --plan-hash ' + j.plan.hash) &&
            writes().length === 0,
        r
    );
    ok(
        'the plan: create_portal dry run is empty-source, in the app, planned against an existing set',
        posts.some(
            (x) =>
                x.path === '/write/create_portal' &&
                x.body.source.kind === 'empty' &&
                x.body.app === APP.id &&
                x.body.slug === 'acme' &&
                x.body.updateSet === 'a'.repeat(32)
        ) && j.target.updateSet === 'Acme (React Portal)',
        posts
    );
    ok(
        'the plan names the new set in the create warning',
        (j?.plan?.create?.warnings || []).some((w: string) => w.includes('the new update set "Acme (React Portal)"')),
        j?.plan?.create?.warnings
    );
    const hash = j?.plan?.hash;

    r = await cli(SEED.concat(['--new-update-set', '--slug', 'acme-2', '--name', 'Acme two']));
    j = json(r.out);
    ok(
        '--slug / --name: the target and the portal.mjs edits in the plan, a different hash',
        r.code === 0 &&
            j.target.slug === 'acme-2' &&
            j.plan.hash !== hash &&
            j.plan.local.some((l: string) => /slug: "acme" → "acme-2"/.test(l)),
        r
    );

    posts.length = 0;
    r = await cli(SEED.concat(['--new-update-set', '--yes', '--dry-run']));
    ok(
        '--dry-run with --yes: plan only, nothing written',
        r.code === 0 && json(r.out)?.dryRun === true && writes().length === 0,
        r
    );

    r = await cli(SEED.concat(['--new-update-set', '--yes', '--plan-hash', '0000000000000000']));
    ok(
        '--plan-hash mismatch → exit 1, nothing written',
        r.code === 1 && json(r.out)?.reason === 'plan_changed' && writes().length === 0,
        r
    );

    state.existing.add('acme/hello');
    state.themes.add('acme');
    r = await cli(SEED.concat(['--new-update-set', '--yes']));
    j = json(r.out);
    ok(
        'a pack component and theme already on the instance → exit 1 (refused), nothing written',
        r.code === 1 &&
            j?.refused === true &&
            j.checks.some((c: any) => c.level === 'fail' && /acme\/hello/.test(c.message)) &&
            j.checks.some((c: any) => c.level === 'fail' && /theme key/.test(c.message)) &&
            writes().length === 0,
        r
    );
    state.existing.clear();
    state.themes.clear();

    state.existing.add('!app/list-view');
    state.unbuilt.add('app/record-form');
    state.slugTaken = true;
    r = await cli(SEED.concat(['--new-update-set', '--yes']));
    j = json(r.out);
    ok(
        'a missing and an unbuilt dependency and a taken slug → exit 1 with all three named',
        r.code === 1 &&
            j.checks.some((c: any) => /missing.*app\/list-view/.test(c.message)) &&
            j.checks.some((c: any) => /no ready build.*app\/record-form \(failed\)/.test(c.message)) &&
            j.checks.some((c: any) => /slug "acme" is taken.*--slug acme-2/.test(c.message)) &&
            writes().length === 0,
        r
    );
    state.existing.clear();
    state.unbuilt.clear();
    state.slugTaken = false;

    // --yes into a copy: the set, the draft, the copy re-targeted and tracked; the (unmocked) push then fails.
    posts.length = 0;
    const OUT = join(HOME, 'seeded');
    r = await cli(
        SEED.concat([
            '--app',
            'x_other',
            '--new-update-set',
            'Other (React Portal)',
            '--slug',
            'acme-x',
            '--out',
            OUT,
            '--yes',
            '--request-id',
            'rq-1',
        ])
    );
    j = json(r.out);
    const w = writes();
    const manifest = existsSync(join(OUT, 'forge.workspace.json'))
        ? json(readFileSync(join(OUT, 'forge.workspace.json'), 'utf8'))
        : null;
    const inst = manifest && manifest.instances && manifest.instances['127'];
    ok(
        '--yes: the update set, then the draft with requestId and the plan hash',
        w.length === 2 &&
            w[0].path === '/write/create_update_set' &&
            w[0].body.name === 'Other (React Portal)' &&
            w[1].path === '/write/create_portal' &&
            w[1].body.updateSet === '9'.repeat(32) &&
            w[1].body.requestId === 'rq-1' &&
            w[1].body.planHash === 'cp-hash-1' &&
            w[1].body.app === OTHER.id,
        { w, r }
    );
    ok(
        '--out: the copy is re-targeted and tracked with an empty base and an open seed mark; the pack is untouched',
        existsSync(join(OUT, 'components/@acme/hello/main.tsx')) &&
            readFileSync(join(OUT, 'portal.mjs'), 'utf8').includes("slug: 'acme-x'") &&
            readFileSync(join(OUT, 'portal.mjs'), 'utf8').includes("app: 'x_other'") &&
            readFileSync(join(PACK, 'portal.mjs'), 'utf8').includes('"slug": "acme"') &&
            !existsSync(join(PACK, 'forge.workspace.json')) &&
            inst &&
            inst.portal.id === '2'.repeat(32) &&
            inst.updateSet.id === '9'.repeat(32) &&
            inst.app.scope === 'x_other' &&
            Object.keys(inst.records).length === 0 &&
            inst.seed &&
            inst.seed.done === false &&
            existsSync(join(OUT, '.forge/base/portal.mjs')),
        { manifest, out: r.out.slice(0, 600) }
    );
    ok(
        'the push failing after the create: exit 1, the draft reported, the re-run named',
        r.code === 1 &&
            j?.created?.id === '2'.repeat(32) &&
            (j.next || []).some((n: string) => n.startsWith('rpforge seed')),
        r
    );

    posts.length = 0;
    r = await cli(['seed', OUT, '--json', '--no-interactive']);
    j = json(r.out);
    ok(
        're-run on the tracked copy: the resume path (finishing), no create, exit 1 while the push still fails',
        j?.resumed === true &&
            j.finishing === true &&
            !posts.some((x) => x.path === '/write/create_portal') &&
            r.code !== 0,
        r
    );
    r = await cli(['seed', OUT, '--slug', 'x', '--json', '--no-interactive']);
    ok('re-run with a re-target flag → exit 2', r.code === 2, r);
    r = await cli(['seed', OUT, '--json', '--no-interactive'], HOME);
    void r;

    // A pack that tracks another instance needs --out.
    const OTHER_PACK = join(HOME, 'tracked');
    writePack(OTHER_PACK);
    writeFileSync(
        join(OTHER_PACK, 'forge.workspace.json'),
        JSON.stringify({
            format: 1,
            ignore: [],
            images: [],
            instances: { elsewhere: { reactPortal: '1.40.0', dependencies: {} } },
        })
    );
    r = await cli(['seed', OTHER_PACK, '--json', '--no-interactive', '--new-update-set']);
    ok('a pack tracking another instance, no --out → exit 2', r.code === 2 && /--out/.test(r.out), r);
} catch (e) {
    ok('seed tests threw', false, String((e as Error).stack || e));
} finally {
    server.stop(true);
}

console.log(failures ? `\n${failures} failure(s)` : '\nall passed');
process.exit(failures ? 1 : 0);
