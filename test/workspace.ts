/**
 * The workspace commands (pull, status, diff, resolve, check, push, rename).
 *
 * Offline (always): argument parsing and help, the usage errors and their exit code 2, workspace discovery
 * (--dir, parent folders), the instance check against the manifest, a local rename in a fixture workspace, and
 * the human-output helpers (cliText, prettierConfigFor). A mocked /status stands in for the instance; no OS
 * keyring (RPFORGE_KEY_SOURCE=env in a throwaway RPFORGE_HOME).
 *
 * Live (--live, READ-ONLY): pulls a portal into a temporary folder with the real profile store and checks that
 * status is clean, diff is empty, check is ok and a push plans nothing; then edits a file locally and checks that
 * status sees it, push without --yes only plans it, a force push without --confirm stops (exit 2) before writing,
 * and resolve take-instance puts the file back. Every live run but the force-guard one has FORGE_DRY_RUN=1, and
 * no run passes --yes together with a matching --confirm, so nothing can be written.
 *
 *   bun run test/workspace.ts [--dist]
 *   bun run test/workspace.ts --live [--profile <name>] [--portal saleswon] [--update-set "<name>"] [--dist]
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, appendFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { cliText, syncText } from '#src/render.ts';
import { prettierConfigFor } from '#src/commands/workspace.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = process.argv.includes('--dist');
const LIVE = process.argv.includes('--live');
const arg = (name: string) => {
    const i = process.argv.indexOf(name);
    return i > 0 ? process.argv[i + 1] : '';
};
const HOME = mkdtempSync(join(tmpdir(), 'rpforge-ws-'));
const WORK = mkdtempSync(join(tmpdir(), 'rpforge-ws-work-'));
const KEY = randomBytes(32).toString('base64');
const PASSWORD = 'pw-ws-1234';

let failures = 0;
function ok(label: string, cond: unknown, detail?: unknown): void {
    if (!cond) failures++;
    console.log(
        `${cond ? 'PASS' : 'FAIL'}  ${label}${cond ? '' : '  ' + String(JSON.stringify(detail)).slice(0, 800)}`
    );
}
const json = (s: string) => {
    try {
        return JSON.parse(s);
    } catch {
        return null;
    }
};

function cli(
    args: string[],
    opts: { cwd?: string; env?: Record<string, string>; stdin?: string; realHome?: boolean } = {}
): Promise<{ code: number; out: string; err: string }> {
    const cmd = DIST ? 'node' : 'bun';
    const argv = DIST ? [join(ROOT, 'dist', 'cli.mjs'), ...args] : ['run', join(ROOT, 'src', 'cli.ts'), ...args];
    const env: Record<string, string> = opts.realHome
        ? { ...(process.env as Record<string, string>), NO_COLOR: '1', ...opts.env }
        : {
              PATH: process.env.PATH || '',
              SystemRoot: process.env.SystemRoot || '',
              RPFORGE_HOME: HOME,
              RPFORGE_KEY_SOURCE: 'env',
              RPFORGE_ENCRYPTION_KEY: KEY,
              NO_COLOR: '1',
              ...opts.env,
          };
    delete env.CI;
    return new Promise((done) => {
        const p = spawn(cmd, argv, { env, cwd: opts.cwd || WORK });
        let out = '';
        let err = '';
        p.stdout.on('data', (d) => (out += d));
        p.stderr.on('data', (d) => (err += d));
        p.on('close', (code) => done({ code: code ?? -1, out, err }));
        p.stdin.end(opts.stdin ?? '');
    });
}

/* ---------------- helpers (in process) ---------------- */
ok(
    'cliText: workspace_rename hint → rpforge rename',
    cliText('run workspace_rename { from: "page:a", to: "page:b" } to keep') ===
        'run rpforge rename page:a page:b to keep'
);
ok(
    'cliText: workspace_push plan hint → rpforge push --plan-hash',
    cliText('then workspace_push { workspace, planHash: "abc123" } to write it') ===
        'then rpforge push --plan-hash abc123 to write it'
);
ok(
    'cliText: a force plan hint keeps --force and asks for --confirm',
    /rpforge push --force --plan-hash ab12 --confirm/.test(
        cliText('workspace_push { workspace, planHash: "ab12", force: true }')
    )
);
ok(
    'cliText: bare tool names',
    cliText('workspace_diff, then workspace_resolve') === 'rpforge diff, then rpforge resolve'
);
{
    // The behind / ahead line (no color with NO_COLOR-less plain functions: c is identity here).
    const plain = { c: new Proxy({}, { get: () => (s: string) => s }) } as any;
    ok('syncText: up to date', syncText(plain, 0, 0) === 'up to date with the instance');
    ok(
        'syncText: behind and ahead',
        syncText(plain, 3, 1) === 'behind the instance by 3 (rpforge pull) · ahead by 1 (rpforge push)',
        syncText(plain, 3, 1)
    );
}
const styleDir = mkdtempSync(join(tmpdir(), 'rpforge-style-'));
mkdirSync(join(styleDir, 'a', 'ws'), { recursive: true });
ok('prettierConfigFor: none found → built-in style', prettierConfigFor(join(styleDir, 'a', 'ws')) === '');
writeFileSync(join(styleDir, '.prettierrc.json'), '{ "semi": true }');
ok('prettierConfigFor: a parent .prettierrc.json applies', prettierConfigFor(join(styleDir, 'a', 'ws')) !== '');
rmSync(styleDir, { recursive: true, force: true });

