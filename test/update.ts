/**
 * The update check without the network: semver comparison, the "newer" rule, the cache (fresh, stale, corrupt,
 * future-dated, failed fetch), the silence rules, installer detection, and that `rpf mcp` / --json never get the
 * notice. Runs on Bun (`bun run test/update.ts`).
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
    cacheFile,
    compareVersions,
    detectInstaller,
    installCommand,
    isNewer,
    isStale,
    readCache,
    refreshCache,
    silenceReason,
    writeCache,
    CHECK_INTERVAL_MS,
    installRoot,
    listRunning,
    runningWarning,
    sweepLeftovers,
} from '@quixomatic/rpf-core/update/update-check.ts';
import { forgeInstallSpec, makeUpdate, notesLines, offeredNotes, updateInstallCommand } from '#src/commands/update.ts';
import { relaunchedAfterUpdate } from '#src/commands/forge-addon.ts';
import { relaunchCommand } from '#src/commands/forge.ts';

let failures = 0;
/** One assertion line. */
function ok(label: string, cond: unknown, detail?: unknown): void {
    if (!cond) failures++;
    console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${cond ? '' : '  ' + JSON.stringify(detail)}`);
}

/* ---------------- compareVersions ---------------- */
const cmp: [string, string, number][] = [
    ['0.1.0', '0.1.0', 0],
    ['0.1.0', '0.2.0', -1],
    ['1.10.0', '1.9.9', 1],
    ['1', '1.0.0', 0],
    ['1.2', '1.2.1', -1],
    ['v1.2.3', '1.2.3', 0],
    ['1.0.0-beta.1', '1.0.0', -1],
    ['1.0.0', '1.0.0-rc.1', 1],
    ['1.0.0-alpha', '1.0.0-alpha.1', -1],
    ['1.0.0-alpha.2', '1.0.0-alpha.10', -1],
    ['1.0.0-1', '1.0.0-alpha', -1],
    ['1.0.0-beta', '1.0.0-alpha', 1],
    ['1.0.0+build.5', '1.0.0', 0],
    ['garbage', '1.0.0', 0],
];
for (const [a, b, want] of cmp)
    ok(`compare ${a} vs ${b} = ${want}`, compareVersions(a, b) === want, compareVersions(a, b));

ok('isNewer: 0.1.0 → 0.2.0', isNewer('0.1.0', '0.2.0'));
ok('isNewer: same version is not newer', !isNewer('0.2.0', '0.2.0'));
ok('isNewer: older registry answer', !isNewer('0.3.0', '0.2.0'));
ok('isNewer: prerelease latest never nags', !isNewer('0.1.0', '0.2.0-beta.1'));
ok('isNewer: null latest', !isNewer('0.1.0', null));
ok('isNewer: prerelease user sees the release', isNewer('0.2.0-beta.1', '0.2.0'));

/* ---------------- cache ---------------- */
const home = mkdtempSync(join(tmpdir(), 'rpf-update-'));
const now = 1_800_000_000_000;
ok('no cache → null', readCache(home) === null);
ok('no cache → stale', isStale(null, now));
writeCache(home, { checkedAt: now, latest: '0.2.0' });
const c = readCache(home);
ok('write/read round trip', c && c.checkedAt === now && c.latest === '0.2.0', c);
ok('fresh within a day', !isStale(c, now + CHECK_INTERVAL_MS - 1));
ok('stale after a day', isStale(c, now + CHECK_INTERVAL_MS));
ok('future-dated cache is stale', isStale({ checkedAt: now + 1000, latest: '1.0.0' }, now));
writeFileSync(cacheFile(home), '{ not json');
ok('corrupt cache → null', readCache(home) === null);
writeFileSync(cacheFile(home), JSON.stringify({ checkedAt: 'x', latest: 3 }));
ok('wrong types → null', readCache(home) === null);

let calls = 0;
const fakeFetch =
    (version: string | null, fail = false) =>
    async () => {
        calls++;
        if (fail) throw new Error('offline');
        return { ok: version !== null, json: async () => ({ version }) };
    };
const r1 = await refreshCache(home, fakeFetch('0.3.0'), now);
ok('refresh fetches when stale', calls === 1 && r1.latest === '0.3.0', r1);
const r2 = await refreshCache(home, fakeFetch('9.9.9'), now + 1000);
ok('fresh cache: no fetch', calls === 1 && r2.latest === '0.3.0', r2);
const r3 = await refreshCache(home, fakeFetch(null, true), now + CHECK_INTERVAL_MS + 1);
ok('failed fetch keeps the last known latest and records the attempt', calls === 2 && r3.latest === '0.3.0', r3);
const r4 = await refreshCache(home, fakeFetch('9.9.9'), now + CHECK_INTERVAL_MS + 2);
ok('failed attempt is cached for a full interval', calls === 2 && r4.latest === '0.3.0', r4);
const r5 = await refreshCache(home, fakeFetch('not-a-version'), now + 3 * CHECK_INTERVAL_MS);
ok('unparseable registry answer is ignored', r5.latest === '0.3.0', r5);
rmSync(home, { recursive: true, force: true });

/* ---------------- silence ---------------- */
const base = { env: {}, tty: true };
ok('TTY, no flags → shows', silenceReason(base) === '');
ok('CI → silent', silenceReason({ ...base, env: { CI: 'true' } }) === 'ci');
ok('CI=false → shows', silenceReason({ ...base, env: { CI: 'false' } }) === '');
ok('non-TTY → silent', silenceReason({ ...base, tty: false }) === 'not-tty');
ok('--json → silent', silenceReason({ ...base, json: true }) === 'json');
ok('--quiet → silent', silenceReason({ ...base, quiet: true }) === 'quiet');
ok('mcp protocol → silent', silenceReason({ ...base, protocol: true }) === 'protocol');
ok('RPF_NO_UPDATE_CHECK=1 → off', silenceReason({ ...base, env: { RPF_NO_UPDATE_CHECK: '1' } }) === 'env');
ok('NO_UPDATE_NOTIFIER → off', silenceReason({ ...base, env: { NO_UPDATE_NOTIFIER: '1' } }) === 'env');
ok('config updateCheck:false → off', silenceReason({ ...base, configEnabled: false }) === 'config');
ok('RPFORGE_IDENTITY=dev → off', silenceReason({ ...base, env: { RPFORGE_IDENTITY: 'dev' } }) === 'dev');

/* ---------------- installer ---------------- */
const inst: [string, string | undefined, string][] = [
    ['C:\\Users\\a\\.bun\\install\\global\\node_modules\\@quixomatic\\rpf\\dist\\cli.mjs', undefined, 'bun'],
    ['/home/a/.local/share/pnpm/global/5/node_modules/@quixomatic/rpf/dist/cli.mjs', undefined, 'pnpm'],
    ['/home/a/.config/yarn/global/node_modules/@quixomatic/rpf/dist/cli.mjs', undefined, 'yarn'],
    ['C:\\Users\\a\\AppData\\Roaming\\npm\\node_modules\\@quixomatic\\rpf\\dist\\cli.mjs', undefined, 'npm'],
    ['/usr/local/lib/node_modules/@quixomatic/rpf/dist/cli.mjs', undefined, 'npm'],
    ['/repo/packages/rpforge/src/cli.ts', undefined, 'unknown'],
    ['/repo/packages/rpforge/src/cli.ts', 'pnpm/9.1.0 npm/? node/v24.0.0', 'pnpm'],
];
for (const [p, ua, want] of inst) ok(`installer ${want} from ${p.slice(-50)}`, detectInstaller(p, ua) === want);
ok('npm command', installCommand('npm').text === 'npm install -g @quixomatic/rpf@latest');
ok('yarn command', installCommand('yarn').text === 'yarn global add @quixomatic/rpf@latest');
ok('unknown prints npm', installCommand('unknown').text === 'npm install -g @quixomatic/rpf@latest');

/* ---------------- end to end: the notice and its silence ---------------- */
const home2 = mkdtempSync(join(tmpdir(), 'rpf-update-e2e-'));
writeCache(home2, { checkedAt: Date.now(), latest: '99.0.0' });
const cli = join(import.meta.dir, '..', 'src', 'cli.ts');
/** Runs the CLI from source with a throwaway home; stderr is a pipe, so it's "not a TTY" unless forced. */
function runCli(args: string[], env: Record<string, string> = {}) {
    const p = Bun.spawnSync(['bun', 'run', cli, ...args], {
        env: { ...process.env, RPFORGE_HOME: home2, CI: '', RPF_NO_UPDATE_CHECK: '', ...env },
    });
    return { out: p.stdout.toString(), err: p.stderr.toString() };
}
const piped = runCli(['auth', 'list']);
ok('piped stderr: no notice', !/is available/.test(piped.err), piped.err);
const json = runCli(['auth', 'list', '--json']);
ok(
    '--json: stdout is pure JSON',
    (() => {
        try {
            JSON.parse(json.out);
            return !/is available/.test(json.out + json.err);
        } catch {
            return false;
        }
    })(),
    json.out.slice(0, 200)
);
rmSync(home2, { recursive: true, force: true });

/* ---------------- What changed: the notes from a local stand-in for GitHub ---------------- */
{
    const home4 = mkdtempSync(join(tmpdir(), 'rpf-update-notes-'));
    let asked = 0;
    let up = true;
    const server = createServer((req, res) => {
        asked++;
        const repo = (req.url ?? '').split('/')[2];
        if (!up) return void res.writeHead(503).end();
        const own = repo === 'rpf-cli' ? '**Faster `rpf dev`.** It starts in half the time on a big workspace.' : '';
        res.end(
            `# Changelog\n\n## 9.1.0 (2026-02-01)\n\n- ${own || 'Lockstep release.'}\n\n## 9.0.0\n\n- ${repo} nine.\n`
        );
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    // Bun sometimes freezes for about 10 s on a process's first local connections (Windows): spend that here, not in
    // a case with a deadline.
    await fetch(base).then((r) => r.text());
    const viaServer = ((url: string, init: RequestInit) =>
        fetch(url.replace('https://raw.githubusercontent.com', base), init)) as unknown as typeof fetch;

    up = false;
    ok('notes: none while GitHub fails', (await offeredNotes(home4, '9.1.0', viaServer)).length === 0);
    up = true;
    const notes = await offeredNotes(home4, '9.1.0', viaServer);
    ok('notes: the failure was not kept; both versions', notes.map((n) => n.version).join() === '9.1.0,9.0.0', notes);
    const before = asked;
    ok(
        'notes: read once, then from the rpf home',
        (await offeredNotes(home4, '9.1.0', viaServer)).length === 2 && asked === before
    );
    await offeredNotes(home4, '9.0.0', viaServer);
    ok('notes: another version is read again', asked > before);

    const lines = notesLines(notes.slice(0, 1), 40);
    ok(
        'notes in the terminal: plain text, wrapped under their bullet',
        lines.join('\n') ===
            '\n9.1.0 (2026-02-01)\n  CLI and MCP\n  - Faster rpf dev. It starts in half\n    the time on a big workspace.',
        lines
    );
    server.close();
    rmSync(home4, { recursive: true, force: true });
}

