import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as p from '@clack/prompts';
import type { Command } from 'commander';
import { rpforgeHome, rpforgeIdentity } from '@quixomatic/rpf-core/profiles/store.ts';
import { readProfiles } from '@quixomatic/rpf-core/profiles/profiles.ts';
import {
    alive,
    detectInstaller,
    fetchLatest,
    installCommand,
    installRoot,
    isNewer,
    listRunning,
    markRunning,
    runningWarning,
    sweepLeftovers,
    isStale,
    noticeText,
    readCache,
    refreshCache,
    silenceReason,
    writeCache,
    PACKAGE_NAME,
    type Installer,
    type RunningRpf,
} from '@quixomatic/rpf-core/update/update-check.ts';
import {
    activeUpdate,
    clearResult,
    createJob,
    readResult,
    stageHelper,
    writeJob,
    type RelaunchSpec,
    type UpdateJob,
    type UpdateResult,
} from '@quixomatic/rpf-core/update/update-job.ts';
import {
    fetchReleaseNotes,
    plainItem,
    shortenItem,
    type NotesFetch,
    type ReleaseNotes,
} from '@quixomatic/rpf-core/update/release-notes.ts';
import { stopEsbuild } from '@quixomatic/rpf-core/dev/compile.ts';
import { CliError, EXIT } from '#src/out.ts';
import type { Ctx, GlobalOptions } from '#src/context.ts';
import { VERSION } from '#src/version.ts';

/**
 * `rpf update` / `rpf update --check`, and the background update notice every other command shows
 * (.plans/rpf-dev-and-forge.md §11). The registry is only asked once a day (cached in ~/.rpforge/update-check.json);
 * the notice reads the cache, so a command never waits on the network for it.
 *
 * Forge updates out of process (forge-core/src/update/update-job.ts and ../update-helper.mjs): a job, a detached
 * helper that installs once Forge has exited, and a relaunch. `rpf update` in a terminal hands over to the same flow
 * when a Forge from this install is running, since npm can't replace files that Forge keeps open on Windows.
 */

type Run = (fn: (ctx: Ctx) => Promise<void> | void) => (...a: any[]) => Promise<void>;

/** How long `rpf update` follows an update Forge handed to the helper before it stops waiting. */
const FOLLOW_MS = 10 * 60 * 1000;

/** The running CLI's entry script, symlinks resolved (npm's global bin is a symlink or a .cmd shim). */
function entryPath(): string {
    try {
        return realpathSync(process.argv[1] || '');
    } catch {
        return process.argv[1] || '';
    }
}

/** How this rpf was installed. */
export function currentInstaller(): Installer {
    return detectInstaller(entryPath(), process.env.npm_config_user_agent);
}

/**
 * What the installer installs: the registry's latest, or RPF_UPDATE_SPEC (a tarball path or exact version), which
 * exists to test an update locally without publishing.
 */
export function installSpec(): string {
    return process.env.RPF_UPDATE_SPEC?.trim() || `${PACKAGE_NAME}@latest`;
}

/** The Forge add-on's npm name (forge-addon.ts has the same; kept here so the two modules don't import each other). */
const FORGE_ADDON = '@quixomatic/rpf-forge';

/** Where `rpf update` points for the changes it shortens or leaves out. */
const CHANGELOG_PAGE = 'https://github.com/Quixomatic/rpf-cli/blob/main/CHANGELOG.md';

/**
 * What the update installs for the Forge add-on: the registry's latest too, so rpf and the add-on stay on the same
 * release (the public packages are released in lockstep). RPF_UPDATE_FORGE_SPEC overrides it; when only
 * RPF_UPDATE_SPEC is set (a local test of rpf alone), the add-on isn't touched.
 * @returns the install target, or '' for none
 */
