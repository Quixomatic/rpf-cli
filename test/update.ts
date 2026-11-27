/**
 * The update check without the network: semver comparison, the "newer" rule, the cache (fresh, stale, corrupt,
 * future-dated, failed fetch), the silence rules, installer detection, and that `rpf mcp` / --json never get the
 * notice. Runs on Bun (`bun run test/update.ts`).
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
} from '../../forge-core/src/update/update-check.ts';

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

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