/* ---------------- Forge's updater API (makeUpdate): the shared cache, failures ---------------- */
{
    const home3 = mkdtempSync(join(tmpdir(), 'rpf-update-forge-'));
    const before = process.env.RPFORGE_HOME;
    process.env.RPFORGE_HOME = home3;
    let asked = 0;
    let answer: string | null = '99.1.0';
    const fakeFetch = (async () => {
        asked++;
        if (!answer) throw new Error('offline');
        return { ok: true, json: async () => ({ version: answer }) };
    }) as unknown as typeof fetch;
    const api = makeUpdate(fakeFetch);
    writeCache(home3, { checkedAt: Date.now() - 60_000, latest: '99.0.0' });
    const s1 = await api.check({ maxAgeMs: 4 * 3600_000 });
    ok('forge scheduled check: a fresh cache answers, no registry call', asked === 0 && s1.latest === '99.0.0');
    writeCache(home3, { checkedAt: Date.now() - 5 * 3600_000, latest: '99.0.0' });
    const s2 = await api.check({ maxAgeMs: 4 * 3600_000 });
    ok('forge scheduled check: an older cache asks the registry once', asked === 1 && s2.latest === '99.1.0');
    ok('forge check: the answer is cached for the CLI notice', readCache(home3)?.latest === '99.1.0');
    await api.check();
    ok('forge manual check: always asks', asked === 2);
    answer = null;
    let threw = '';
    try {
        await api.check();
    } catch (e) {
        threw = (e as Error).message;
    }
    ok('forge check failure: throws why', /npm registry/.test(threw), threw);
    const c = readCache(home3);
    ok(
        'forge check failure: cached (no retry storm), keeping the last known version',
        !!c && c.latest === '99.1.0' && Date.now() - c.checkedAt < 5000,
        c
    );
    ok('forge api: no quitAndInstall until rpf forge sets one', api.quitAndInstall === undefined);
    process.env.RPFORGE_IDENTITY = 'dev';
    ok('forge api: a dev build never updates from npm', /dev build/.test(api.state().disabled), api.state().disabled);
    delete process.env.RPFORGE_IDENTITY;
    ok('forge api: the official identity is not held back as dev', !/dev build/.test(api.state().disabled));
    if (before === undefined) delete process.env.RPFORGE_HOME;
    else process.env.RPFORGE_HOME = before;
    rmSync(home3, { recursive: true, force: true });
}