export function forgeInstallSpec(): string {
    const own = process.env.RPF_UPDATE_FORGE_SPEC?.trim();
    if (own) return own;
    if (process.env.RPF_UPDATE_SPEC?.trim()) return '';
    return `${FORGE_ADDON}@latest`;
}

/**
 * The update's install command: rpf and, in the same command, the Forge add-on. From 1.0 Forge is a separate package,
 * so updating rpf alone would leave a user's Forge behind (or, coming from 0.3.x, gone).
 * @param installer the installer rpf came from
 * @returns the command
 */
export function updateInstallCommand(installer: Installer): { cmd: string; args: string[]; text: string } {
    const c = installCommand(installer, installSpec());
    const forge = forgeInstallSpec();
    if (!forge) return c;
    const args = [...c.args, forge];
    return { cmd: c.cmd, args, text: [c.cmd, ...args].join(' ') };
}

/**
 * Records this long-running command (forge, dev, mcp) in the rpf home until it exits, so an update can say what still
 * holds the install's files.
 * @param command the command name
 * @param extra Forge's port and that it can update itself out of process
 */
export function markRunningHere(command: string, extra: Pick<RunningRpf, 'port' | 'handoff'> = {}): void {
    markRunning(rpforgeHome(), command, installRoot(process.argv[1] || ''), extra);
}

/**
 * Removes npm's leftover old copies (`.rpf-*`) next to this install, unless another rpf from it is still running: an
 * old `rpf dev` or `rpf forge` may still be reading files from its moved-aside copy (assets are read on demand).
 * @returns what was removed and kept (both empty when skipped or not an installed copy)
 */
export function sweepIfIdle(): { removed: string[]; kept: string[]; skipped: boolean } {
    const root = installRoot(process.argv[1] || '');
    if (!root || listRunning(rpforgeHome(), root).length) return { removed: [], kept: [], skipped: !!root };
    return { ...sweepLeftovers(root), skipped: false };
}

/** The config's updateCheck switch (a broken config file must not break the notice path). */
function configEnabled(): boolean | undefined {
    try {
        return readProfiles().defaults.updateCheck;
    } catch {
        return undefined;
    }
}

/**
 * After a command: print the notice from the cache when a newer version is known, then refresh a stale cache in
 * the background for next time. Never throws, never writes to stdout, and does nothing for `mcp` (stdio is the
 * protocol there) or whenever silenceReason() says so.
 * @param opts the command's global flags
 * @param command the top-level command name that ran
 */
export async function afterCommand(opts: GlobalOptions, command: string): Promise<void> {
    try {
        const reason = silenceReason({
            env: process.env,
            tty: !!process.stderr.isTTY,
            json: !!opts.json,
            quiet: !!opts.quiet,
            protocol: command === 'mcp' || command === 'dev-mcp',
            configEnabled: configEnabled(),
        });
        // `rpf update` reports versions itself.
        if (reason || command === 'update') return;
        const home = rpforgeHome();
        const cached = readCache(home);
        if (cached && isNewer(VERSION, cached.latest))
            process.stderr.write(`\n${noticeText(VERSION, cached.latest as string, currentInstaller())}\n`);
        // Bounded by fetchLatest's 2 s timeout; the CLI exits right after, so a slow registry costs at most that.
        await refreshCache(home, fetch as any);
    } catch {
        // The update check must never affect a command's outcome.
    }
}

/**
 * The shipped update helper: dist/update-helper.mjs next to the bundle, or src/update-helper.mjs from a source run.
 * @returns its path (it may not exist in a broken install; stageHelper says so)
 */
export function helperScript(): string {
    const here = dirname(fileURLToPath(import.meta.url));
    const beside = join(here, 'update-helper.mjs');
    return existsSync(beside) ? beside : join(here, '..', 'update-helper.mjs');
}

