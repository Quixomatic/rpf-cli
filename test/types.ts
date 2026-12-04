/**
 * `rpf types` against a mocked instance (pure env sign-in, no profile store): the editor types of a component
 * workspace fixture.
 *
 *   - `rpf types --check` before anything: stale, exit 1, no files written, no instance call;
 *   - `rpf types --no-deps`: tsconfig.json + .forge/types (host and React declarations) offline;
 *   - `rpf types`: .forge/deps copies of the imported records over GET /component/source (two hops), the root config
 *     linked (never rewritten), then `--check` up to date (exit 0);
 *   - an own tsconfig.json: untouched, a warning;
 *   - outside a workspace: exit 2.
 *
 *   bun run test/types.ts            (source, Bun)
 *   bun run test/types.ts --dist     (dist/cli.mjs, Node: the bundle finds its assets/types)
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = process.argv.includes('--dist');
const HOME = mkdtempSync(join(tmpdir(), 'rpforge-types-'));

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
const json = (s: string) => {
    try {
        return JSON.parse(s);
    } catch {
        return null;
    }
};

/* ---------------- mock instance ---------------- */

const SOURCES: Record<string, { path: string; content: string }[]> = {
    'app/field': [
        {
            path: 'main.tsx',
            content:
                "import { cn } from 'utilities:cn';\nimport { fmt } from 'utilities:app/format';\n\n/** A field. */\nexport function Field(p: { label: string }) {\n    return <span className={cn('f')}>{fmt(p.label)}</span>;\n}\n",
        },
    ],
    'app/format': [{ path: 'main.tsx', content: 'export const fmt = (s: string) => s.trim();\n' }],
};
const asked: string[] = [];
const respond = (data: unknown) => Response.json({ result: { data } });
const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
        const u = new URL(req.url);
        const path = u.pathname.replace('/api/x_312987_portal/rp_forge', '');
        if (path === '/status')
            return respond({ enabled: true, user: 'dev', reactPortal: '1.87.0', forgeApi: 1, globalHelpers: '1.7.0' });
        if (path === '/component/source') {
            const ref = u.searchParams.get('ref') || '';
            asked.push(ref);
            const files = SOURCES[ref];
            if (!files)
                return Response.json(
                    { result: { error: { code: 'not_found', message: `No component "${ref}"` } } },
                    { status: 404 }
                );
            return respond({ id: '1'.repeat(32), uniqueId: ref, revision: '3', kind: 'widget', files });
        }
        return Response.json(
            { result: { error: { code: 'not_mocked', message: 'not mocked ' + path } } },
            { status: 500 }
        );
    },
});
const INSTANCE = `http://127.0.0.1:${server.port}`;

/**
 * Runs the CLI (source on Bun, or the bundle on Node).
 * @param args the arguments
 * @param cwd the folder it runs in
 */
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

/**
 * A component workspace tracking the mock instance, with one component importing app/field.
 * @param dir the folder
 */
function workspace(dir: string): void {
    const put = (rel: string, text: string) => {
        mkdirSync(dirname(join(dir, rel)), { recursive: true });
        writeFileSync(join(dir, rel), text);
    };
    put(
        'forge.workspace.json',
        JSON.stringify({
            format: 1,
            kind: 'component',
            ignore: [],
            images: [],
            instances: {
                '127': {
                    url: INSTANCE,
                    app: { id: 'c'.repeat(32), scope: 'x_acme', name: 'Acme' },
                    updateSet: { id: 'a'.repeat(32), name: 'Acme' },
                    portal: { slug: '', id: '' },
                    components: ['acme/card'],
                    records: {},
                },
            },
        })
    );
    put('components/@acme/card/component.json', '{ "kind": "widget" }\n');
    put(
        'components/@acme/card/main.tsx',
        "import { Field } from 'components:app/field';\nimport { Button } from 'components:button';\n\nexport default function Card() {\n    return <Button><Field label=\"x\" /></Button>;\n}\n"
    );
}

try {
    const ws = join(HOME, 'ws');
    workspace(ws);

    let r = await cli(['types', '--check', '--json', '--no-interactive', '--dir', ws]);
    let j = json(r.out);
    ok('--check before anything: stale, exit 1', r.code === 1 && j && j.upToDate === false, r);
    ok('--check writes nothing and asks nothing', !existsSync(join(ws, 'tsconfig.json')) && asked.length === 0);

    r = await cli(['types', '--no-deps', '--json', '--no-interactive', '--dir', ws]);
    j = json(r.out);
    ok('--no-deps: exit 0, tsconfig.json written', r.code === 0 && j && j.tsconfig === 'written', r);
    ok(
        '--no-deps: host and React declarations, no instance call',
        existsSync(join(ws, '.forge/types/host-kit.d.ts')) &&
            existsSync(join(ws, '.forge/types/portal-runtime.d.ts')) &&
            existsSync(join(ws, '.forge/types/node_modules/@types/react/index.d.ts')) &&
            existsSync(join(ws, '.forge/types/node_modules/csstype/index.d.ts')) &&
            asked.length === 0,
        { asked, warnings: j && j.warnings }
    );
    ok(
        'tsconfig.json extends the base',
        JSON.parse(readFileSync(join(ws, 'tsconfig.json'), 'utf8')).extends === './.forge/types/tsconfig.base.json'
    );

    r = await cli(['types', '--json', '--no-interactive', '--dir', ws]);
    j = json(r.out);
    ok('types: exit 0, root config linked', r.code === 0 && j && j.tsconfig === 'linked', r);
    ok(
        'types: two records copied into .forge/deps (app/field, then app/format)',
        j &&
            j.deps.records === 2 &&
            existsSync(join(ws, '.forge/deps/@app/field/main.tsx')) &&
            existsSync(join(ws, '.forge/deps/@app/format/main.tsx')) &&
            asked.join() === 'app/field,app/format',
        { deps: j && j.deps, asked }
    );

    r = await cli(['types', '--check', '--no-interactive', '--dir', ws]);
    ok('--check after: up to date, exit 0 (human output)', r.code === 0 && /up to date/.test(r.out), r);

    // An own tsconfig.json stays as it is.
    const own = join(HOME, 'own');
    workspace(own);
    writeFileSync(join(own, 'tsconfig.json'), '{}\n');
    r = await cli(['types', '--no-deps', '--no-interactive', '--dir', own]);
    ok(
        'own tsconfig.json: untouched, a warning naming the extends line',
        r.code === 0 && readFileSync(join(own, 'tsconfig.json'), 'utf8') === '{}\n' && /extends/.test(r.out),
        r
    );

    r = await cli(['types', '--json', '--no-interactive', '--dir', join(HOME, 'nowhere')]);
    ok('outside a workspace: exit 2', r.code === 2, r);
} finally {
    server.stop(true);
    rmSync(HOME, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