/* ---------------- rpf forge's restart command ---------------- */
{
    const r = relaunchCommand(
        '/node',
        ['--enable-source-maps'],
        ['/node', '/g/rpf/dist/cli.mjs', 'forge', '--port', '5', '--new-key']
    );
    ok(
        'relaunch: same runtime and args, --no-open added, --new-key dropped',
        r.cmd === '/node' && r.args.join(' ') === '--enable-source-maps /g/rpf/dist/cli.mjs forge --port 5 --no-open',
        r
    );
    const r2 = relaunchCommand('/node', [], ['/node', 'cli.mjs', 'forge', '--no-open']);
    ok('relaunch: --no-open not doubled', r2.args.filter((a) => a === '--no-open').length === 1, r2);
    const r3 = relaunchCommand('/node', [], ['/node', 'cli.mjs', 'forge', 'proj', '--port', '5', '--new-key'], 54321);
    ok(
        'relaunch after an update: pinned to the port Forge runs on, the folder kept',
        r3.args.join(' ') === 'cli.mjs forge proj --no-open --port 54321',
        r3
    );
    const r4 = relaunchCommand('/node', [], ['/node', 'cli.mjs', 'forge', '--port=7'], 8);
    ok('relaunch: --port=<n> replaced too', r4.args.join(' ') === 'cli.mjs forge --no-open --port 8', r4);
}

