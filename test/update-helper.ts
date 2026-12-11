/**
 * The out-of-process update (Forge's quit and install) without a real install: the job files (forge-core's
 * update-job.ts), startUpdate's job and staged helper, the helper's decisions on fakes (wait for Forge, name the other
 * rpf processes, install, sweep, relaunch the new or the old version, record the outcome), its failure reasons, the
 * terminal side (asking a running Forge, following the result), and one real run of the helper script as a detached
 * Node process (a stand-in "Forge" to wait for, `node --version` as the installer, a tiny server as the relaunch).
 * Runs on Bun (`bun run test/update-helper.ts`).
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    activeUpdate,
    clearResult,
    createJob,
    readResult,
    RESULT_MAX_AGE_MS,
    stageHelper,
    updateFiles,
    writeJob,
    type UpdateJob,
    type UpdateResult,
} from '@quixomatic/rpf-core/update/update-job.ts';
import { writeCache } from '@quixomatic/rpf-core/update/update-check.ts';
import { askForgeToUpdate, followUpdate, forgeToHandOff, helperScript, startUpdate } from '#src/commands/update.ts';
import { VERSION } from '#src/version.ts';
// @ts-expect-error a plain .mjs script without type declarations (it ships as dist/update-helper.mjs)
import * as helper from '#src/update-helper.mjs';

let failures = 0;
/** One assertion line. */
function ok(label: string, cond: unknown, detail?: unknown): void {
    if (!cond) failures++;
    console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${cond ? '' : '  ' + JSON.stringify(detail)}`);
}

const TMP = mkdtempSync(join(tmpdir(), 'rpf-update-helper-'));

/** A job in a fresh home, as Forge would write it. */
function sampleJob(home: string, patch: Partial<UpdateJob> = {}): UpdateJob {
    return {
        ...createJob({
            home,
            from: '0.3.4',
            target: '0.3.5',
            installer: 'npm',
            install: { cmd: 'npm', args: ['install', '-g', 'x'], text: 'npm install -g x' },
            root: join(home, 'g', 'node_modules', '@quixomatic', 'rpf'),
            waitPid: 1000,
            relaunch: {
                cmd: '/node',
                args: ['cli.mjs', 'forge', '--no-open', '--port', '5555'],
                cwd: home,
                port: 5555,
            },
            others: [],
            id: 'job1',
        }),
        waitMs: 30_000,
        ...patch,
    };
}

/** Fakes for runJob: a clock that moves on every sleep, and a record of every call. */
function fakes(o: {
    aliveFor?: number;
    running?: { pid: number; command: string }[];
    install?: { code: number; output: string };
    relaunchThrows?: string;
    portUp?: boolean;
}) {
    let now = 0;
    let aliveChecks = 0;
    const calls = { install: 0, sweep: 0, relaunch: 0, results: [] as any[], log: [] as string[] };
    const deps = {
        alive: () => aliveChecks++ < (o.aliveFor ?? 3),
        sleep: async (ms: number) => void (now += ms),
        now: () => now,
        running: () => o.running ?? [],
        install: async (_job: any, onLine: (l: string) => void) => {
            calls.install++;
            onLine('installing');
            return o.install ?? { code: 0, output: 'changed 3 packages in 9s' };
        },
        sweep: () => {
            calls.sweep++;
            return { removed: ['/g/node_modules/@quixomatic/.rpf-AbCd1234'], kept: [] };
        },
        relaunch: () => {
            calls.relaunch++;
            if (o.relaunchThrows) throw new Error(o.relaunchThrows);
            return 4242;
        },
        waitForPort: async () => o.portUp ?? true,
        writeResult: (r: any) => calls.results.push(JSON.parse(JSON.stringify(r))),
        log: (l: string) => calls.log.push(l),
        platform: 'win32',
        pid: 777,
    };
    return { deps, calls, now: () => now };
}

/* ---------------- The job files (forge-core update-job.ts) ---------------- */
{
    const home = join(TMP, 'home-job');
    const job = sampleJob(home);
    ok(
        'createJob: format, ids, files in <home>/update',
        job.format === 1 &&
            job.id === 'job1' &&
            job.files.result === join(home, 'update', 'result.json') &&
            job.files.forgeLog === join(home, 'update', 'forge.log')
    );
    mkdirSync(join(home, 'update'), { recursive: true });
    writeFileSync(job.files.result, JSON.stringify({ id: 'old', phase: 'done', finishedAt: new Date().toISOString() }));
    const file = writeJob(job);
    ok('writeJob: written, the previous result cleared', existsSync(file) && !existsSync(job.files.result));
    ok('writeJob: the job round-trips', JSON.parse(readFileSync(file, 'utf8')).relaunch.port === 5555);
    ok('readResult: none yet', readResult(home) === null);
    const done = { id: 'job1', phase: 'done', finishedAt: new Date(1_000_000).toISOString() };
    writeFileSync(job.files.result, JSON.stringify(done));
    ok('readResult: a fresh result', readResult(home, 1_000_000 + 1000)?.id === 'job1');
    ok('readResult: an old result is not shown', readResult(home, 1_000_000 + RESULT_MAX_AGE_MS + 1) === null);
    writeFileSync(job.files.result, '{ broken');
    ok('readResult: an unreadable file is none', readResult(home) === null);
    writeFileSync(job.files.result, JSON.stringify({ ...done, finishedAt: new Date().toISOString() }));
    clearResult(home, 'other');
    ok('clearResult: another job id keeps it', existsSync(job.files.result));
    clearResult(home, 'job1');
    ok('clearResult: removed', !existsSync(job.files.result));
    writeFileSync(job.files.result, JSON.stringify({ id: 'j', phase: 'installing', helperPid: 55 }));
    ok('activeUpdate: a running helper', activeUpdate(home, (pid) => pid === 55)?.id === 'j');
    ok('activeUpdate: a dead helper is not running', activeUpdate(home, () => false) === null);
    writeFileSync(job.files.result, JSON.stringify({ id: 'j', phase: 'done', helperPid: 55 }));
    ok('activeUpdate: a done job is not running', activeUpdate(home, () => true) === null);
    // What a killed helper left behind goes; other files in <home>/update stay.
    mkdirSync(join(TMP, 'stage', 'rpf-update-old'), { recursive: true });
    writeFileSync(join(TMP, 'stage', 'rpf-update-old', 'update-helper.mjs'), '');
    writeFileSync(join(TMP, 'stage', 'update.log'), 'kept');
    const staged = stageHelper(helperScript(), 'abc', join(TMP, 'stage'));
    ok(
        'stageHelper: earlier copies removed, other files kept',
        !existsSync(join(TMP, 'stage', 'rpf-update-old')) && existsSync(join(TMP, 'stage', 'update.log'))
    );
    ok(
        'stageHelper: copied into its own folder as .mjs',
        staged === join(TMP, 'stage', 'rpf-update-abc', 'update-helper.mjs') &&
            readFileSync(staged, 'utf8') === readFileSync(helperScript(), 'utf8')
    );
    let missing = '';
    try {
        stageHelper(join(TMP, 'nope.mjs'), 'x', join(TMP, 'stage'));
    } catch (e) {
        missing = (e as Error).message;
    }
    ok('stageHelper: a missing helper says so', /helper is missing/.test(missing), missing);
}

/* ---------------- startUpdate: the job Forge writes, the helper it starts ---------------- */
{
    const home = join(TMP, 'home-start');
    const root = join(TMP, 'g', 'node_modules', '@quixomatic', 'rpf');
    mkdirSync(join(home, 'running'), { recursive: true });
    const rec = (pid: number, command: string) =>
        writeFileSync(join(home, 'running', `${pid}.json`), JSON.stringify({ pid, command, root, startedAt: '' }));
    rec(1000, 'forge');
    rec(2000, 'mcp');
    const started: string[][] = [];
    const deps = {
        home,
        root,
        installer: 'npm' as const,
        isAlive: (pid: number) => pid === 1000 || pid === 2000,
        start: (script: string, jobFile: string) => {
            started.push([script, jobFile]);
            return 31337;
        },
    };
    const relaunch = { cmd: '/node', args: ['cli.mjs', 'forge', '--no-open', '--port', '5555'], cwd: TMP, port: 5555 };
    let threw = '';
    try {
        startUpdate({ waitPid: 1000, relaunch }, deps);
    } catch (e) {
        threw = (e as Error).message;
    }
    ok('startUpdate: refused when nothing newer is known', /No newer rpf/.test(threw) && !started.length, threw);
    writeCache(home, { checkedAt: Date.now(), latest: '999.0.0' });
    const prevSpec = process.env.RPF_UPDATE_SPEC;
    process.env.RPF_UPDATE_SPEC = 'C:\\packs\\quixomatic-rpf-999.0.0.tgz';
    const { job, helperPid } = startUpdate({ waitPid: 1000, relaunch }, deps);
    if (prevSpec === undefined) delete process.env.RPF_UPDATE_SPEC;
    else process.env.RPF_UPDATE_SPEC = prevSpec;
    ok('startUpdate: the helper started', helperPid === 31337 && started.length === 1);
    ok(
        'startUpdate: from this version to the cached latest',
        job.from === VERSION && job.target === '999.0.0' && job.waitPid === 1000
    );
    ok(
        'startUpdate: RPF_UPDATE_SPEC replaces @latest (a local tarball test)',
        job.install.text === 'npm install -g C:\\packs\\quixomatic-rpf-999.0.0.tgz',
        job.install
    );
    ok(
        'startUpdate: the other running processes, without Forge itself',
        job.others.length === 1 && job.others[0]!.command === 'mcp',
        job.others
    );
    ok('startUpdate: the relaunch kept', job.relaunch?.port === 5555 && job.relaunch.cwd === TMP);
    ok(
        'startUpdate: the helper runs from a staged copy in <home>/update, outside the install, with the job file',
        started[0]![0] === join(home, 'update', `rpf-update-${job.id}`, 'update-helper.mjs') &&
            !started[0]![0]!.startsWith(root) &&
            started[0]![1] === job.files.job &&
            existsSync(job.files.job)
    );
    // The helper records its pid as soon as it starts; a second update must wait for it.
    writeFileSync(job.files.result, JSON.stringify({ id: job.id, phase: 'installing', helperPid: 2000 }));
    threw = '';
    try {
        startUpdate({ waitPid: 1000, relaunch }, deps);
    } catch (e) {
        threw = (e as Error).message;
    }
    ok('startUpdate: refused while an update runs', /already running/.test(threw), threw);
    threw = '';
    try {
        startUpdate({ waitPid: 1000, relaunch }, { ...deps, installer: 'unknown' as const, isAlive: () => false });
    } catch (e) {
        threw = (e as Error).message;
    }
    ok('startUpdate: refused for an unknown installer', /Couldn't tell how rpf was installed/.test(threw), threw);
}

/* ---------------- The helper's decisions (runJob on fakes) ---------------- */
{
    const home = join(TMP, 'home-run');
    const f = fakes({});
    const r = await helper.runJob(sampleJob(home), f.deps);
    ok(
        'success: waited, installed, swept, relaunched, done',
        r.ok && r.phase === 'done' && f.calls.install === 1 && f.calls.sweep === 1 && f.calls.relaunch === 1,
        r
    );
    ok('success: the relaunch answered on its port', r.relaunched && r.relaunchPid === 4242 && r.error === '');
    ok(
        'success: phases recorded in order (the page and rpf update follow them)',
        f.calls.results.map((x) => x.phase).join() === 'waiting,installing,relaunching,done',
        f.calls.results.map((x) => x.phase)
    );
    ok('success: the helper pid is in the result from the start', f.calls.results[0].helperPid === 777);
    ok('success: waited while Forge was alive', f.now() >= 600 && f.calls.log.some((l) => /waiting for Forge/.test(l)));
}
{
    const home = join(TMP, 'home-run2');
    const output = [
        'npm error code EBUSY',
        'npm error syscall rename',
        "npm error EBUSY: resource busy or locked, rename 'C:\\g\\node_modules\\@quixomatic\\rpf\\node_modules\\@napi-rs\\keyring-win32-x64-msvc\\keyring.win32-x64-msvc.node'",
        'npm error A complete log of this run can be found in: C:\\Users\\x\\AppData\\Local\\npm-cache\\_logs\\2026-11-29T10_00_00_000Z-debug-0.log',
    ].join('\n');
    const f = fakes({ install: { code: 4294963214, output }, running: [{ pid: 9, command: 'mcp' }] });
    const r = await helper.runJob(sampleJob(home), f.deps);
    ok('failure: not ok, done', !r.ok && r.phase === 'done');
    ok(
        'failure: the processes holding files are the reason',
        /rpf mcp \(pid 9\)/.test(r.error) && /still have open/.test(r.error) && /EBUSY/.test(r.error),
        r.error
    );
    ok('failure: npm log path recorded', r.npmLog.endsWith('-debug-0.log') && r.npmLog.startsWith('C:\\Users'));
    ok('failure: the old version is relaunched anyway', f.calls.relaunch === 1 && r.relaunched);
    ok('failure: nothing swept', f.calls.sweep === 0);
    ok('failure: the output tail kept', r.tail.length === 4 && r.tail[0] === 'npm error code EBUSY');
    ok('failure: others named in the result', r.others.join() === 'rpf mcp (pid 9)');
}
{
    const f = fakes({ running: [{ pid: 9, command: 'dev' }] });
    const r = await helper.runJob(sampleJob(join(TMP, 'home-run3')), f.deps);
    ok('success with others running: ok, but the sweep waits for them', r.ok && f.calls.sweep === 0);
}
{
    const f = fakes({ aliveFor: Infinity });
    const job = sampleJob(join(TMP, 'home-run4'), { waitMs: 2000 });
    const r = await helper.runJob(job, f.deps);
    ok(
        'Forge never exits: nothing installed, nothing relaunched (it would fight for the port)',
        !r.ok && f.calls.install === 0 && f.calls.relaunch === 0 && /didn't exit within 2 s/.test(r.error),
        r
    );
}
{
    const f = fakes({ relaunchThrows: 'spawn ENOENT' });
    const r = await helper.runJob(sampleJob(join(TMP, 'home-run5')), f.deps);
    ok(
        'installed but the relaunch failed: says to run rpf forge',
        r.ok && !r.relaunched && /couldn't start again \(spawn ENOENT\)/.test(r.error)
    );
}
{
    const f = fakes({ portUp: false });
    const r = await helper.runJob(sampleJob(join(TMP, 'home-run6')), f.deps);
    ok('relaunched but the port never answered: recorded', r.ok && !r.relaunched && r.relaunchPid === 4242);
}
{
    const f = fakes({});
    const r = await helper.runJob(sampleJob(join(TMP, 'home-run7'), { relaunch: null, waitPid: 0 }), f.deps);
    ok('no Forge (terminal job): installs, no wait, no relaunch', r.ok && f.calls.relaunch === 0 && f.now() === 0);
}
{
    const f = fakes({});
    const r = await helper.runJob({ ...sampleJob(join(TMP, 'home-run8')), format: 99 }, f.deps);
    ok('unknown job format: refused, nothing done', !r.ok && f.calls.install === 0 && /format 99/.test(r.error));
}
{
    const f = fakes({ install: { code: 1, output: 'npm error code E404\nnpm error 404 Not Found - GET x' } });
    const r = await helper.runJob(sampleJob(join(TMP, 'home-run9')), f.deps);
    ok(
        "failure without others: npm's own error lines",
        r.error === 'The installer failed (exit 1): code E404 404 Not Found - GET x',
        r.error
    );
}

/* ---------------- Helper pieces ---------------- */
{
    /** Runs the helper's renameRetry against a rename that fails `times` times. */
    const tries = (times: number, code: string, platform: string) => {
        let calls = 0;
        let threw = '';
        const rename = () => {
            if (calls++ < times) throw Object.assign(new Error(code), { code });
        };
        try {
            helper.renameRetry('a', 'b', { rename, sleep: () => {}, platform });
        } catch (e) {
            threw = (e as Error).message;
        }
        return `${calls} ${threw}`.trim();
    };
    ok('renameRetry: waits out a short lock', tries(3, 'EBUSY', 'win32') === '4', tries(3, 'EBUSY', 'win32'));
    ok('renameRetry: gives up after 10 tries', tries(99, 'EPERM', 'win32') === '10 EPERM');
    ok('renameRetry: other errors and platforms fail at once', tries(9, 'ENOENT', 'win32') === '1 ENOENT');
    ok('renameRetry: no retry off Windows', tries(9, 'EPERM', 'linux') === '1 EPERM');
}
ok(
    'npmLogPath: found',
    helper.npmLogPath('x\nnpm error A complete log of this run can be found in: /tmp/a b.log\n') === '/tmp/a b.log'
);
ok('npmLogPath: none', helper.npmLogPath('ok') === '');
ok('signedCode: Windows unsigned exit codes', helper.signedCode(4294963214) === -4082 && helper.signedCode(1) === 1);
{
    const why = helper.failureReason({
        code: -4082,
        output: [
            'npm error code EBUSY',
            'npm error syscall rename',
            "npm error EBUSY: resource busy or locked, rename 'C:/g/rpf/package.json'",
        ].join('\n'),
        others: [],
        platform: 'win32',
    });
    ok(
        "failureReason: busy with no rpf process to blame: another program, npm's message line",
        why ===
            "The installer couldn't replace a file in the install that another program has open. Close it, then update again. (EBUSY: resource busy or locked, rename 'C:/g/rpf/package.json')",
        why
    );
}
ok(
    'failureReason: no output at all',
    helper.failureReason({ code: 3, output: '', others: [], platform: 'linux' }) === 'The installer failed (exit 3).'
);
{
    const home = join(TMP, 'home-running');
    const root = '/g/node_modules/@quixomatic/rpf';
    mkdirSync(join(home, 'running'), { recursive: true });
    const rec = (pid: number, command: string, r: string) =>
        writeFileSync(join(home, 'running', `${pid}.json`), JSON.stringify({ pid, command, root: r }));
    rec(1, 'forge', root);
    rec(2, 'mcp', root);
    rec(3, 'dev', '/elsewhere');
    rec(4, 'dev', root);
    writeFileSync(join(home, 'running', 'junk.json'), 'nope');
    const list = helper.runningFrom(home, root, [1], (pid: number) => pid !== 4);
    ok(
        'runningFrom: alive, same install, minus excluded (Forge, the helper)',
        list.map((x: any) => x.pid).join() === '2',
        list
    );
    const scope = join(TMP, 'sweep', 'node_modules', '@quixomatic');
    mkdirSync(join(scope, 'rpf'), { recursive: true });
    mkdirSync(join(scope, '.rpf-Zx9Yw8Vv'), { recursive: true });
    mkdirSync(join(scope, '.rpf-x'), { recursive: true });
    const sw = helper.sweepLeftovers(join(scope, 'rpf'));
    ok(
        'sweepLeftovers: npm leftovers only',
        sw.removed.length === 1 && existsSync(join(scope, 'rpf')) && existsSync(join(scope, '.rpf-x'))
    );
}

/* ---------------- The terminal side: which Forge, asking it, following the helper ---------------- */
{
    const base = { root: '/r', startedAt: '' };
    ok(
        'forgeToHandOff: only a Forge that records its port and the hand-off',
        forgeToHandOff([
            { pid: 1, command: 'forge', ...base },
            { pid: 2, command: 'mcp', ...base, port: 3, handoff: true },
            { pid: 3, command: 'forge', ...base, port: 4000, handoff: true },
        ])?.pid === 3
    );
    ok(
        'forgeToHandOff: an older Forge (no record of it) is not asked',
        forgeToHandOff([{ pid: 1, command: 'forge', ...base, port: 1 }]) === null
    );

    const home = join(TMP, 'home-ask');
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'forge-server.json'), JSON.stringify({ run: 'r'.repeat(64), csrf: 'c1', port: 4000 }));
    let seen: { url: string; init: any } | null = null;
    const answer = (data: unknown, status = 200) =>
        (async (url: string, init: any) => {
            seen = { url, init };
            return new Response(JSON.stringify(data), { status });
        }) as unknown as typeof fetch;
    const job = await askForgeToUpdate(
        home,
        4000,
        answer({ result: { data: { accepted: true, job: { id: 'j9', target: '0.3.5', log: '/l' } } } })
    );
    ok('askForgeToUpdate: the job back', job.id === 'j9');
    ok(
        "askForgeToUpdate: Forge's own tRPC call with the run cookie and CSRF header",
        seen!.url === 'http://127.0.0.1:4000/api/trpc/about.runUpdate' &&
            seen!.init.method === 'POST' &&
            seen!.init.headers.cookie === `forge_run=${'r'.repeat(64)}; forge_csrf=c1` &&
            seen!.init.headers['x-forge-token'] === 'c1'
    );
    /** The error askForgeToUpdate throws for a fetch answer. */
    const err = async (f: typeof fetch, port = 4000) => {
        try {
            await askForgeToUpdate(home, port, f);
            return '';
        } catch (e) {
            return (e as Error).message;
        }
    };
    ok(
        'askForgeToUpdate: a refusal says why',
        /terminal/.test(
            await err(answer({ result: { data: { accepted: false, job: null, message: 'Update in a terminal' } } }))
        )
    );
    ok(
        "askForgeToUpdate: a hand-off that didn't start says why",
        /already running/.test(
            await err(answer({ result: { data: { accepted: true, job: null, message: 'already running' } } }))
        )
    );
    ok('askForgeToUpdate: HTTP errors', /missing token|HTTP 403/.test(await err(answer({}, 403))));
    ok(
        'askForgeToUpdate: another port than the keys file is refused',
        /isn't the one recorded/.test(await err(answer({}), 4001))
    );

    const files = updateFiles(home);
    mkdirSync(join(home, 'update'), { recursive: true });
    const phases: string[] = [];
    let t = 0;
    let step = 0;
    const script = ['waiting', 'installing', 'installing', 'relaunching', 'done'];
    const r = await followUpdate(home, 'j9', (p) => phases.push(p), {
        now: () => t,
        sleep: async (ms) => {
            t += ms;
            const phase = script[Math.min(step++, script.length - 1)]!;
            const res: Partial<UpdateResult> = { id: 'j9', phase: phase as any, ok: true, finishedAt: '' };
            writeFileSync(files.result, JSON.stringify(res));
        },
    });
    ok(
        'followUpdate: each phase once, ends at done',
        r?.phase === 'done' && phases.join() === 'waiting,installing,relaunching,done',
        phases
    );
    writeFileSync(files.result, JSON.stringify({ id: 'other', phase: 'done' }));
    t = 0;
    const timedOut = await followUpdate(home, 'j9', () => {}, {
        timeoutMs: 2000,
        now: () => t,
        sleep: async (ms) => void (t += ms),
    });
    ok("followUpdate: another job's result is ignored; gives up after the wait", timedOut === null);
}

/* ---------------- A real run: the helper script as a detached Node process ---------------- */
{
    const node = spawnSync('node', ['--version'], { encoding: 'utf8' });
    if (node.status !== 0) {
        ok('real run: node is on PATH (skipped otherwise)', false, node.error?.message);
    } else {
        const home = join(TMP, 'home-real');
        mkdirSync(home, { recursive: true });
        // A free port for the stand-in Forge.
        const port = await new Promise<number>((done) => {
            const s = createServer();
            s.listen(0, '127.0.0.1', () => {
                const p = (s.address() as { port: number }).port;
                s.close(() => done(p));
            });
        });
        const fakeForge = join(TMP, 'fake-forge.mjs');
        writeFileSync(
            fakeForge,
            "import { createServer } from 'node:net';\n" +
                'const s = createServer((c) => c.end()).listen(Number(process.argv[2]), "127.0.0.1", () => console.log("fake forge up on " + process.argv[2]));\n' +
                'setTimeout(() => s.close(), 4000);\n'
        );
        // The "old Forge": alive for a moment, so the helper has to wait for it.
        const old = spawn('node', ['-e', 'setTimeout(() => {}, 1500)'], { stdio: 'ignore' });
        const job = createJob({
            home,
            from: '0.3.4',
            target: '0.3.5',
            installer: 'npm',
            // Under a shell like npm itself; prints the Node version and exits 0.
            install: { cmd: 'node', args: ['--version'], text: 'node --version' },
            root: join(TMP, 'real-root', 'node_modules', '@quixomatic', 'rpf'),
            waitPid: old.pid!,
            relaunch: { cmd: 'node', args: [fakeForge, String(port)], cwd: TMP, port },
            others: [],
        });
        writeJob(job);
        const script = stageHelper(helperScript(), job.id, join(home, 'update'));
        const h = spawn('node', [script, job.files.job], {
            cwd: join(home, 'update'),
            detached: true,
            stdio: 'ignore',
            windowsHide: true,
        });
        h.unref();
        const until = Date.now() + 30_000;
        let res: UpdateResult | null = null;
        while (Date.now() < until) {
            res = readResult(home, 0);
            if (res?.phase === 'done') break;
            await new Promise((r) => setTimeout(r, 200));
        }
        ok('real run: the helper finished', res?.phase === 'done', res);
        ok(
            'real run: installed (exit 0) and relaunched on the port',
            !!res?.ok && res.code === 0 && res.relaunched,
            res
        );
        const log = existsSync(job.files.log) ? readFileSync(job.files.log, 'utf8') : '';
        ok(
            'real run: the log shows the wait, the installer output and the relaunch',
            /waiting for Forge/.test(log) && log.includes(node.stdout.trim()) && /started rpf forge/.test(log),
            log
        );
        // The relaunched process writes its line when it is up: read the log until it is there (10 s).
        const readForgeLog = () => (existsSync(job.files.forgeLog) ? readFileSync(job.files.forgeLog, 'utf8') : '');
        let forgeLog = readForgeLog();
        for (const end = Date.now() + 10_000; !forgeLog.includes(`fake forge up on ${port}`) && Date.now() < end; ) {
            await new Promise((r) => setTimeout(r, 50));
            forgeLog = readForgeLog();
        }
        ok(
            "real run: the relaunched process's output goes to forge.log",
            forgeLog.includes(`fake forge up on ${port}`),
            forgeLog
        );
        // It removes its copy right after writing the result.
        const copy = join(home, 'update', `rpf-update-${job.id}`);
        for (const end = Date.now() + 5000; existsSync(copy) && Date.now() < end; )
            await new Promise((r) => setTimeout(r, 50));
        ok('real run: the staged helper removed its own folder', !existsSync(copy));
        // The stand-in Forge exits by itself after 4 s; wait so the temp folder can go.
        if (res?.relaunchPid) {
            const end = Date.now() + 8000;
            while (Date.now() < end && helper.alive(res.relaunchPid)) await new Promise((r) => setTimeout(r, 200));
        }
    }
}

rmSync(TMP, { recursive: true, force: true, maxRetries: 3 });
console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
