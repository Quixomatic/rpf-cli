import { spawn, spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import type { Command } from 'commander';
import { rpforgeHome } from '@quixomatic/forge-core/profiles/store.ts';
import { readProfiles } from '@quixomatic/forge-core/profiles/profiles.ts';
import {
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
    type Installer,
} from '@quixomatic/forge-core/update/update-check.ts';
import { stopEsbuild } from '@quixomatic/forge-core/dev/compile.ts';
import { CliError, EXIT } from '../out.ts';
import type { Ctx, GlobalOptions } from '../context.ts';
import { VERSION } from '../version.ts';

/**
 * `rpf update` / `rpf update --check`, and the background update notice every other command shows
 * (.plans/rpf-dev-and-forge.md §11). The registry is only asked once a day (cached in ~/.rpforge/update-check.json);
 * the notice reads the cache, so a command never waits on the network for it.
 */

type Run = (fn: (ctx: Ctx) => Promise<void> | void) => (...a: any[]) => Promise<void>;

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
 * Records this long-running command (forge, dev, mcp) in the rpf home until it exits, so an update can say what still
 * holds the install's files.
 * @param command the command name
 */
export function markRunningHere(command: string): void {
    markRunning(rpforgeHome(), command, installRoot(process.argv[1] || ''));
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
 * Settings › About and updates in Forge: the same cache, registry check and install command as `rpf update`.
 * @param fetchImpl fetch (injected for tests)
 * @returns the injected update API (forge-app/src/server/core.ts UpdateApi)
 */
export function makeUpdate(fetchImpl: typeof fetch = fetch) {
    const home = rpforgeHome();
    /** Why checks are off ('' when on); the terminal-only reasons (tty, json) don't apply to a button press. */
    const disabled = () => {
        const on = (v: string | undefined) => !!v && v !== '0' && v.toLowerCase() !== 'false';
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
            command: installer === 'unknown' ? '' : installCommand(installer).text,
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
         * Before installing from Forge: stops this process's esbuild service (Windows can't replace a running
         * esbuild.exe) and names the other rpf processes still running from this install.
         * @returns lines for the install log
         */
        prepare: async (): Promise<string[]> => {
            await stopEsbuild();
            const warning = runningWarning(listRunning(home, installRoot(process.argv[1] || '')), process.platform);
            return warning ? [warning] : [];
        },
        /** After an install, and when Forge starts: removes npm's leftover `.rpf-*` folders (see sweepIfIdle). */
        cleanup: () => sweepIfIdle(),
        /** Set by `rpf forge` once its server runs (forge.ts): stops it and starts the installed version. */
        relaunch: undefined as undefined | (() => Promise<void>),
        /** Runs the detected installer's command (fixed strings, never user input), streaming its output. */
        run: (onLine: (line: string) => void) =>
            new Promise<{ code: number }>((done) => {
                const installer = currentInstaller();
                if (installer === 'unknown') {
                    onLine("Couldn't tell how rpf was installed, so Forge can't update it. Update it in a terminal.");
                    return done({ code: 1 });
                }
                const cmd = installCommand(installer);
                onLine(`$ ${cmd.text}`);
                // shell: true so Windows finds npm.cmd / pnpm.cmd.
                const child = spawn(cmd.cmd, cmd.args, { shell: true, windowsHide: true });
                const pipe = (b: Buffer) =>
                    String(b)
                        .split(/\r?\n/)
                        .filter(Boolean)
                        .forEach((l) => onLine(l));
                child.stdout.on('data', pipe);
                child.stderr.on('data', pipe);
                child.on('error', (e) => {
                    onLine(String(e.message || e));
                    done({ code: 1 });
                });
                child.on('close', (code) => done({ code: code ?? 1 }));
            }),
    };
}

/** `rpf update [--check]`. */
async function update(ctx: Ctx, o: { check?: boolean }): Promise<void> {
    const latest = await fetchLatest(fetch as any, 8000);
    if (!latest) throw new CliError(EXIT.failed, 'registry', 'Could not reach the npm registry to check for updates');
    try {
        writeCache(rpforgeHome(), { checkedAt: Date.now(), latest });
    } catch {
        // Cache is a convenience only.
    }
    const installer = currentInstaller();
    const cmd = installCommand(installer);
    const newer = isNewer(VERSION, latest);
    ctx.out.result('update', {
        current: VERSION,
        latest,
        updateAvailable: newer,
        installer,
        installCommand: cmd.text,
    });
    if (!newer) {
        ctx.out.line(`rpf ${VERSION} is the latest version.`);
        return;
    }
    ctx.out.line(`rpf ${latest} is available (you have ${VERSION}).`);
    if (o.check) {
        ctx.out.line(`Update with: ${cmd.text}`);
        return;
    }
    if (installer === 'unknown') {
        ctx.out.line(`Couldn't tell how rpf was installed. Update with: ${cmd.text}`);
        return;
    }
    const warning = runningWarning(listRunning(rpforgeHome(), installRoot(process.argv[1] || '')), process.platform);
    if (warning) ctx.out.info(ctx.out.c.yellow(`Warning: ${warning}`));
    ctx.out.info(`Running: ${cmd.text}`);
    // shell: true so Windows finds npm.cmd / pnpm.cmd; the arguments are fixed strings, never user input.
    const r = spawnSync(cmd.cmd, cmd.args, { stdio: ctx.opts.json ? 'ignore' : 'inherit', shell: true });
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
        .description('Update rpf to the latest version (detects npm / pnpm / bun / yarn); --check only reports')
        .option('--check', 'only check the registry and report')
        .action(run((ctx) => update(ctx, ctx.opts as any)));
}
