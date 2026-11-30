import { readFileSync } from 'node:fs';
import { Socket } from 'node:net';
import { join } from 'node:path';
import {
    acquireForgeLock,
    confirmHolder,
    removeForgeLock,
    type AcquireResult,
    type ForgeHostKind,
    type ForgeLock,
} from '@quixomatic/forge-core/forge-lock.ts';

/**
 * The parts of `rpf forge` that let the npm CLI and the Forge desktop app share one startup (.plans/forge-desktop.md
 * §4.2-4.3, phase D1):
 *
 * - the one-Forge lock and the hand-off to a Forge that already runs (a second `rpf forge`, or `rpf forge` while the
 *   desktop app runs, opens its project in the running one instead of starting another server);
 * - the desktop bootstrap, after the reference app's backend launch: the app runs this same command with its own
 *   binary as Node (ELECTRON_RUN_AS_NODE) and `--bootstrap-fd 3`, writes one JSON line of settings on fd 3, keeps
 *   that pipe open while it wants the server, and reads newline-delimited JSON messages from the server on fd 4
 *   (ready, focus, conflict). Nothing secret goes through argv or the environment.
 */

/** The bootstrap protocol version (the app and its bundled rpf ship together, but say which one they speak). */
export const BOOTSTRAP_VERSION = 1;

/** The settings the desktop app sends on the bootstrap fd (one JSON line). */
export interface DesktopBootstrap {
    version: number;
    /** The host kind; only `desktop` uses the bootstrap. */
    host: 'desktop';
    /** The fd the server writes its control messages to (4). */
    controlFd: number;
    /** A project folder to open on start. */
    open?: string;
    /** A fixed port (default: the one Forge used last). */
    port?: number;
    /** The app's own version, for logs and About. */
    appVersion?: string;
}

/** Messages from the server to the desktop app on the control fd. */
export type ControlMessage =
    | {
          type: 'ready';
          url: string;
          port: number;
          pid: number;
          /** The page to load first (`/p/<id>` or `/`). */
          path: string;
          /** The run key and CSRF token: the app sets the cookies itself, so the key never appears in a URL. */
          run: string;
          csrf: string;
      }
    | { type: 'focus'; path: string }
    | { type: 'conflict'; holder: ForgeLock };

/** The exit code of a desktop server that found another Forge holding the lock (the app shows its hand-off dialog). */
export const EXIT_CONFLICT = 75;

/**
 * Reads the bootstrap line from an inherited fd (first line only, as the reference app's reader), and reports when
 * the app closes the pipe afterwards, which is how the app says "stop" (an ordered stop that works on Windows too,
 * where a signal is a hard kill).
 *
 * The fd is read as a socket, not with fs.createReadStream (the reference app's first choice): on Windows a file
 * stream reads a pipe with a blocking read on libuv's thread pool, and while that read waits (the app keeps the pipe
 * open) `process.exit()` never returns, so a server that exits for any reason before the app closes the pipe hangs.
 * Found in the D0 spike.
 * @param fd the fd number (3)
 * @param onClose called once when the app closes the pipe (or dies)
 * @param timeoutMs how long to wait for the line
 * @returns the parsed settings
 * @throws when the line is missing, isn't JSON, or speaks another bootstrap version
 */
export function readBootstrap(fd: number, onClose: () => void, timeoutMs = 10_000): Promise<DesktopBootstrap> {
    return new Promise((resolve, reject) => {
        const input = new Socket({ fd, readable: true, writable: false });
        input.setEncoding('utf8');
        // The pipe must not keep the process alive on its own (the server does that while it runs).
        input.unref();
        let buf = '';
        let done = false;
        const timer = setTimeout(
            () => finish(new Error(`No bootstrap line on fd ${fd} within ${timeoutMs} ms.`)),
            timeoutMs
        );
        /** Settles once; later data and the close are the app's business. */
        function finish(err: Error | null, value?: DesktopBootstrap) {
            if (done) return;
            done = true;
            clearTimeout(timer);
            if (err) reject(err);
            else resolve(value!);
        }
        input.on('data', (chunk) => {
            if (done) return;
            buf += chunk;
            const nl = buf.indexOf('\n');
            if (nl < 0) return;
            let v: DesktopBootstrap;
            try {
                v = JSON.parse(buf.slice(0, nl));
            } catch (e) {
                finish(new Error(`The bootstrap line isn't JSON (${(e as Error).message}).`));
                return;
            }
            if (!v || v.version !== BOOTSTRAP_VERSION || v.host !== 'desktop' || typeof v.controlFd !== 'number')
                finish(new Error(`Unsupported bootstrap (version ${v?.version}); the app and its rpf don't match.`));
            else finish(null, v);
        });
        const closed = () => {
            if (!done) finish(new Error(`The bootstrap fd ${fd} closed before a line arrived.`));
            else onClose();
        };
        input.once('end', closed);
        input.once('error', closed);
    });
}

/** A writer for the control fd: one JSON line per message; errors (the app is gone) are ignored. */
export interface ControlChannel {
    send(msg: ControlMessage): void;
    /** Flushes and closes (before a deliberate exit). */
    close(): Promise<void>;
}