/* ---------------- Updating while rpf runs: leftovers and running processes ---------------- */
{
    const base = mkdtempSync(join(tmpdir(), 'rpf-update-install-'));
    const scope = join(base, 'node_modules', '@quixomatic');
    const root = join(scope, 'rpf');
    mkdirSync(join(root, 'dist'), { recursive: true });
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: '@quixomatic/rpf' }));
    writeFileSync(join(root, 'dist', 'cli.mjs'), '');
    ok('installRoot: found from the entry script', installRoot(join(root, 'dist', 'cli.mjs')) === root);
    const src = mkdtempSync(join(tmpdir(), 'rpf-update-src-'));
    mkdirSync(join(src, 'src'), { recursive: true });
    writeFileSync(join(src, 'package.json'), JSON.stringify({ name: '@quixomatic/rpf' }));
    ok('installRoot: a source checkout is not an install', installRoot(join(src, 'src', 'cli.ts')) === '');
    mkdirSync(join(scope, '.rpf-Ab12Cd34', 'node_modules'), { recursive: true });
    writeFileSync(join(scope, '.rpf-Ab12Cd34', 'node_modules', 'x.exe'), 'x');
    mkdirSync(join(scope, 'other-pkg'), { recursive: true });
    const swept = sweepLeftovers(root);
    ok(
        'sweep: npm leftover removed, the package and neighbors kept',
        swept.removed.length === 1 &&
            !existsSync(join(scope, '.rpf-Ab12Cd34')) &&
            existsSync(join(root, 'package.json')) &&
            existsSync(join(scope, 'other-pkg')),
        swept
    );
    ok('sweep: nothing for a source checkout', sweepLeftovers('').removed.length === 0);

    const home4 = mkdtempSync(join(tmpdir(), 'rpf-update-running-'));
    mkdirSync(join(home4, 'running'), { recursive: true });
    /** Writes a running-process record. */
    const rec = (pid: number, command: string, r: string) =>
        writeFileSync(join(home4, 'running', `${pid}.json`), JSON.stringify({ pid, command, root: r, startedAt: '' }));
    rec(111, 'dev', root);
    rec(222, 'forge', root);
    rec(333, 'mcp', '/elsewhere');
    rec(444, 'dev', root);
    const live = new Set([111, 222, 333]);
    const running = listRunning(home4, root, (pid) => live.has(pid));
    ok(
        'running: live processes from this install only',
        running
            .map((r) => r.pid)
            .sort()
            .join() === '111,222',
        running
    );
    ok('running: a dead record is deleted', !existsSync(join(home4, 'running', '444.json')));
    const w = runningWarning(running, 'win32');
    ok('warning (Windows): names them and the leftover risk', /rpf dev \(pid 111\)/.test(w) && /\.rpf-\*/.test(w), w);
    ok('warning (POSIX): restart note', /restart/.test(runningWarning(running, 'linux')));
    ok('warning: none when nothing runs', runningWarning([], 'win32') === '');
    rmSync(base, { recursive: true, force: true });
    rmSync(src, { recursive: true, force: true });
    rmSync(home4, { recursive: true, force: true });
}