/** What starting an update needs besides this process's facts (injected in tests). */
export interface HandoffDeps {
    home?: string;
    /** The install folder (default: this process's). */
    root?: string;
    helper?: string;
    /** How rpf was installed (default: detected from this process). */
    installer?: Installer;
    /** Starts the helper detached; returns its pid. */
    start?: (script: string, jobFile: string) => number;
    isAlive?: (pid: number) => boolean;
    /** Where the helper copy goes (default: <home>/update). */
    tmp?: string;
}

/**
 * Starts the helper detached with this Node, from its staged copy, holding nothing in the install folder.
 * @param script the staged helper
 * @param jobFile the job
 * @returns the helper's pid
 */
function startHelper(script: string, jobFile: string): number {
    // The working folder is <home>/update, not the staged copy's folder in it: Windows can't delete a process's
    // working folder, and the helper removes its copy when it is done.
    const child = spawn(process.execPath, [script, jobFile], {
        cwd: dirname(dirname(script)),
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        env: process.env,
    });
    if (!child.pid) throw new Error("Couldn't start the update helper.");
    child.unref();
    return child.pid;
}

/**
 * Starts an out-of-process update to the newest known version: writes the job, stages the helper outside the install
 * folder and starts it detached. The caller (Forge) exits next; the helper waits for `waitPid` to be gone.
 * @param o.waitPid the process the helper waits for (Forge's pid)
 * @param o.relaunch how to start Forge again (null: nothing is relaunched)
 * @param d overrides for tests
 * @returns the job and the helper's pid
 * @throws when no newer version is known, the installer is unknown, an update already runs or the helper is missing
 */
export function startUpdate(
    o: { waitPid: number; relaunch: RelaunchSpec | null },
    d: HandoffDeps = {}
): { job: UpdateJob; helperPid: number } {
    const home = d.home ?? rpforgeHome();
    const cached = readCache(home);
    const latest = cached?.latest ?? null;
    if (!latest || !isNewer(VERSION, latest))
        throw new Error(`No newer rpf is known (this is ${VERSION}). Check for updates first.`);
    const installer = d.installer ?? currentInstaller();
    if (installer === 'unknown')
        throw new Error("Couldn't tell how rpf was installed, so it can't update itself. Update it in a terminal.");
    const running = activeUpdate(home, d.isAlive ?? alive);
    if (running)
        throw new Error(`An update to rpf ${running.target} is already running (helper pid ${running.helperPid}).`);
    const root = d.root ?? installRoot(process.argv[1] || '');
    const job = createJob({
        home,
        from: VERSION,
        target: latest,
        installer,
        install: updateInstallCommand(installer),
        root,
        waitPid: o.waitPid,
        relaunch: o.relaunch,
        others: listRunning(home, root, d.isAlive ?? alive).filter((r) => r.pid !== o.waitPid),
    });
    const jobFile = writeJob(job);
    const script = stageHelper(d.helper ?? helperScript(), job.id, d.tmp ?? dirname(jobFile));
    const helperPid = (d.start ?? startHelper)(script, jobFile);
    return { job, helperPid };
}

/** Why a dev build (RPFORGE_IDENTITY=dev, the workspace's `pnpm rpf-dev`) never updates itself from npm. */
export const DEV_UPDATE_REASON =
    'this is a dev build of rpf (RPFORGE_IDENTITY=dev): it updates from the workspace source (git pull, pnpm run build), never from npm';

/**
 * Settings › About and updates in Forge: the same cache, registry check and install command as `rpf update`.
 * @param fetchImpl fetch (injected for tests)
 * @returns the injected update API (forge-app/src/server/core.ts UpdateApi)
 */
