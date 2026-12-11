#!/usr/bin/env node
/**
 * rpf's update helper: the out-of-process half of Forge's in-app update (forge-core/src/update/update-job.ts), after
 * the reference app's `quitAndInstall({ isSilent: true, isForceRunAfter: true })`.
 *
 *   node update-helper.mjs <job.json>
 *
 * Forge copies this file to its own folder in <home>/update, starts it detached and exits. The helper then waits for Forge's pid to be
 * gone, names the other rpf processes still running from the same install (it never stops a process it didn't
 * start), runs the installer, sweeps npm's leftover `.rpf-*` folders, and starts `rpf forge` again on the same port,
 * detached, with its output in <home>/update/forge.log. When the install fails it still starts Forge (the old
 * version) and records why in result.json, which the relaunched Forge shows to the page.
 *
 * Plain Node with only built-in modules, and nothing loaded from the install folder: a process holding rpf's native
 * modules (the keyring addon) is exactly what makes npm fail with EBUSY on Windows.
 */
import { spawn } from 'node:child_process';
import {
    appendFileSync,
    closeSync,
    mkdirSync,
    openSync,
    readdirSync,
    readFileSync,
    realpathSync,
    renameSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { connect } from 'node:net';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** The job format this helper reads (forge-core's JOB_FORMAT). */
export const JOB_FORMAT = 1;
/** How long the relaunched Forge gets to answer on its port before the result says it didn't. */
export const RELAUNCH_WAIT_MS = 60_000;
/** How many installer output lines the result keeps. */
const TAIL_LINES = 40;
/** npm's move-aside folder for an old copy (`.rpf-<random>` next to the package). */
const LEFTOVER = /^\.rpf-[A-Za-z0-9]{4,}$/;

/**
 * True when a process with this pid exists (signal 0 only checks; EPERM means it exists but isn't ours).
 * @param {number} pid
 * @returns {boolean}
 */
export function alive(pid) {
    if (!pid) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch (e) {
        return /** @type {NodeJS.ErrnoException} */ (e).code === 'EPERM';
    }
}

/**
 * The rpf processes recorded as running from an install (<home>/running/<pid>.json), alive now, minus some pids.
 * @param {string} home the rpf home
 * @param {string} root the install folder
 * @param {number[]} exclude pids to leave out (Forge, which is exiting, and this helper)
 * @param {(pid: number) => boolean} isAlive pid check
 * @returns {{ pid: number; command: string }[]}
 */
export function runningFrom(home, root, exclude, isAlive = alive) {
    const out = [];
    const dir = join(home, 'running');
    let names = [];
    try {
        names = readdirSync(dir);
    } catch {
        return out;
    }
    for (const name of names) {
        let rec;
        try {
            rec = JSON.parse(readFileSync(join(dir, name), 'utf8'));
        } catch {
            continue;
        }
        if (!rec || typeof rec.pid !== 'number' || exclude.includes(rec.pid)) continue;
        if (root && rec.root === root && isAlive(rec.pid)) out.push({ pid: rec.pid, command: String(rec.command) });
    }
    return out;
}

/**
 * How a running rpf is named in messages.
 * @param {{ pid: number; command: string }} r
 * @returns {string}
 */
export function describeProcess(r) {
    return `rpf ${r.command} (pid ${r.pid})`;
}

/**
 * npm's log of the run, from its output ("A complete log of this run can be found in: <path>").
 * @param {string} text the installer's output
 * @returns {string} the path, '' when none was named
 */
export function npmLogPath(text) {
    const m = /complete log of this run can be found in:\s*(.+?)\s*$/im.exec(text || '');
    return m ? m[1].trim() : '';
}

/**
 * An exit code as a signed number: Windows reports npm's negative codes as large unsigned ones (4294963214 = -4082).
 * @param {number} code
 * @returns {number}
 */
export function signedCode(code) {
    return code > 0x7fffffff ? code - 0x100000000 : code;
}

/**
 * Why an install failed, as one sentence: the processes that held files when npm says a file was busy (or that some
 * other program has one open), otherwise npm's own error lines, otherwise the exit code.
 * @param {{ code: number; output: string; others: string[]; platform: string }} f
 * @returns {string}
 */
export function failureReason(f) {
    const lines = String(f.output || '')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
    const busy = lines.some((l) => /\b(EBUSY|EPERM|ENOTEMPTY|EACCES)\b/.test(l));
    const errs = lines
        .filter((l) => /^npm (error|ERR!)/.test(l) && !/complete log of this run/i.test(l))
        .map((l) => l.replace(/^npm (error|ERR!)\s*/, ''))
        .filter((l) => l && !/^A complete log/i.test(l));
    // npm's message line ("EBUSY: resource busy or locked, rename '…'") says it best; else its first lines.
    const npmSays = errs.find((l) => /^E[A-Z]+: /.test(l)) || errs.slice(0, 3).join(' ');
    if (busy && f.others.length)
        return `The installer couldn't replace files that other rpf processes still have open: ${f.others.join(', ')}. Stop them, then update again.${npmSays ? ` (${npmSays})` : ''}`;
    if (busy)
        return `The installer couldn't replace a file in the install that another program has open. Close it, then update again. (${npmSays || `exit ${f.code}`})`;
    if (npmSays) return `The installer failed (exit ${f.code}): ${npmSays}`;
    const last = lines.filter((l) => !/complete log of this run/i.test(l)).pop();
    return `The installer failed (exit ${f.code})${last ? `: ${last}` : '.'}`;
}

/**
 * Removes npm's leftover old copies next to the install. Best effort: whatever is still in use stays.
 * @param {string} root the install folder
 * @returns {{ removed: string[]; kept: string[] }}
 */
export function sweepLeftovers(root) {
    const out = { removed: /** @type {string[]} */ ([]), kept: /** @type {string[]} */ ([]) };
    if (!root) return out;
    const scope = dirname(root);
    let names = [];
    try {
        names = readdirSync(scope);
    } catch {
        return out;
    }
    for (const name of names) {
        if (!LEFTOVER.test(name)) continue;
        const dir = join(scope, name);
        try {
            rmSync(dir, { recursive: true, force: true, maxRetries: 2 });
            out.removed.push(dir);
        } catch {
            out.kept.push(dir);
        }
    }
    return out;
}

/**
 * Renames a file, trying again for up to 0.7 s while Windows reports it as locked. rpf-core's renameRetry
 * (fs-replace.ts) written out here, since this script can't import anything from rpf.
 * @param {string} from
 * @param {string} to
 * @param {{ rename?: (from: string, to: string) => void; sleep?: (ms: number) => void; platform?: string }} [o] overrides for tests
 */
export function renameRetry(from, to, o = {}) {
    const rename = o.rename ?? renameSync;
    const sleep = o.sleep ?? ((ms) => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms));
    for (let attempt = 1; ; attempt++) {
        try {
            return rename(from, to);
        } catch (e) {
            const code = /** @type {NodeJS.ErrnoException} */ (e)?.code || '';
            const locked = (o.platform ?? process.platform) === 'win32' && /^(EPERM|EBUSY|EACCES)$/.test(code);
            if (!locked || attempt >= 10) throw e;
            sleep(Math.min(attempt * 20, 100));
        }
    }
}

/**
 * Writes a JSON file atomically, so the relaunched Forge never reads half a result.
 * @param {string} file
 * @param {unknown} value
 */
function writeJsonAtomic(file, value) {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
    renameRetry(tmp, file);
}

/**
 * @typedef {object} HelperDeps
 * @property {(pid: number) => boolean} alive
 * @property {(ms: number) => Promise<void>} sleep
 * @property {() => number} now
 * @property {() => { pid: number; command: string }[]} running the other rpf processes from the install, now
 * @property {(job: any, onLine: (line: string) => void) => Promise<{ code: number; output: string }>} install
 * @property {(root: string) => { removed: string[]; kept: string[] }} sweep
 * @property {(job: any) => number} relaunch starts Forge again, returning its pid (throws when it can't start)
 * @property {(port: number, ms: number) => Promise<boolean>} waitForPort
 * @property {(result: any) => void} writeResult
 * @property {(line: string) => void} log
 * @property {string} platform
 * @property {number} pid this helper's pid
 */

/**
 * Runs an update job: wait for Forge to exit, install, sweep, relaunch, record. Never throws; every outcome ends in
 * a `done` result.
 * @param {any} job the job (forge-core UpdateJob)
 * @param {HelperDeps} d what it touches (injected in tests)
 * @returns {Promise<any>} the final result
 */
export async function runJob(job, d) {
    const result = {
        id: job.id,
        phase: 'waiting',
        helperPid: d.pid,
        from: job.from,
        target: job.target,
        ok: false,
        code: /** @type {number | null} */ (null),
        error: '',
        npmLog: '',
        others: /** @type {string[]} */ ([]),
        relaunchPid: 0,
        relaunched: false,
        tail: /** @type {string[]} */ ([]),
        files: job.files,
        finishedAt: '',
    };
    /** Records the result as it stands (best effort: a failed write must not stop the update). */
    const save = () => {
        try {
            d.writeResult(result);
        } catch (e) {
            d.log(`couldn't write the result: ${/** @type {Error} */ (e).message}`);
        }
    };
    /** Ends the job. */
    const finish = () => {
        result.phase = 'done';
        result.finishedAt = new Date(d.now()).toISOString();
        save();
        d.log(result.ok ? `done: rpf ${job.target} installed` : `done: ${result.error}`);
        return result;
    };
    if (!job || job.format !== JOB_FORMAT) {
        result.error = `This update helper can't read the job (format ${job && job.format}).`;
        return finish();
    }
    save();
    d.log(`update ${job.id}: rpf ${job.from} -> ${job.target} (${job.install.text})`);

    // 1. Forge must be gone: until it exits it holds the install's native modules open.
    if (job.waitPid) {
        d.log(`waiting for Forge (pid ${job.waitPid}) to exit`);
        const until = d.now() + job.waitMs;
        while (d.alive(job.waitPid) && d.now() < until) await d.sleep(200);
        if (d.alive(job.waitPid)) {
            // Starting another Forge would fight the old one for the port, so nothing is relaunched either.
            result.error = `Forge (pid ${job.waitPid}) didn't exit within ${Math.round(job.waitMs / 1000)} s, so nothing was installed. Stop it and run rpf update in a terminal.`;
            return finish();
        }
    }

    // 2. Name what else runs from this install; those processes are the user's, so they are reported, never stopped.
    const others = d.running().map(describeProcess);
    result.others = others;
    if (others.length) d.log(`still running from this install: ${others.join(', ')}`);

    // 3. Install.
    result.phase = 'installing';
    save();
    d.log(`$ ${job.install.text}`);
    let r;
    try {
        r = await d.install(job, (line) => d.log(line));
    } catch (e) {
        r = { code: 1, output: String(/** @type {Error} */ (e)?.message || e) };
    }
    result.code = signedCode(r.code);
    result.npmLog = npmLogPath(r.output);
    result.tail = String(r.output || '')
        .split(/\r?\n/)
        .filter((l) => l.trim())
        .slice(-TAIL_LINES);
    if (r.code === 0) {
        result.ok = true;
        // A leftover is only removable once nothing runs from it; with others running, a later start sweeps it.
        if (!d.running().length) {
            const swept = d.sweep(job.root);
            if (swept.removed.length) d.log(`removed ${swept.removed.length} leftover folder(s)`);
            if (swept.kept.length) d.log(`kept ${swept.kept.length} leftover folder(s) still in use`);
        }
    } else {
        result.error = failureReason({ code: result.code, output: r.output, others, platform: d.platform });
        if (result.npmLog) d.log(`npm log: ${result.npmLog}`);
    }

    // 4. Start Forge again: the new version, or the old one when the install failed (it is still on disk).
    if (job.relaunch) {
        result.phase = 'relaunching';
        save();
        try {
            result.relaunchPid = d.relaunch(job);
            d.log(`started rpf forge (pid ${result.relaunchPid}) on port ${job.relaunch.port}`);
            result.relaunched = await d.waitForPort(job.relaunch.port, RELAUNCH_WAIT_MS);
            if (!result.relaunched)
                d.log(`Forge didn't answer on port ${job.relaunch.port}; see ${job.files.forgeLog}`);
        } catch (e) {
            const why = String(/** @type {Error} */ (e)?.message || e);
            d.log(`couldn't start rpf forge: ${why}`);
            if (!result.error)
                result.error = `rpf ${job.target} is installed, but Forge couldn't start again (${why}). Run rpf forge.`;
        }
    }
    return finish();
}

/**
 * Runs the installer (shell: true so Windows finds npm.cmd), echoing its output and collecting it.
 * @param {any} job
 * @param {(line: string) => void} onLine
 * @returns {Promise<{ code: number; output: string }>}
 */
function realInstall(job, onLine) {
    return new Promise((done) => {
        let output = '';
        // The home folder, never the install folder: a working folder inside it counts as in use on Windows.
        const child = spawn(job.install.cmd, job.install.args, {
            cwd: job.home,
            shell: true,
            windowsHide: true,
            env: process.env,
        });
        /** @param {Buffer} b */
        const pipe = (b) => {
            const text = String(b);
            output += text;
            for (const l of text.split(/\r?\n/)) if (l.trim()) onLine(l);
        };
        child.stdout.on('data', pipe);
        child.stderr.on('data', pipe);
        child.on('error', (e) => {
            output += `\n${e.message}`;
            done({ code: 1, output });
        });
        child.on('close', (code) => done({ code: code ?? 1, output }));
    });
}

/**
 * Starts Forge detached, its output appended to the job's forge log.
 * @param {any} job
 * @returns {number} the pid
 */
function realRelaunch(job) {
    const spec = job.relaunch;
    mkdirSync(dirname(job.files.forgeLog), { recursive: true });
    appendFileSync(job.files.forgeLog, `\n--- ${new Date().toISOString()} rpf forge after update ${job.id}\n`);
    const fd = openSync(job.files.forgeLog, 'a');
    try {
        const child = spawn(spec.cmd, spec.args, {
            cwd: spec.cwd,
            detached: true,
            stdio: ['ignore', fd, fd],
            windowsHide: true,
            env: process.env,
        });
        if (!child.pid) throw new Error(`couldn't start ${spec.cmd}`);
        child.unref();
        return child.pid;
    } finally {
        closeSync(fd);
    }
}

/**
 * Waits until something accepts connections on 127.0.0.1:port.
 * @param {number} port
 * @param {number} ms
 * @returns {Promise<boolean>}
 */
async function realWaitForPort(port, ms) {
    const until = Date.now() + ms;
    while (Date.now() < until) {
        const up = await new Promise((done) => {
            const s = connect({ host: '127.0.0.1', port });
            s.once('connect', () => {
                s.destroy();
                done(true);
            });
            s.once('error', () => done(false));
        });
        if (up) return true;
        await new Promise((r) => setTimeout(r, 500));
    }
    return false;
}

/**
 * The helper run from the command line: reads the job, runs it with the real process, file and network functions,
 * then removes its own copy.
 * @param {string} jobFile
 */
export async function main(jobFile) {
    const job = JSON.parse(readFileSync(jobFile, 'utf8'));
    const logFile = job.files.log;
    mkdirSync(dirname(logFile), { recursive: true });
    /** @param {string} line */
    const log = (line) => {
        try {
            appendFileSync(logFile, `${new Date().toISOString()} ${line}\n`);
        } catch {
            // The log is for people; the result file is what matters.
        }
    };
    await runJob(job, {
        alive,
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        now: () => Date.now(),
        running: () => runningFrom(job.home, job.root, [job.waitPid, process.pid]),
        install: realInstall,
        sweep: sweepLeftovers,
        relaunch: realRelaunch,
        waitForPort: realWaitForPort,
        writeResult: (r) => writeJsonAtomic(job.files.result, r),
        log,
        platform: process.platform,
        pid: process.pid,
    });
    // The staged copy's folder (rpf-update-<id> in <home>/update); a script file isn't locked while it runs.
    const here = dirname(fileURLToPath(import.meta.url));
    if (!basename(here).startsWith('rpf-update-')) return;
    try {
        rmSync(here, { recursive: true, force: true, maxRetries: 5 });
    } catch (e) {
        // The update itself is done and recorded; the next one removes this copy (stageHelper).
        log(`couldn't remove ${here}: ${/** @type {Error} */ (e).message}`);
    }
}

/**
 * True when this file is the script Node was started with (not imported by a test). Both sides go through realpath,
 * since the temp folder may be spelled with a Windows short name on one side.
 * @returns {boolean}
 */
function isMain() {
    if (!process.argv[1]) return false;
    try {
        return realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(import.meta.url));
    } catch {
        return import.meta.url === pathToFileURL(process.argv[1]).href;
    }
}

if (isMain()) {
    main(process.argv[2] || '').catch((e) => {
        process.stderr.write(`rpf update helper: ${e?.stack || e}\n`);
        process.exit(1);
    });
}
