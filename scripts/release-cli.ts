/**
 * The packaging proof before an npm publish (nothing is published):
 *
 *   1. build (dist/cli.mjs, skills/ from forge-core's guides) and check-pack (only the bundle, the skills, the README
 *      art, LICENSE, README and package.json; no app source, no internal names);
 *   2. `npm pack` into a temp folder, then `npm i -g --prefix <tmp> <tarball>` (a global install, from the registry
 *      for the dependencies, as users get it);
 *   3. with ONLY Node on PATH (no Bun): `rpforge --version`, `rpforge doctor --json` (your real profile store,
 *      read-only), `rpforge skills list`, `rpforge skills install --dir <tmp project>`;
 *   4. `npm view @quixomatic/rpf` (read-only): is the name still free, or which version is published;
 *   5. prints the publish command for a person to run with their one-time code. It never publishes.
 *
 *   bun run release:cli [-- --profile <name>] [-- --keep]
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const argv = process.argv.slice(2);
const opt = (name: string) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : '';
};
const profile = opt('--profile');
const keep = argv.includes('--keep');
const WIN = process.platform === 'win32';

let failures = 0;
const ok = (label: string, cond: unknown, detail?: unknown) => {
    if (!cond) failures++;
    console.log(
        `${cond ? 'PASS' : 'FAIL'}  ${label}${cond || detail === undefined ? '' : '\n      ' + String(detail).trim().split('\n').join('\n      ')}`
    );
};
const run = (cmd: string, args: string[], o: { cwd?: string; env?: NodeJS.ProcessEnv } = {}) =>
    spawnSync(cmd, args, { cwd: o.cwd || ROOT, env: o.env || process.env, encoding: 'utf8', shell: WIN });

console.log(`rpforge ${pkg.version}: packaging proof (nothing is published)\n`);

// 1. Build and check the package contents.
let r = run('bun', ['run', 'check:pack']);
ok('build + check-pack', r.status === 0, (r.stdout || '') + (r.stderr || ''));
if (r.status !== 0) process.exit(1);

// 2. Pack and install globally into a temp prefix.
const TMP = mkdtempSync(join(tmpdir(), 'rpforge-release-'));
const PACKS = join(TMP, 'pack');
const PREFIX = join(TMP, 'prefix');
const PROJECT = join(TMP, 'project');
mkdirSync(PACKS, { recursive: true });
mkdirSync(join(PROJECT, '.git'), { recursive: true });
r = run('npm', ['pack', '--json', '--pack-destination', PACKS]);
let packed: any = null;
try {
    packed = JSON.parse(r.stdout)[0];
} catch {
    // reported below
}
const tgz = packed ? join(PACKS, packed.filename) : '';
ok(`npm pack → ${packed ? packed.filename : '?'}`, r.status === 0 && tgz && existsSync(tgz), r.stderr);
if (!tgz || !existsSync(tgz)) process.exit(1);
const files: string[] = packed.files.map((f: any) => f.path).sort();
// The dev host's build (rpf dev), as check-pack.ts allows it: JS chunks, their license notes, the kit's CSS deps and
// two JSON manifests.
const DEV_HOST_FILE =
    /^assets\/dev-host\/((boot|stage)\.js|chunks\/[A-Za-z0-9_.-]+\.js|[A-Za-z0-9_./-]+\.LEGAL\.txt|css\/(tw-animate|shadcn-tailwind)\.css|kit-(candidates|manifest)\.json|THIRD_PARTY_NOTICES\.txt)$/;
// Forge's build (rpf forge), as check-pack.ts allows it: the server bundle, the client and its notices.
const FORGE_FILE =
    /^assets\/forge-app\/(server\.mjs|THIRD_PARTY_NOTICES\.txt|app\/(index\.html|favicon\.svg|assets\/[A-Za-z0-9_.-]+\.(js|css|woff2)))$/;
// The examples library, as check-pack.ts allows it: index.json and one folder per example, text files only.
const EXAMPLE_FILE = /^examples\/(index\.json|[a-z0-9-]+\/[A-Za-z0-9@_./-]+\.(md|tsx|ts|js|mjs|json|css))$/;
const allowed = (f: string) =>
    ['dist/cli.mjs', 'dist/update-helper.mjs', 'LICENSE', 'README.md', 'CHANGELOG.md', 'package.json'].includes(f) ||
    /^skills\/[a-z0-9-]+\/(SKILL\.md|references\/[a-z0-9-]+\.md)$/.test(f) ||
    /^assets\/react-portal-lockup(-on-dark)?\.svg$/.test(f) ||
    DEV_HOST_FILE.test(f) ||
    FORGE_FILE.test(f) ||
    EXAMPLE_FILE.test(f);
ok(
    `tarball: ${files.length} files, ${(packed.size / 1024).toFixed(0)} KB (only the bundle, the dev host, Forge, examples, skills, README art, LICENSE, README, CHANGELOG, package.json)`,
    files.every(allowed) && !files.some((f) => /^(src|scripts|test|node_modules)\//.test(f)),
    files.filter((f) => !allowed(f)).join('\n')
);
r = run('npm', ['i', '-g', '--prefix', PREFIX, tgz, '--no-audit', '--no-fund', '--loglevel', 'error']);
ok('npm i -g --prefix <tmp> <tarball>', r.status === 0, (r.stdout || '') + (r.stderr || ''));
if (r.status !== 0) process.exit(1);

// 3. Node only on PATH: the folder of this Node, the prefix's bin, and (Windows) System32 for the .cmd shims.
const nodeDir = dirname(
    run(WIN ? 'where' : 'which', ['node'])
        .stdout.split(/\r?\n/)[0]
        .trim() || process.execPath
);
const bin = WIN ? PREFIX : join(PREFIX, 'bin');
const sys = WIN ? [join(process.env.SystemRoot || 'C:\\Windows', 'System32')] : ['/usr/bin', '/bin'];
const PATH = [bin, nodeDir, ...sys].join(delimiter);
const env: NodeJS.ProcessEnv = { ...process.env, PATH, Path: PATH, NO_COLOR: '1' };
delete env.BUN_INSTALL;
const bunVisible = spawnSync(WIN ? 'where' : 'which', ['bun'], { env, encoding: 'utf8', shell: WIN });
ok(`Bun is not on the test PATH (${nodeDir})`, bunVisible.status !== 0, bunVisible.stdout);
const nodeV = spawnSync('node', ['--version'], { env, encoding: 'utf8', shell: WIN }).stdout.trim();
const rpf = (args: string[], cwd = PROJECT) =>
    spawnSync('rpforge', args, { env, cwd, encoding: 'utf8', shell: WIN, timeout: 120000 });

r = rpf(['--version']);
ok(
    `rpforge --version on Node ${nodeV} → ${r.stdout.trim()}`,
    r.status === 0 && r.stdout.trim() === pkg.version,
    r.stderr
);

r = rpf(['doctor', '--json'].concat(profile ? ['--profile', profile] : []));
let doc: any = null;
try {
    doc = JSON.parse(r.stdout);
} catch {
    // reported below
}
const checks: any[] = (doc && doc.checks) || [];
ok(
    `rpforge doctor --json${profile ? ' --profile ' + profile : ''} (read-only): exit ${r.status}, ${checks.length} checks, ${checks.filter((c) => c.level === 'fail').length} failed`,
    doc && typeof doc.ok === 'boolean' && checks.length > 0,
    r.stdout.slice(0, 1500) + r.stderr.slice(0, 800)
);
for (const c of checks)
    if (c.level !== 'ok') console.log(`      ${c.level}: ${c.id || ''} ${c.message || ''}`.trimEnd());

r = rpf(['skills', 'list']);
ok('rpforge skills list', r.status === 0 && /react-portal-theme/.test(r.stdout), r.stdout + r.stderr);

r = rpf(['skills', 'install', '--dir', PROJECT, '--json']);
const installed = existsSync(join(PROJECT, '.claude', 'skills', 'react-portal', 'SKILL.md'))
    ? readdirSync(join(PROJECT, '.claude', 'skills'))
    : [];
ok(
    `rpforge skills install --dir <tmp project> → ${installed.join(', ')}`,
    r.status === 0 && installed.includes('react-portal') && installed.includes('.rpforge-skills.json'),
    r.stdout + r.stderr
);

// 3b. `rpforge forge` really starts from the installed package (its server bundle, the native PTY, the Agent SDK
// import), in a temporary home so nothing touches the real one: `/` without the run key answers 401.
{
    const { spawn } = await import('node:child_process');
    const { createServer } = await import('node:net');
    const port: number = await new Promise((resolve) => {
        const s = createServer().listen(0, '127.0.0.1', () => {
            const p = (s.address() as any).port;
            s.close(() => resolve(p));
        });
    });
    const forgeHome = join(TMP, 'forge-home');
    const child = spawn('rpforge', ['forge', PROJECT, '--no-open', '--port', String(port)], {
        env: {
            ...env,
            RPFORGE_HOME: forgeHome,
            RPFORGE_KEY_SOURCE: 'env',
            RPFORGE_ENCRYPTION_KEY: 'release-check-key-0123456789abcdef',
        },
        cwd: PROJECT,
        shell: WIN,
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let log = '';
    child.stdout?.on('data', (d) => (log += d));
    child.stderr?.on('data', (d) => (log += d));
    let status = 0;
    for (let i = 0; i < 60 && !status && child.exitCode === null; i++) {
        await new Promise((res) => setTimeout(res, 500));
        status = await fetch(`http://127.0.0.1:${port}/`)
            .then((x) => x.status)
            .catch(() => 0);
    }
    // The shell wrapper on Windows: stop the whole tree.
    if (WIN && child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F']);
    else child.kill();
    ok(
        `rpforge forge --no-open --port ${port} starts and answers / with 401 (no run key)`,
        status === 401,
        log.slice(-1500)
    );
}

// 4. Is the name still free on npm? (read-only)
r = run('npm', ['view', pkg.name, 'version', 'dist-tags', '--json']);
const free = r.status !== 0 && /E404|404/.test((r.stderr || '') + (r.stdout || ''));
// npm refuses to publish a version twice: catch it here, before anyone types a one-time code.
r = run('npm', ['view', `${pkg.name}@${pkg.version}`, 'version']);
ok(
    `${pkg.version} is not published yet`,
    free || (r.status === 0 && !r.stdout.trim()) || r.status !== 0,
    `npm already has ${pkg.name}@${pkg.version}: bump the version (package.json) and add a CHANGELOG.md entry`
);
r = run('npm', ['view', pkg.name, 'version', 'dist-tags', '--json']);
console.log(
    free
        ? `\nnpm: "${pkg.name}" is not published yet (the name is free).`
        : r.status === 0
          ? `\nnpm: "${pkg.name}" is published: ${r.stdout.trim().replace(/\s+/g, ' ')}`
          : `\nnpm: could not tell (${(r.stderr || '').trim().split('\n')[0]})`
);

if (!keep) rmSync(TMP, { recursive: true, force: true });
else console.log(`kept: ${TMP}`);

console.log(failures ? `\n${failures} problem(s): don't publish.` : '\nPackaging proof passed. Nothing was published.');
if (!failures)
    console.log(
        [
            '',
            'To publish (a person with npm rights, their one-time code):',
            '  cd packages/rpforge',
            '  bun run build',
            '  npm whoami',
            `  npm publish --access public --otp <code>`,
            `Then: npm view ${pkg.name} version   (should print ${pkg.version})`,
        ].join('\n')
    );
process.exit(failures ? 1 : 0);