export function makeUpdate(fetchImpl: typeof fetch = fetch) {
    const home = rpforgeHome();
    /** Why checks are off ('' when on); the terminal-only reasons (tty, json) don't apply to a button press. */
    const disabled = () => {
        const on = (v: string | undefined) => !!v && v !== '0' && v.toLowerCase() !== 'false';
        if (rpforgeIdentity() === 'dev') return DEV_UPDATE_REASON;
        if (on(process.env.RPF_NO_UPDATE_CHECK) || on(process.env.NO_UPDATE_NOTIFIER))
            return 'RPF_NO_UPDATE_CHECK is set';
        if (configEnabled() === false) return 'updateCheck is off in the rpf config';
        return '';
    };
    const state = () => {
        const c = readCache(home);
        const installer = currentInstaller();
        return {
            current: VERSION,
            latest: c?.latest ?? null,
            checkedAt: c?.checkedAt ? new Date(c.checkedAt).toISOString() : '',
            newer: !!c && isNewer(VERSION, c.latest),
            installer,
            command: installer === 'unknown' ? '' : updateInstallCommand(installer).text,
            disabled: disabled(),
        };
    };
    return {
        state,
        /**
         * Asks the registry, or with `maxAgeMs` answers from a cache younger than that (Forge's scheduled checks), so
         * the CLI's notice and Forge share one registry call. A failed attempt is cached like the notice path does
         * (keeping the last known version) and then thrown, so Forge can show why.
         * @param o.maxAgeMs reuse a cache answer at most this old
         */
        check: async (o: { maxAgeMs?: number } = {}) => {
            const cached = readCache(home);
            if (o.maxAgeMs && !isStale(cached, Date.now(), o.maxAgeMs)) return state();
            const latest = await fetchLatest(fetchImpl as any, 8000);
            try {
                writeCache(home, { checkedAt: Date.now(), latest: latest ?? cached?.latest ?? null });
            } catch {
                // The cache is a convenience only.
            }
            if (!latest) throw new Error("Couldn't reach the npm registry to check for updates.");
            return state();
        },
        /**
         * Before the hand-off: stops this process's esbuild service (its esbuild.exe lives in the install folder) and
         * names the other rpf processes still running from this install.
         * @returns lines for the server log
         */
        prepare: async (): Promise<string[]> => {
            await stopEsbuild();
            const warning = runningWarning(listRunning(home, installRoot(process.argv[1] || '')), process.platform);
            return warning ? [warning] : [];
        },
        /** When Forge starts: removes npm's leftover `.rpf-*` folders (see sweepIfIdle). */
        cleanup: () => sweepIfIdle(),
        /**
         * Set by `rpf forge` once its server runs (forge.ts): startUpdate with Forge's own relaunch command, then
         * Forge closes and exits.
         */
        quitAndInstall: undefined as undefined | (() => Promise<{ id: string; target: string; log: string }>),
        /** The last helper result, shaped for the page (null when none or old). */
        lastResult: () => {
            const r = readResult(home);
            return r ? { ...outcomeOf(r) } : null;
        },
        /** Forgets the last result once the page showed it. */
        clearResult: (id: string) => clearResult(home, id),
        /** What an offered version changes, for the offer's card and Settings › About ([] when offline). */
        releaseNotes: (version: string) => offeredNotes(home, version, fetchImpl),
    };
}

/**
 * A helper result as Forge's page sees it (forge-app's UpdateOutcome).
 * @param r the result file's content
 */
function outcomeOf(r: UpdateResult) {
    return {
        id: r.id,
        phase: r.phase,
        ok: !!r.ok,
        from: r.from,
        target: r.target,
        error: r.error || '',
        npmLog: r.npmLog || '',
        others: r.others || [],
        tail: r.tail || [],
        logFile: r.files?.log || '',
        finishedAt: r.finishedAt || '',
    };
}

/**
 * The running Forge from this install that can update itself (its record has the port and the hand-off flag), if any.
 * @param running the rpf processes running from this install (listRunning)
 */
export function forgeToHandOff(running: RunningRpf[]): RunningRpf | null {
    return running.find((r) => r.command === 'forge' && r.handoff && r.port) ?? null;
}

