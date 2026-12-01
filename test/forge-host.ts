/**
 * `rpf forge`'s one-Forge lock and hand-off with real processes (source mode, a temp RPFORGE_HOME, no browser, no
 * network beyond 127.0.0.1): the first `rpf forge` takes the lock; a second one hands off (opens its folder in the
 * first, prints JSON, exits 0, starts no server); a stale lock from a dead pid is taken over; the desktop's
 * "move it into the app" (a quit hand-off) stops a browser-mode Forge and releases the lock; the desktop server's
 * launcher watch; plus the client helpers' error paths.
 *
 *   bun run test/forge-host.ts
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { forgeDir } from '#src/commands/forge-addon.ts';
import { watchLauncher } from '#src/commands/forge.ts';
import { askHandoff, describeHolder, enterLink, readForgeKeys, takeForgeLock } from '#src/commands/forge-host.ts';
import { forgeLockFile, readForgeLock } from '@quixomatic/rpf-core/forge-lock.ts';

let failures = 0;
/** One assertion line. */
function ok(label: string, cond: unknown, detail?: unknown): void {
    if (!cond) failures++;
    console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${cond ? '' : '  ' + JSON.stringify(detail)}`);
}

const TMP = mkdtempSync(join(tmpdir(), 'rpf-forge-host-'));
const HOME = join(TMP, 'home');
const PROJ = join(TMP, 'proj');
mkdirSync(PROJ, { recursive: true });
const CLI = join(import.meta.dir, '..', 'src', 'cli.ts');
const ENV = { ...process.env, RPFORGE_HOME: HOME, RPF_NO_UPDATE_CHECK: '1', RPFORGE_KEY_SOURCE: 'env' };
const started: ChildProcess[] = [];

/** Waits for a condition (polling), or gives up. */
async function until(fn: () => boolean, ms = 20_000): Promise<boolean> {
    const end = Date.now() + ms;
    while (Date.now() < end) {
        if (fn()) return true;
        await new Promise((r) => setTimeout(r, 100));
    }
    return fn();
}

if (!forgeDir() || !existsSync(join(forgeDir(), 'dist', 'app', 'index.html'))) {
    console.log('SKIP  @quixomatic/rpf-forge is not installed or not built (pnpm run build in rpf-forge)');
    process.exit(0);
}

// The first `rpf forge` (browser mode, no tab).
const first = spawn(process.execPath, ['run', CLI, 'forge', '--no-open'], { env: ENV, stdio: 'pipe' });
started.push(first);
const exited = new Promise<number | null>((r) => first.once('exit', (c) => r(c)));
ok('first: takes the lock and records its port', await until(() => !!readForgeLock(HOME)?.port));
const holder = readForgeLock(HOME)!;
ok('first: the lock names a browser Forge with this pid', holder?.kind === 'browser' && holder.pid === first.pid);

// A second `rpf forge <dir>`: hands off and exits without a server.
const second = spawnSync(process.execPath, ['run', CLI, '--json', 'forge', PROJ, '--no-open'], {
    env: ENV,
    encoding: 'utf8',
    timeout: 30_000,
});
let out: any = null;
try {
    out = JSON.parse(second.stdout.trim().split('\n').pop() || '');
} catch {
    out = null;
}
ok('second: exits 0', second.status === 0, second.stderr);
ok('second: hands off to the first', out?.handedOff === true && out.pid === first.pid && out.host === 'browser', out);
ok('second: its folder is open in the first', !!out?.projectId && out.focused === false);
ok('second: the lock still belongs to the first', readForgeLock(HOME)?.pid === first.pid);

// Client helpers against the live Forge.
const keys = readForgeKeys(HOME, holder.port!);
ok('keys: run key and CSRF token from forge-server.json', /^[0-9a-f]{64}$/.test(keys.run) && !!keys.csrf);
ok('enterLink: carries the key and the path', enterLink(keys, '/p/x').endsWith(`k=${keys.run}&to=%2Fp%2Fx`));
let err: any = null;
try {
    readForgeKeys(HOME, holder.port! + 1);
} catch (e) {
    err = e;
}
ok('keys: another port is refused', /isn't the one recorded/.test(err?.message || ''));
ok('describeHolder: names kind, pid and port', /rpf forge.*pid \d+, port \d+/.test(describeHolder(holder)));
const t = await takeForgeLock(HOME, 'desktop', 'test');
ok('takeForgeLock: a live holder is reported, not replaced', !t.acquired && t.holder.pid === first.pid);

// The desktop's "move it into the app": a quit hand-off stops the browser Forge and frees the lock.
const q = await askHandoff(HOME, holder.port!, { quit: true });
ok('quit: accepted', q.quitting === true);
ok(
    'quit: the browser Forge exits 0',
    (await Promise.race([exited, new Promise((r) => setTimeout(() => r('timeout'), 20_000))])) === 0
);
ok('quit: the lock is released', !existsSync(forgeLockFile(HOME)));

// A stale lock (a pid that doesn't exist) is taken over by the next Forge.
writeFileSync(
    forgeLockFile(HOME),
    JSON.stringify({ format: 1, pid: 2 ** 22 + 12345, kind: 'desktop', version: 'old', startedAt: 'x', port: 1 })
);
const third = spawn(process.execPath, ['run', CLI, 'forge', '--no-open'], { env: ENV, stdio: 'pipe' });
started.push(third);
ok('stale: the next Forge takes over a dead holder', await until(() => readForgeLock(HOME)?.pid === third.pid));
third.kill();
await new Promise((r) => third.once('exit', r));

// A lock whose pid lives but doesn't answer as a Forge (a reused pid): cleared after the probe.
writeFileSync(
    forgeLockFile(HOME),
    JSON.stringify({ format: 1, pid: process.pid, kind: 'browser', version: 'old', startedAt: 'y', port: 1 })
);
const reused = await takeForgeLock(HOME, 'browser', 'test');
ok('reused pid: a holder that does not answer is cleared', reused.acquired);
if (reused.acquired) reused.release();

// The desktop server's launcher watch: stops once the app's pid is gone, never while it runs, never for no launcher.
{
    let appAlive = true;
    let gone = 0;
    watchLauncher(
        4242,
        () => gone++,
        () => appAlive
    );
    await new Promise((r) => setTimeout(r, 2300));
    ok('launcher watch: quiet while the app runs', gone === 0);
    appAlive = false;
    ok('launcher watch: stops once the app is gone', await until(() => gone === 1, 5000));
    await new Promise((r) => setTimeout(r, 2300));
    ok('launcher watch: only once', gone === 1);
    let none = 0;
    watchLauncher(
        0,
        () => none++,
        () => false
    );
    ok('launcher watch: no launcher, no watch', none === 0);
}

for (const c of started) if (c.exitCode === null) c.kill();
rmSync(TMP, { recursive: true, force: true, maxRetries: 5 });
console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