/**
 * Opens the control fd for writing.
 * @param fd the fd number (4)
 * @returns the channel
 */
export function openControl(fd: number): ControlChannel {
    const out = new Socket({ fd, readable: false, writable: true });
    // The app may already be gone (it crashed): the server's own stop path handles that through the bootstrap pipe.
    out.on('error', () => {});
    out.unref();
    return {
        send: (msg) => {
            if (!out.destroyed) out.write(JSON.stringify(msg) + '\n');
        },
        close: () => new Promise<void>((r) => (out.destroyed ? r() : out.end(() => r()))),
    };
}

/** What takeForgeLock reports. */
export type LockOutcome = AcquireResult;

/**
 * Takes the one-Forge lock, clearing a record whose holder doesn't answer as a Forge (a pid reused after a crash or
 * reboot) once.
 * @param home the rpf home
 * @param kind this Forge's kind
 * @param version this rpf's version
 * @param o test hooks for forge-core's confirmHolder (fetch, liveness, sleep, wait)
 * @returns acquired, or the live holder (with its port)
 */
export async function takeForgeLock(
    home: string,
    kind: ForgeHostKind,
    version: string,
    o: Parameters<typeof confirmHolder>[2] = {}
): Promise<LockOutcome> {
    const first = acquireForgeLock(home, { kind, version }, { isAlive: o.isAlive });
    if (first.acquired) return first;
    const live = await confirmHolder(home, first.holder, o);
    if (live) return { acquired: false, holder: live };
    removeForgeLock(home, first.holder);
    const second = acquireForgeLock(home, { kind, version }, { isAlive: o.isAlive });
    if (second.acquired) return second;
    // Another Forge took it in between: that one is live by definition (it just started), so wait for its port.
    const next = await confirmHolder(home, second.holder, o);
    return { acquired: false, holder: next ?? second.holder };
}

/** The run key, CSRF token and port a Forge keeps in the rpf home (owner-only; the same file both hosts use). */
export interface ForgeKeys {
    run: string;
    csrf: string;
    port: number;
}

/**
 * Reads the keys of the Forge on a port from forge-server.json.
 * @param home the rpf home
 * @param port the holder's port (the file must name the same one)
 * @returns the keys
 * @throws when the file is missing or belongs to another run
 */
export function readForgeKeys(home: string, port: number): ForgeKeys {
    const file = join(home, 'forge-server.json');
    let k: Partial<ForgeKeys>;
    try {
        k = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
        throw new Error(`Couldn't read the running Forge's keys (${file}).`);
    }
    if (!k.run || !k.csrf || k.port !== port)
        throw new Error(`The running Forge (port ${port}) isn't the one recorded in ${file}.`);
    return { run: k.run, csrf: k.csrf, port };
}

/** A hand-off request (forge-app's HandoffRequest). */
export interface HandoffAsk {
    open?: string;
    focus?: boolean;
    quit?: boolean;
}

/** A hand-off answer (forge-app's HandoffResult). */
export interface HandoffAnswer {
    host: ForgeHostKind;
    pid: number;
    projectId?: string;
    path: string;
    focused: boolean;
    quitting: boolean;
}

/**
 * Asks the running Forge to open a project, focus, or stop (POST /api/handoff, with its run key and CSRF token).
 * @param home the rpf home
 * @param port the holder's port
 * @param ask what to do
 * @param fetchImpl fetch (tests)
 * @returns the Forge's answer
 * @throws with the Forge's message when it refuses or can't be reached
 */
export async function askHandoff(
    home: string,
    port: number,
    ask: HandoffAsk,
    fetchImpl: typeof fetch = fetch
): Promise<HandoffAnswer> {
    const keys = readForgeKeys(home, port);
    const res = await fetchImpl(`http://127.0.0.1:${port}/api/handoff`, {
        method: 'POST',
        headers: {
            cookie: `forge_run=${keys.run}; forge_csrf=${keys.csrf}`,
            'x-forge-token': keys.csrf,
            'content-type': 'application/json',
        },
        body: JSON.stringify(ask),
        signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.json().catch(() => null)) as any;
    if (!res.ok || !body || typeof body.path !== 'string')
        throw new Error(body?.message || `The running Forge answered HTTP ${res.status}.`);
    return body as HandoffAnswer;
}

/**
 * The enter link for a path of the Forge on a port (for a browser tab after a hand-off).
 * @param keys the holder's keys
 * @param path the page (`/p/<id>`)
 */
export function enterLink(keys: ForgeKeys, path: string): string {
    return `http://127.0.0.1:${keys.port}/__forge/enter?k=${keys.run}&to=${encodeURIComponent(path)}`;
}

/**
 * How a holder is named to the user.
 * @param holder the lock record
 */
export function describeHolder(holder: ForgeLock): string {
    const what = holder.kind === 'desktop' ? 'the Forge app' : '`rpf forge`';
    return `${what} (pid ${holder.pid}${holder.port ? `, port ${holder.port}` : ''}, rpf ${holder.version})`;
}