/**
 * Asks a running Forge to update itself (the same tRPC call as its update button), authenticated with the run key
 * and CSRF token it keeps in the rpf home (forge-server.json, readable only by this user).
 * @param home the rpf home
 * @param port the Forge's port (from its running record)
 * @param fetchImpl fetch (injected in tests)
 * @returns the job Forge started
 * @throws when Forge can't be reached, refuses, or couldn't start the helper
 */
export async function askForgeToUpdate(
    home: string,
    port: number,
    fetchImpl: typeof fetch = fetch
): Promise<{ id: string; target: string; log: string }> {
    let keys: { run?: string; csrf?: string; port?: number };
    try {
        keys = JSON.parse(readFileSync(join(home, 'forge-server.json'), 'utf8'));
    } catch {
        throw new Error(`Couldn't read Forge's keys (${join(home, 'forge-server.json')}).`);
    }
    if (!keys.run || !keys.csrf || keys.port !== port)
        throw new Error(
            `The running Forge (port ${port}) isn't the one recorded in ${join(home, 'forge-server.json')}.`
        );
    const res = await fetchImpl(`http://127.0.0.1:${port}/api/trpc/about.runUpdate`, {
        method: 'POST',
        headers: {
            cookie: `forge_run=${keys.run}; forge_csrf=${keys.csrf}`,
            'x-forge-token': keys.csrf,
            'content-type': 'application/json',
        },
        body: '{}',
        signal: AbortSignal.timeout(30_000),
    });
    const body = (await res.json().catch(() => null)) as any;
    const data = body?.result?.data;
    if (!res.ok || !data) throw new Error(body?.error?.message || `Forge answered HTTP ${res.status}.`);
    if (!data.accepted)
        throw new Error(data.message || "Forge didn't start the update (nothing newer is known to it).");
    if (!data.job) throw new Error(data.message || data.state?.message || "Forge couldn't start the update.");
    return data.job;
}

/**
 * Follows an update the helper runs until its result is `done` (or the wait ends), reporting phase changes.
 * @param home the rpf home
 * @param id the job id
 * @param onPhase called once per new phase
 * @param o.timeoutMs give up after this long; o.sleep and o.now for tests
 * @returns the final result, or null when the wait ended first
 */
export async function followUpdate(
    home: string,
    id: string,
    onPhase: (phase: string) => void,
    o: { timeoutMs?: number; sleep?: (ms: number) => Promise<void>; now?: () => number } = {}
): Promise<UpdateResult | null> {
    const now = o.now ?? Date.now;
    const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const until = now() + (o.timeoutMs ?? FOLLOW_MS);
    let last = '';
    while (now() < until) {
        const r = readResult(home, 0);
        if (r && r.id === id) {
            if (r.phase !== last) onPhase((last = r.phase));
            if (r.phase === 'done') return r;
        }
        await sleep(500);
    }
    return null;
}

/* ---------------- What changed ---------------- */

/** How long `rpf update` waits for the release notes; the update goes on without them. */
const NOTES_WAIT_MS = 3000;

/** The offered version's notes, kept for Forge (one small file, replaced by the next version's). */
const notesFile = (home: string) => join(home, 'update-notes.json');

/**
 * The notes of an offered version and the versions before it, read once and then from the rpf home. Notes that miss a
 * package aren't kept, so the next call tries again.
 * @param home the rpf home
 * @param version the offered version
 * @param fetchImpl fetch (injected in tests)
 * @returns the notes, [] when offline
 */
export async function offeredNotes(home: string, version: string, fetchImpl: NotesFetch): Promise<ReleaseNotes[]> {
    try {
        const kept = JSON.parse(readFileSync(notesFile(home), 'utf8'));
        if (kept?.version === version && Array.isArray(kept.notes)) return kept.notes;
    } catch {
        // None yet, or unreadable: read them again.
    }
    const { notes, complete } = await fetchReleaseNotes(version, { fetchImpl });
    if (complete)
        try {
            mkdirSync(home, { recursive: true });
            writeFileSync(notesFile(home), JSON.stringify({ version, notes }) + '\n');
        } catch {
            // A read-only home only costs another read.
        }
    return notes;
}