/* ---------------- 1.0: the Forge add-on comes along ---------------- */

{
    const saved = { spec: process.env.RPF_UPDATE_SPEC, forge: process.env.RPF_UPDATE_FORGE_SPEC };
    delete process.env.RPF_UPDATE_SPEC;
    delete process.env.RPF_UPDATE_FORGE_SPEC;
    const npm = updateInstallCommand('npm');
    ok(
        'update: one npm command installs rpf and the Forge add-on',
        npm.cmd === 'npm' &&
            npm.args.join(' ') === 'install -g @quixomatic/rpf@latest @quixomatic/rpf-forge@latest' &&
            npm.text === 'npm install -g @quixomatic/rpf@latest @quixomatic/rpf-forge@latest',
        npm
    );
    ok(
        'update: pnpm adds both',
        updateInstallCommand('pnpm').args.join(' ') === 'add -g @quixomatic/rpf@latest @quixomatic/rpf-forge@latest'
    );
    process.env.RPF_UPDATE_SPEC = '/tmp/rpf.tgz';
    ok(
        'update: a local rpf tarball alone leaves the add-on out',
        forgeInstallSpec() === '' && updateInstallCommand('npm').args.length === 3
    );
    process.env.RPF_UPDATE_FORGE_SPEC = '/tmp/forge.tgz';
    ok(
        'update: RPF_UPDATE_FORGE_SPEC names the add-on target',
        updateInstallCommand('npm').args.slice(-1)[0] === '/tmp/forge.tgz'
    );
    if (saved.spec === undefined) delete process.env.RPF_UPDATE_SPEC;
    else process.env.RPF_UPDATE_SPEC = saved.spec;
    if (saved.forge === undefined) delete process.env.RPF_UPDATE_FORGE_SPEC;
    else process.env.RPF_UPDATE_FORGE_SPEC = saved.forge;

    // The helper (0.3.x or 1.x) writes phase "relaunching" right before it starts `rpf forge` again.
    const home5 = mkdtempSync(join(tmpdir(), 'rpf-relaunch-'));
    ok('relaunch: no result, not a relaunch', !relaunchedAfterUpdate(home5));
    mkdirSync(join(home5, 'update'), { recursive: true });
    const result = (phase: string, installed: boolean) =>
        writeFileSync(
            join(home5, 'update', 'result.json'),
            JSON.stringify({
                id: 'j1',
                phase,
                ok: installed,
                helperPid: 1,
                from: '0.3.8',
                target: '1.0.0',
                finishedAt: '',
            })
        );
    result('relaunching', true);
    ok('relaunch: the helper is starting Forge after a good install', relaunchedAfterUpdate(home5));
    result('relaunching', false);
    ok('relaunch: after a failed install (the old version) it is not an add-on case', !relaunchedAfterUpdate(home5));
    result('done', true);
    ok('relaunch: a finished job is not a relaunch', !relaunchedAfterUpdate(home5));
    rmSync(home5, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
