import { existsSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { Option, type Command } from 'commander';
import { CredentialStore, rpforgeHome } from '@quixomatic/rpf-core/profiles/store.ts';
import { findWorkspace } from '@quixomatic/rpf-core/profiles/profiles.ts';
import { instanceKey, isComponentManifest, readManifest } from '@quixomatic/rpf-core/workspace/manifest.ts';
import { appLabel } from '@quixomatic/rpf-core/apps.ts';
import { readGuide } from '@quixomatic/rpf-core/guides.ts';
import { orient, renderOrientation } from '@quixomatic/rpf-core/orient.ts';
import { planContext } from '@quixomatic/rpf-core/plans-check.ts';
import { captureReference, type CaptureInput } from '@quixomatic/rpf-core/refs/capture.ts';
import { compareReference, type CompareInput } from '@quixomatic/rpf-core/compare/compare.ts';
import { reuseReport } from '@quixomatic/rpf-core/reuse.ts';
import { takeAnnotationShot } from '@quixomatic/rpf-core/annotations/shot.ts';
import { readProfiles, resolveConfig } from '@quixomatic/rpf-core/profiles/profiles.ts';
import { configProblem } from '@quixomatic/rpf-core/config.ts';
import { ForgeClient } from '@quixomatic/rpf-core/client.ts';
import { startDevServer, type BrowserWrite } from '@quixomatic/rpf-core/dev/server.ts';
import type { DevPhase } from '@quixomatic/rpf-core/dev/phase.ts';
import { findBrowser } from '@quixomatic/rpf-core/dev/agent.ts';
import { assetsDir as devHostAssets } from './dev.ts';
import { configure as configureEngine } from './workspace.ts';
import { status as engineStatus } from '@quixomatic/rpf-core/workspace/status.ts';
import { check as engineCheck } from '@quixomatic/rpf-core/workspace/check.ts';
import { push as enginePush } from '@quixomatic/rpf-core/workspace/push.ts';
import { resolveEntries, type ResolveAction } from '@quixomatic/rpf-core/workspace/resolve.ts';
import { diff as engineDiff } from '@quixomatic/rpf-core/workspace/diff.ts';
import { behind as engineBehind } from '@quixomatic/rpf-core/workspace/behind.ts';
import { pull as enginePull } from '@quixomatic/rpf-core/workspace/pull.ts';
import { gitSync } from '@quixomatic/rpf-core/workspace/git-sync.ts';
import { CliError, EXIT } from '#src/out.ts';
import { runState, type Ctx } from '#src/context.ts';
import { VERSION } from '#src/version.ts';
import { makeProfiles } from './forge-profiles.ts';
import { makeUpdate, markRunningHere, startUpdate } from './update.ts';
import { makeCreate } from './forge-create.ts';
import { relaunchedAfterUpdate, requireForge } from './forge-addon.ts';
import { bundledSkillsDir } from './skills.ts';
import type { ForgeLock } from '@quixomatic/rpf-core/forge-lock.ts';
import { alive } from '@quixomatic/rpf-core/update/update-check.ts';
import {
    askHandoff,
    describeHolder,
    enterLink,
    EXIT_CONFLICT,
    openControl,
    readBootstrap,
    readForgeKeys,
    takeForgeLock,
} from './forge-host.ts';

/**
 * `rpf forge [dir]`: the local agent workspace (.plans/rpf-forge-design.md). Starts one server on 127.0.0.1 that
 * serves the prebuilt Forge app (assets/forge-app) and its API, behind a run key, and opens it in the browser.
 *
 * The server is a separate prebuilt module (assets/forge-app/server.mjs, with Hono, tRPC and the AI SDK bundled in),
 * loaded only by this command so other commands start as fast as before. It gets the few forge-core functions it
 * needs from here (makeForgeCore), so there is one copy of forge-core in the process.
 */

type Run = (fn: (ctx: Ctx) => Promise<void> | void) => (...a: any[]) => Promise<void>;

/**
 * The functions the Forge server uses from forge-core (see packages/forge-app/src/server/core.ts).
 */
export function makeForgeCore() {
    const home = rpforgeHome();
    let store: CredentialStore | null = null;
    try {
        store = new CredentialStore();
    } catch {
        // The keyring can't be reached: Forge runs, and Settings says keys can't be saved.
        store = null;
    }
    const here = dirname(fileURLToPath(import.meta.url));
    const fromSource = basename(here) === 'commands';
    return {
        version: VERSION,
        home,
        secrets: store && {
            get: (entry: string) => ({ ...store!.secrets(entry) }) as Record<string, string>,
            set: (entry: string, secrets: Record<string, string>) => {
                if (Object.keys(secrets).length) store!.setSecrets(entry, secrets);
                else store!.removeProfile(entry);
            },
            describe: () => ({ file: store!.file, keySource: store!.keys.source }),
        },
        findWorkspace: (dir: string) => findWorkspace(dir),
        workspaceFacts: (dir: string) => {
            let m;
            try {
                m = readManifest(dir);
            } catch {
                return null;
            }
            if (!m) return null;
            const states = Object.values(m.instances);
            const first = states[0];
            return {
                portal: first?.portal?.slug,
                scope: first?.app?.scope,
                appName: first?.app?.name,
                appId: first?.app?.id,
                appLabel: first?.app ? appLabel(first.app) : undefined,
                updateSet: first?.updateSet?.name,
                instance: first?.url,
                instances: states.map((s) => s.url),
            };
        },
        findBrowser: () => findBrowser(),
        // Settings › Instances: the same profiles, store and sign-in as `rpf auth` (design §3.3).
        profiles: makeProfiles(),
        // About and updates: the CLI's update cache, registry check and installer command.
        update: makeUpdate(),
        // The new-project wizard: rpf init's and rpf pull's steps, answered from the browser (design §3.2).
        create: makeCreate(),
        // The workspace engine for Forge's buttons (status, check, the push dialog, resolve): the same functions and
        // result objects as `rpf status / check / push / resolve --json`, with the profile the workspace resolves to.
        workspace: {
            status: async (dir: string) => {
                const client = workspaceClient(dir);
                configureEngine(dirname(dir), dir);
                return engineStatus(client, { workspace: dir });
            },
            check: async (dir: string) => {
                const client = workspaceClient(dir);
                configureEngine(dirname(dir), dir);
                return engineCheck(client, {
                    workspace: dir,
                    force: false,
                    tsc: false,
                    updateSet: true,
                    removeFiles: [],
                });
            },
            push: async (
                dir: string,
                args: { dryRun: boolean; planHash?: string; force?: boolean; onProgress?: (p: any) => void }
            ) => {
                const client = workspaceClient(dir);
                configureEngine(dirname(dir), dir);
                return enginePush(client, { workspace: dir, ...args });
            },
            diff: async (dir: string, keys: string[]) => {
                const client = workspaceClient(dir);
                configureEngine(dirname(dir), dir);
                return engineDiff(client, { workspace: dir, keys, against: 'auto' });
            },
            resolve: async (dir: string, keys: string[], action: string) => {
                const client = workspaceClient(dir);
                configureEngine(dirname(dir), dir);
                return resolveEntries(client, { workspace: dir, keys, action: action as ResolveAction });
            },
            behind: async (dir: string) => {
                const client = workspaceClient(dir);
                configureEngine(dirname(dir), dir);
                return engineBehind(client, { workspace: dir }) as Promise<Record<string, any>>;
            },
            git: async (dir: string) => gitSync(dir, { fetch: true }) as unknown as Record<string, any>,
            pull: async (dir: string, args: { check?: boolean; git?: boolean }) => {
                configureEngine(dirname(dir), dir);
                // A git pull never calls the instance, so it works without a profile.
                if (args.git) return enginePull(null as unknown as ForgeClient, { out: dir, git: true });
                const client = workspaceClient(dir);
                return enginePull(client, { ...pullTarget(dir), check: !!args.check });
            },
        },
        profileFor: (dir: string) => {
            try {
                return (
                    resolveConfig({ dir, profiles: readProfiles() }, { clientVersion: `rpforge/${VERSION}` }).profile ||
                    ''
                );
            } catch {
                return '';
            }
        },
        /**
         * The instance's own production verdict (React Portal's dev/status), for Forge's approvals: a production
         * write never runs without a card. null when it can't say (no profile, an older React Portal, offline).
         */
        instanceProduction: async (dir: string): Promise<boolean | null> => {
            try {
                const s: any = await workspaceClient(dir).get('/dev/status');
                const p = s?.production;
                const v = p && typeof p === 'object' ? p.production : p;
                return typeof v === 'boolean' ? v : null;
            } catch {
                return null;
            }
        },
        startDevServer: async (
            dir: string,
            log: (line: string) => void,
            extra?: {
                frameAncestors?: string[];
                onBrowserWrite?: (w: BrowserWrite) => Promise<boolean | null>;
                onPhase?: (p: DevPhase) => void;
            }
        ) => {
            const r = resolveConfig({ dir, profiles: readProfiles() }, { clientVersion: `rpforge/${VERSION}` });
            const problem = configProblem(r.config);
            if (problem) {
                const e: any = new Error(problem);
                e.code = 'no_profile';
                throw e;
            }
            return startDevServer({
                dir,
                config: r.config,
                client: new ForgeClient(r.config),
                assetsDir: devHostAssets(),
                log,
                frameAncestors: extra?.frameAncestors,
                onBrowserWrite: extra?.onBrowserWrite,
                onPhase: extra?.onPhase,
            });
        },
        mcpCommand: () =>
            fromSource
                ? { command: process.execPath, args: ['run', resolve(here, '..', 'cli.ts'), 'mcp'] }
                : { command: process.execPath, args: [resolve(here, 'cli.mjs'), 'mcp'] },
        agentGuide: () => readGuide('react-portal/SKILL.md') || '',
        // The system prompt's layer 2: the same orientation as `rpf orient` / the MCP's `orientation`.
        orientation: (dir: string) => forgeOrientation(dir),
        // The plan checks' pattern and reference ids: the same function `rpf plan check` and plan_check_file use.
        planContext: async (dir: string) => {
            let client: ForgeClient | null = null;
            try {
                client = workspaceClient(dir);
            } catch {
                client = null;
            }
            const f = await planContext(dir, client);
            return { patternIds: f.patternIds, referenceIds: f.referenceIds };
        },
        // The References tab's Capture URL: the user's own capture, so it runs without an approval row.
        captureReference: async (dir: string, input: CaptureInput) => {
            let client: ForgeClient | null = null;
            if (input.instance) client = workspaceClient(dir);
            return { ...(await captureReference(dir, input, { client })) };
        },
        // The Compare tab: ref_compare in a page of Forge's own agent browser (attach), never the agent's page.
        compareReference: async (dir: string, input: CompareInput, o: { attach?: string }) => ({
            ...(await compareReference(dir, input, {
                browser: { attach: o.attach, headless: true, pageKey: 'forge-compare' },
            })),
        }),
        // The Build plan tab's reuse report.
        reuseReport: async (dir: string) => ({ ...(await reuseReport(dir)) }),
        // Preview annotations: the picked spot's screenshot, in a page of Forge's own agent browser (attach).
        annotationShot: async (dir: string, id: string, o: { attach?: string }) => {
            const r = await takeAnnotationShot(dir, id, {
                browser: { attach: o.attach, headless: true, pageKey: 'forge-annotate' },
            });
            return r ? { ...r, annotation: { ...r.annotation } } : null;
        },
        skillsDir: () => {
            // The same folder `rpf skills` installs from; a broken install just means no rpf skills in the `$` menu.
            try {
                return bundledSkillsDir();
            } catch {
                return undefined;
            }
        },
    };
}

/** Orientations per project folder, reused for a few minutes (each BYOK run asks; the instance rarely changes). */
const orientations = new Map<string, { at: number; text: Promise<string> }>();
const ORIENTATION_MS = 5 * 60 * 1000;

/**
 * The orientation text for a project folder (surface 'forge': no volatile facts, so the prompt prefix stays
 * cacheable). Without a matching profile it is built offline (the instance block says so).
 * @param dir the project folder
 * @returns the Markdown ('' when it can't be built at all)
 */
function forgeOrientation(dir: string): Promise<string> {
    const hit = orientations.get(dir);
    if (hit && Date.now() - hit.at < ORIENTATION_MS) return hit.text;
    const text = (async () => {
        let client: ForgeClient | null = null;
        try {
            client = workspaceClient(dir);
        } catch {
            client = null;
        }
        return renderOrientation(await orient({ rpfVersion: VERSION, dir, client, surface: 'forge' }));
    })().catch(() => '');
    orientations.set(dir, { at: Date.now(), text });
    return text;
}

/**
 * A Forge API client for a workspace, with the profile its instance resolves to.
 * @throws with `code: 'no_profile'` when no profile matches
 */
/**
 * The re-pull's arguments for an existing workspace: its folder, and for a portal workspace the portal it tracks on
 * the profile's instance (a component workspace is re-pulled from its manifest alone).
 * @param dir the workspace folder
 */
function pullTarget(dir: string): { out: string; portal?: string } {
    const m = readManifest(dir);
    if (!m) throw new Error(`${dir} is not a workspace (no forge.workspace.json)`);
    if (isComponentManifest(m)) return { out: dir };
    const r = resolveConfig({ dir, profiles: readProfiles() }, { clientVersion: `rpforge/${VERSION}` });
    const inst = m.instances[instanceKey(r.config.instance)] || Object.values(m.instances)[0];
    if (!inst) throw new Error(`${dir} tracks no instance: pull it first`);
    return { out: dir, portal: inst.portal.id };
}

function workspaceClient(dir: string): ForgeClient {
    const r = resolveConfig({ dir, profiles: readProfiles() }, { clientVersion: `rpforge/${VERSION}` });
    const problem = configProblem(r.config);
    if (problem) {
        const e: any = new Error(problem);
        e.code = 'no_profile';
        throw e;
    }
    return new ForgeClient(r.config);
}

/** Opens a URL in the default browser. */
function openBrowser(url: string): void {
    const cmd = process.platform === 'win32' ? 'cmd' : process.platform === 'darwin' ? 'open' : 'xdg-open';
    const args = process.platform === 'win32' ? ['/c', 'start', '""', url.replace(/&/g, '^&')] : [url];
    // visible-window: opens the user's browser.
    spawn(cmd, args, { stdio: 'ignore', detached: true }).unref();
}

/** `rpf forge`'s options (the bootstrap fd is the desktop app's, hidden from help). */
interface ForgeOpts {
    port?: string;
    open?: boolean;
    newKey?: boolean;
    bootstrapFd?: string;
}

/**
 * `rpf forge`, in both hosts (.plans/forge-desktop.md D1): in a terminal it serves Forge for a browser tab; with
 * `--bootstrap-fd` the Forge desktop app runs this same startup as its server child and talks to it over fds 3 and 4
 * (forge-host.ts). Either way only one Forge runs per rpf home: when one already does, this hands off to it.
 * @param ctx the command context
 * @param dir the folder argument
 * @param o the options
 */
async function forge(ctx: Ctx, dir: string | undefined, o: ForgeOpts) {
    // The desktop app's settings come first: everything below depends on them. Closing the pipe later means "stop".
    let stopRequested = false;
    let stop: () => Promise<void> = async () => {
        stopRequested = true;
    };
    const boot = o.bootstrapFd
        ? await readBootstrap(parseInt(o.bootstrapFd, 10), () => void stop()).catch((e) => {
              throw new CliError(EXIT.failed, 'bad_bootstrap', (e as Error).message);
          })
        : null;
    const control = boot ? openControl(boot.controlFd) : null;
    if (boot) {
        // The app reads stdout and stderr: once it is gone a log line would fail with EPIPE, and an unhandled stream
        // error would end this process in the middle of its stop (children left running, the lock left behind).
        process.stdout.on('error', () => {});
        process.stderr.on('error', () => {});
        // The bootstrap pipe closing is how the app says stop, and also what a crashed app leaves. As the reference
        // app's launcher watch, check the app itself too, in case the pipe's other end lives on in another process.
        watchLauncher(process.ppid, () => void stop());
    }
    const kind = boot ? 'desktop' : 'browser';
    // The add-on (@quixomatic/rpf-forge): offered for install when missing (the desktop app sets RPF_FORGE_DIR).
    // After an update the helper starts Forge again with no terminal: install the add-on without asking (0.3.x → 1.x).
    const a = await requireForge(ctx.interactive && !boot, relaunchedAfterUpdate(rpforgeHome()));
    if (!existsSync(a.server) || !existsSync(join(a.appDir, 'index.html')))
        throw new CliError(
            EXIT.failed,
            'forge_app_missing',
            a.fromSource
                ? `The Forge app is not built: run \`pnpm run build\` in ${a.dir}`
                : `The Forge add-on in ${a.dir} is incomplete: reinstall @quixomatic/rpf-forge`
        );
    const target = boot?.open || dir || ctx.opts.dir;
    const open = target ? resolve(target) : findWorkspace(process.cwd()) || undefined;
    const home = rpforgeHome();

    // One Forge per rpf home: chats and the edit ledger aren't safe for two writers.
    const lock = await takeForgeLock(home, kind, VERSION);
    if (!lock.acquired) {
        if (control) {
            // The app decides what happens (its hand-off dialog); this server never starts.
            control.send({ type: 'conflict', holder: lock.holder });
            await control.close();
            process.exit(EXIT_CONFLICT);
        }
        await handOff(ctx, home, lock.holder, open, o.open !== false);
        return;
    }

    const mod = await import(pathToFileURL(a.server).href);
    const core = makeForgeCore();
    if (boot) {
        // The app brings its own rpf and updates itself (forge-desktop updates/, D5: the page's update button and
        // Settings › About talk to the app); the npm install's update flow doesn't apply here.
        const npm = core.update;
        const why = 'The Forge app updates itself with its bundled rpf (Settings › About)';
        core.update = {
            ...npm,
            state: () => ({ ...npm.state(), disabled: why }),
            check: async () => ({ ...npm.state(), disabled: why }),
        };
    } else {
        // The update button (forge-app/src/server/updater.ts), like the reference app's quitAndInstall: a detached
        // helper gets the job and this process exits, because on Windows npm can't replace the native modules it has
        // open. The helper installs, then starts `rpf forge` again on the same port with the same run key (kept in
        // the rpf home), so open tabs reconnect; it runs in the background from then on, its output in the update
        // folder.
        core.update.quitAndInstall = async () => {
            const entry = process.argv[1] || '';
            if (!entry || !existsSync(entry))
                throw new Error(`Couldn't find rpf's entry script (${entry || 'unknown'}).`);
            const port = parseInt(new URL(server.url).port, 10);
            const next = relaunchCommand(process.execPath, process.execArgv, process.argv, port);
            const { job, helperPid } = startUpdate({
                waitPid: process.pid,
                relaunch: { ...next, cwd: process.cwd(), port },
            });
            // Forge's close ends every process it started; the helper is the one meant to outlive it (an add-on
            // older than this rpf has no spare(), and reaps nothing either).
            server.spare?.(helperPid);
            ctx.out.info(
                `[rpf forge] Updating to rpf ${job.target}: Forge stops now, installs, and starts again in the background on port ${port}.`
            );
            ctx.out.info(`[rpf forge] Progress: ${job.files.log}`);
            ctx.out.info(`[rpf forge] Forge's output after the restart: ${job.files.forgeLog}`);
            // A moment first, so the request that asked for the update gets its answer.
            setTimeout(() => void stop(), QUIT_DELAY_MS);
            return { id: job.id, target: job.target, log: job.files.log };
        };
    }
    const host = control
        ? {
              kind: 'desktop' as const,
              appVersion: boot?.appVersion,
              // The app ships the Agent SDK without its bundled Claude Code builds: connections run the user's own.
              claudeBinary: 'claude',
              focus: (path: string) => control.send({ type: 'focus', path }),
          }
        : // The desktop app taking over asks a browser-mode Forge to stop (forge-app/src/server/host.ts).
          { kind: 'browser' as const, quit: () => void stop() };
    let server: any;
    try {
        server = await mod.startForge({
            core,
            appDir: a.appDir,
            open,
            port: boot?.port ?? (o.port ? parseInt(o.port, 10) : undefined),
            newKey: !!o.newKey,
            // The replay model is for building Forge itself; never on in an installed rpf.
            devMock: a.fromSource && process.env.FORGE_DEV_MOCK === '1',
            log: (s: string) => ctx.out.info(`[rpf forge] ${s}`),
            host,
        });
    } catch (e) {
        lock.release();
        throw e;
    }
    const port = parseInt(new URL(server.url).port, 10);
    lock.setPort(port);
    /** Ctrl+C / SIGTERM / the app closing the bootstrap pipe / a hand-off quit: closes the server, then exits. */
    stop = async () => {
        stop = async () => {};
        // Every close step has its own deadline, but nothing may keep this process (and the lock) alive past this one:
        // after a crashed app nobody else would end it. Exiting still takes the children libuv started with it.
        setTimeout(() => {
            lock.release();
            process.exit(1);
        }, STOP_DEADLINE_MS).unref();
        await server.close();
        lock.release();
        await control?.close();
        process.exit(0);
    };
    if (control) {
        control.send({
            type: 'ready',
            url: server.url,
            port,
            pid: process.pid,
            path: server.projectId ? `/p/${server.projectId}` : '/',
            run: server.keys.run,
            csrf: server.keys.csrf,
        });
        ctx.out.info(`[rpf forge] serving the Forge app on ${server.url}`);
    } else if (ctx.opts.json)
        process.stdout.write(JSON.stringify({ url: server.url, enterUrl: server.enterUrl }) + '\n');
    else {
        ctx.out.info('');
        ctx.out.info(`  rpf forge: ${server.enterUrl}`);
        ctx.out.info('  This link opens Forge on this machine only. Ctrl+C to stop.');
    }
    if (!control && o.open !== false) openBrowser(server.enterUrl);
    runState.keepRunning = true;
    // Recorded while it runs, so `rpf update` can warn that it holds this install's files, or ask it to update itself
    // (never the app's server: the app updates itself).
    markRunningHere('forge', { port, handoff: !control });
    // An earlier update's leftover old copy (.rpf-*), if nothing holds it any more.
    if (!control) core.update.cleanup();
    process.once('SIGINT', () => void stop());
    process.once('SIGTERM', () => void stop());
    // The app closed the pipe while the server was still starting.
    if (stopRequested) await stop();
}

/**
 * The second Forge's side of the hand-off: opens the project in the Forge that runs, and brings it forward (the
 * desktop app focuses its window; for a browser-mode Forge this opens a tab with its enter link).
 * @param ctx the command context
 * @param home the rpf home
 * @param holder the running Forge's lock record
 * @param open the folder to open there, if any
 * @param openTab whether to open a browser tab when the holder can't focus itself (false with --no-open)
 */
async function handOff(
    ctx: Ctx,
    home: string,
    holder: ForgeLock,
    open: string | undefined,
    openTab: boolean
): Promise<void> {
    if (!holder.port)
        throw new CliError(
            EXIT.failed,
            'forge_starting',
            `Forge is already starting: ${describeHolder(holder)}. Try again in a moment.`
        );
    let r;
    try {
        r = await askHandoff(home, holder.port, { open, focus: true });
    } catch (e) {
        throw new CliError(
            EXIT.failed,
            'forge_handoff_failed',
            `Forge is already running: ${describeHolder(holder)}, but it didn't take the hand-off (${(e as Error).message}).`
        );
    }
    const link = enterLink(readForgeKeys(home, holder.port), r.path);
    if (ctx.opts.json)
        process.stdout.write(
            JSON.stringify({
                handedOff: true,
                host: r.host,
                pid: r.pid,
                url: `http://127.0.0.1:${holder.port}`,
                projectId: r.projectId,
                focused: r.focused,
            }) + '\n'
        );
    else {
        ctx.out.info(
            `Forge is already running: ${describeHolder(holder)}. One Forge runs per rpf home, so this hands off to it.`
        );
        if (open) ctx.out.info(`Opened ${open} there.`);
        if (!r.focused) ctx.out.info(`  ${link}`);
    }
    if (!r.focused && openTab) openBrowser(link);
}

/** After the update answer is sent, Forge waits this long before it closes and exits. */
const QUIT_DELAY_MS = 300;

/** The longest a stop may take before the process exits anyway (the close steps' deadlines add up to about 20 s). */
const STOP_DEADLINE_MS = 25_000;

/** How often a desktop server checks that the app that started it still runs. */
const LAUNCHER_POLL_MS = 2000;

/**
 * Calls `onGone` once when the launcher (the desktop app) is no longer running, after the reference app's launcher
 * watch. The reference app compares the parent pid, which Windows keeps after the parent exits; this asks whether that
 * pid still runs instead, which works everywhere (a pid reused within the poll interval only delays it to the
 * bootstrap pipe's close).
 * @param launcher the launcher's pid (process.ppid at start)
 * @param onGone called once
 * @param isAlive the liveness check (tests)
 * @returns a function that stops watching
 */
export function watchLauncher(
    launcher: number,
    onGone: () => void,
    isAlive: (pid: number) => boolean = alive
): () => void {
    if (!launcher || launcher <= 1) return () => {};
    const timer = setInterval(() => {
        if (isAlive(launcher)) return;
        clearInterval(timer);
        onGone();
    }, LAUNCHER_POLL_MS);
    // The server keeps the process alive while it runs; the watch never should on its own.
    timer.unref();
    return () => clearInterval(timer);
}

/**
 * The command that starts this same `rpf forge` again after an update: the same runtime and arguments (the entry
 * script path now holds the installed version), without opening another browser tab (the open one reconnects),
 * without --new-key (a new key would lock that tab out), and pinned to the port it runs on now.
 * @param execPath the runtime (process.execPath)
 * @param execArgv the runtime's own flags (process.execArgv)
 * @param argv the full argv (process.argv: runtime, entry script, then rpf's arguments)
 * @param port the port to keep (omitted: whatever the arguments say)
 * @returns the command and its arguments
 */
export function relaunchCommand(
    execPath: string,
    execArgv: string[],
    argv: string[],
    port?: number
): { cmd: string; args: string[] } {
    const rest: string[] = [];
    const args = argv.slice(1);
    for (let i = 0; i < args.length; i++) {
        const a = args[i]!;
        if (a === '--new-key') continue;
        if (port && a === '--port') {
            i++;
            continue;
        }
        if (port && a.startsWith('--port=')) continue;
        rest.push(a);
    }
    if (!rest.includes('--no-open')) rest.push('--no-open');
    if (port) rest.push('--port', String(port));
    return { cmd: execPath, args: [...execArgv, ...rest] };
}

export function registerForge(program: Command, run: Run): void {
    const cmd = program
        .command('forge [dir]')
        .description('Open Forge, the local agent workspace for React Portal projects, in your browser')
        .option('--port <n>', 'listen on this port (default: the last one used, else a free one)')
        .option('--no-open', 'print the link instead of opening the browser')
        .option('--new-key', 'rotate the local run key (browsers that entered before must use the new link)')
        // The Forge desktop app's launch (forge-host.ts): settings on this fd, control messages on the next one.
        .addOption(new Option('--bootstrap-fd <n>').hideHelp());
    cmd.action(run((ctx) => forge(ctx, cmd.args[0], cmd.opts())));
}