/* ---------------- mock instance (/status only) ---------------- */
const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
        const u = new URL(req.url);
        const good = (req.headers.get('authorization') || '') === 'Basic ' + btoa(`dev:${PASSWORD}`);
        if (!good) return Response.json({ error: { message: 'User Not Authenticated' } }, { status: 401 });
        if (u.pathname === '/api/x_312987_portal/rp_forge/status')
            return Response.json({
                result: { data: { enabled: true, user: 'dev', capabilities: { author: true, design: true } } },
            });
        return Response.json({ error: { message: 'not found' } }, { status: 404 });
    },
});
const INSTANCE = `http://127.0.0.1:${server.port}`;

try {
    let r = await cli(
        [
            'auth',
            'add',
            'dev',
            '--instance',
            INSTANCE,
            '--kind',
            'basic',
            '--user',
            'dev',
            '--password-stdin',
            '--json',
        ],
        { stdin: PASSWORD + '\n' }
    );
    ok('setup: a profile on the mock instance', r.code === 0, r);

    for (const c of ['pull', 'status', 'diff', 'resolve', 'check', 'push', 'rename']) {
        r = await cli([c, '--help']);
        ok(`${c} --help`, r.code === 0 && r.out.includes(`rpforge ${c}`), r);
    }
    // The re-pull (.plans/forge-repull.md): the dry run and the quick behind check.
    r = await cli(['pull', '--help']);
    ok('pull --help names --check and the re-pull', /--check/.test(r.out) && /re-pull/.test(r.out), r.out);
    r = await cli(['status', '--help']);
    ok('status --help names --quick', /--quick/.test(r.out), r.out);

    r = await cli(['status', '--json']);
    ok(
        'status outside a workspace → exit 2, JSON error naming --dir',
        r.code === 2 && json(r.out)?.ok === false && /--dir/.test(json(r.out)?.error?.message || ''),
        r
    );
    r = await cli(['push', '--no-interactive']);
    ok('push outside a workspace → exit 2', r.code === 2 && /No workspace here/.test(r.err), r);
    r = await cli(['pull', '--no-interactive']);
    ok('pull without a portal outside a workspace → exit 2', r.code === 2 && /needs a portal/.test(r.err), r);
    r = await cli(['pull', 'x', '--mode', 'sideways', '--no-interactive']);
    ok('pull --mode with a bad value → exit 2', r.code === 2 && /--mode/.test(r.err), r);
    r = await cli(['diff', '--against', 'nowhere', '--no-interactive']);
    ok('diff --against with a bad value → exit 2', r.code === 2 && /--against/.test(r.err), r);
    r = await cli(['rename', 'page:a']);
    ok('rename with one argument → exit 2 (usage)', r.code === 2, r);

    // A workspace that tracks another instance.
    const other = join(WORK, 'other');
    mkdirSync(join(other, 'components'), { recursive: true });
    writeFileSync(
        join(other, 'forge.workspace.json'),
        JSON.stringify({
            format: 1,
            ignore: [],
            images: [],
            instances: { dev99999: { portal: { slug: 'other', id: 'x' }, records: {} } },
        })
    );
    writeFileSync(join(other, 'portal.mjs'), "export default { slug: 'other', pages: [] };\n");
    r = await cli(['status', '-p', 'dev', '--no-interactive'], { cwd: join(other, 'components') });
    ok(
        'status in a subfolder finds the workspace; another instance → exit 2 naming it',
        r.code === 2 && /tracks dev99999, not 127/.test(r.err),
        r
    );
    r = await cli(['--dir', other, 'push', '-p', 'dev', '--json']);
    ok('--dir points at the workspace (push, other instance → exit 2)', r.code === 2 && /dev99999/.test(r.out), r);
    r = await cli(['resolve', '--dir', other, 'page:home', '--no-interactive']);
    ok(
        'resolve without an action → exit 2 naming the actions',
        r.code === 2 && /take-instance\|take-local\|merge/.test(r.err),
        r
    );

    // A local rename: no instance needed.
    const fx = join(WORK, 'fx');
    mkdirSync(fx, { recursive: true });
    writeFileSync(
        join(fx, 'forge.workspace.json'),
        JSON.stringify({ format: 1, ignore: [], images: [], instances: {} })
    );
    writeFileSync(
        join(fx, 'portal.mjs'),
        "export default {\n    slug: 'fx',\n    name: 'Fx',\n    home: 'a',\n    pages: [{ route: 'a', title: 'A' }],\n};\n"
    );
    r = await cli(['rename', 'page:a', 'page:b', '--json'], { cwd: fx });
    const renamed = json(r.out);
    const after = readFileSync(join(fx, 'portal.mjs'), 'utf8');
    ok(
        'rename: local, no profile needed; references follow (home); same result shape as workspace_rename',
        r.code === 0 &&
            renamed?.renamed?.from === 'page:a' &&
            renamed?.renamed?.to === 'page:b' &&
            /home: 'b'/.test(after) &&
            /route: 'b'/.test(after),
        { r, after }
    );
    r = await cli(['rename', 'page:nope', 'page:b2', '--json'], { cwd: fx });
    ok('rename of a missing key → exit 1 with the engine message', r.code === 1 && /page:nope/.test(r.out), r);
} finally {
    server.stop(true);
}