/**
 * Release notes for the terminal: each version, its parts, and their changes as wrapped bullets.
 * @param notes the notes, newest first
 * @param width the terminal's width
 * @param bold styles a heading
 * @returns the lines
 */
export function notesLines(notes: ReleaseNotes[], width: number, bold: (s: string) => string = (s) => s): string[] {
    const lines: string[] = [];
    for (const n of notes) {
        lines.push('', bold(`${n.version}${n.releasedAt ? ` (${n.releasedAt})` : ''}`));
        for (const s of n.sections) {
            if (s.title) lines.push(`  ${s.title}`);
            for (const item of s.items) {
                let line = '  -';
                // Short bullets: the full entries are in the changelogs.
                for (const word of plainItem(shortenItem(item, 200)).split(' ')) {
                    if (line.length + word.length + 1 > width && line.trim().length > 1) {
                        lines.push(line);
                        line = '   ';
                    }
                    line += ` ${word}`;
                }
                lines.push(line);
            }
        }
    }
    return lines;
}

/** What each helper phase looks like in the terminal. */
const PHASE_TEXT: Record<string, string> = {
    waiting: 'Waiting for Forge to stop...',
    installing: 'Installing...',
    relaunching: 'Starting Forge again...',
};

/**
 * `rpf update` with a Forge running from this install: Forge stops, the helper installs, Forge starts again, and this
 * command follows along and reports the outcome.
 * @param ctx the command context
 * @param forge the running Forge's record
 * @param latest the version being installed
 */
async function updateThroughForge(ctx: Ctx, forge: RunningRpf, latest: string): Promise<void> {
    const home = rpforgeHome();
    const job = await askForgeToUpdate(home, forge.port as number).catch((e) => {
        throw new CliError(EXIT.failed, 'update_failed', `Forge couldn't start the update: ${(e as Error).message}`);
    });
    ctx.out.info(`Forge (pid ${forge.pid}) is stopping to update to rpf ${job.target || latest}. Progress: ${job.log}`);
    const r = await followUpdate(home, job.id, (phase) => {
        if (PHASE_TEXT[phase]) ctx.out.info(PHASE_TEXT[phase]);
    });
    if (!r)
        throw new CliError(
            EXIT.failed,
            'update_timeout',
            `The update is still running after 10 minutes; see ${job.log}`
        );
    ctx.out.result('update', { current: VERSION, latest, updated: r.ok, error: r.error, forgeRestarted: r.relaunched });
    if (!r.ok) {
        const npm = r.npmLog ? ` npm's log: ${r.npmLog}` : '';
        const back = r.relaunched ? ` Forge is running rpf ${r.from} again on port ${forge.port}.` : '';
        throw new CliError(EXIT.failed, 'update_failed', `${r.error}${npm}${back}`);
    }
    ctx.out.line(`Updated to rpf ${r.target}.`);
    ctx.out.line(
        r.relaunched
            ? `Forge is running again on port ${forge.port} (in the background; its output: ${r.files.forgeLog}).`
            : `Forge didn't come back on port ${forge.port}; see ${r.files.forgeLog}, or run rpf forge.`
    );
}