/* ---------------- live, read-only ---------------- */
if (LIVE) {
    const portal = arg('--portal') || 'saleswon';
    const set = arg('--update-set') || 'SalesWon portal (React Portal)';
    const profile = arg('--profile') ? ['-p', arg('--profile')] : [];
    const dry = { FORGE_DRY_RUN: '1' };
    const ws = join(WORK, 'live', portal);
    const live = (args: string[], env: Record<string, string> = dry, cwd = ws) =>
        cli([...args, ...profile, '--no-interactive'], { realHome: true, env, cwd });
    mkdirSync(join(WORK, 'live'), { recursive: true });

    let r = await live(['pull', portal, '--out', ws, '--update-set', set, '--json'], dry, WORK);
    const pulled = json(r.out);
    ok(`live: pull ${portal} into a temporary folder`, r.code === 0 && pulled?.mode === 'fresh', r);
    ok(`live: ${pulled?.counts?.files} files pulled`, pulled?.counts?.files > 0, pulled?.counts);
    r = await live(['status', '--json']);
    ok('live: status clean (profile found from the manifest)', r.code === 0 && json(r.out)?.clean === true, r);
    r = await live(['diff', '--json']);
    ok('live: diff empty', r.code === 0 && json(r.out)?.entries?.length === 0, r);
    r = await live(['check', '--json']);
    ok('live: check ok, nothing to push', r.code === 0 && json(r.out)?.ok === true, r);
    r = await live(['push', '--json']);
    ok('live: push (dry run) plans nothing', r.code === 0 && json(r.out)?.nothingToPush === true, r);
    r = await live(['pull', '--json']);
    ok('live: pull inside the workspace re-syncs it', r.code === 0 && json(r.out)?.status?.clean === true, r);

    const comps = readdirSync(join(ws, 'components'));
    const first = join(ws, 'components', comps[0], readdirSync(join(ws, 'components', comps[0]))[0], 'main.tsx');
    appendFileSync(first, '// rpforge live test\n');
    r = await live(['status', '--json']);
    const st = json(r.out);
    ok('live: a local edit shows as one local change', r.code === 0 && st?.counts?.local === 1, st?.counts);
    const key = st?.local?.[0]?.key;
    r = await live(['diff', key, '--json']);
    ok('live: diff <key> shows the added line', /rpforge live test/.test(r.out), r);
    r = await live(['push', '--json'], {});
    const plan = json(r.out);
    ok(
        'live: push without --yes only plans (one update, a planHash, nothing written)',
        r.code === 0 && plan?.dryRun === true && plan?.planHash && /--plan-hash/.test(plan?.next || ''),
        plan
    );
    r = await live(['push', '--force', '--yes', '--json'], {});
    ok('live: force push without --confirm stops before writing (exit 2)', r.code === 2, r);
    r = await live(['resolve', 'take-instance', key, '--json']);
    ok(
        'live: resolve take-instance puts the file back (clean)',
        r.code === 0 && json(r.out)?.status?.clean === true,
        r
    );
}

rmSync(HOME, { recursive: true, force: true });
rmSync(WORK, { recursive: true, force: true });
console.log(failures ? `\n${failures} failure(s)` : '\nall passed');
process.exit(failures ? 1 : 0);