/** `rpf update [--check]`. */
async function update(ctx: Ctx, o: { check?: boolean; yes?: boolean }): Promise<void> {
    // A workspace build replacing itself with the npm release would be a different program in the dev home.
    if (rpforgeIdentity() === 'dev')
        throw new CliError(EXIT.failed, 'dev_build', `rpf update is off: ${DEV_UPDATE_REASON}.`);
    const latest = await fetchLatest(fetch as any, 8000);
    if (!latest) throw new CliError(EXIT.failed, 'registry', 'Could not reach the npm registry to check for updates');
    try {
        writeCache(rpforgeHome(), { checkedAt: Date.now(), latest });
    } catch {
        // Cache is a convenience only.
    }
    const installer = currentInstaller();
    const cmd = updateInstallCommand(installer);
    const newer = isNewer(VERSION, latest);
    const running = listRunning(rpforgeHome(), installRoot(process.argv[1] || ''));
    const forge = forgeToHandOff(running);
    // Bounded, and nothing without a connection to GitHub: the update doesn't depend on it.
    const changes = newer
        ? (await fetchReleaseNotes(latest, { fetchImpl: fetch, timeoutMs: NOTES_WAIT_MS, after: VERSION })).notes
        : [];
    if (!newer || o.check || installer === 'unknown' || !forge)
        ctx.out.result('update', {
            current: VERSION,
            latest,
            updateAvailable: newer,
            installer,
            installCommand: cmd.text,
            releaseNotes: changes,
        });
    if (!newer) {
        ctx.out.line(`rpf ${VERSION} is the latest version.`);
        return;
    }
    ctx.out.line(`rpf ${latest} is available (you have ${VERSION}).`);
    if (changes.length) {
        // A narrow or unknown terminal still gets readable lines; a very wide one no endless ones.
        const width = Math.min(Math.max(process.stdout.columns || 100, 40), 120);
        for (const line of notesLines(changes, width, ctx.out.c.bold)) ctx.out.line(line);
        ctx.out.line('');
        ctx.out.line(`All changes: ${CHANGELOG_PAGE}`);
        ctx.out.line('');
    }
    if (o.check) {
        ctx.out.line(`Update with: ${cmd.text}`);
        return;
    }
    if (installer === 'unknown') {
        ctx.out.line(`Couldn't tell how rpf was installed. Update with: ${cmd.text}`);
        return;
    }
    // A Forge from this install keeps its native modules open, so npm can't replace them (EBUSY on Windows): let it
    // stop, update out of process and start again.
    if (forge) {
        const question = `Forge (pid ${forge.pid}, port ${forge.port}) is running from this install. Stop it, update, and start it again?`;
        let go = !!o.yes;
        if (!go && ctx.interactive) {
            const a = await p.confirm({ message: question, initialValue: true });
            go = !p.isCancel(a) && a === true;
        }
        if (go) return updateThroughForge(ctx, forge, latest);
        if (!ctx.interactive)
            ctx.out.info(
                `Forge (pid ${forge.pid}) is running from this install; rpf update --yes lets it stop, update and start again.`
            );
    }
    const warning = runningWarning(running, process.platform);
    if (warning) ctx.out.info(ctx.out.c.yellow(`Warning: ${warning}`));
    ctx.out.info(`Running: ${cmd.text}`);
    // shell: true so Windows finds npm.cmd / pnpm.cmd; the arguments are fixed strings, never user input.
    const r = spawnSync(cmd.cmd, cmd.args, {
        stdio: ctx.opts.json ? 'ignore' : 'inherit',
        shell: true,
        windowsHide: true,
    });
    if (r.status !== 0)
        throw new CliError(EXIT.failed, 'update_failed', `The install command failed (exit ${r.status}): ${cmd.text}`);
    ctx.out.line(`Updated to rpf ${latest}.`);
    // npm's old copy (.rpf-*) stays when a running rpf held its files; whatever is free now goes.
    const swept = sweepIfIdle();
    if (swept.kept.length)
        ctx.out.info(`Left ${swept.kept.length} old copy folder(s) still in use; the next rpf update removes them.`);
}

export function registerUpdate(program: Command, run: Run): void {
    program
        .command('update')
        .description(
            'Update rpf to the latest version (detects npm / pnpm / bun / yarn; a running Forge stops, updates and restarts); --check only reports'
        )
        .option('--check', 'only check the registry and report')
        .action(run((ctx) => update(ctx, ctx.opts as any)));
}
