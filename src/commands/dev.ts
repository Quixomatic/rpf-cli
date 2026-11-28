import { isComponentWorkspace } from '@quixomatic/forge-core/dev/stage.ts';
import { existsSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import type { Command } from 'commander';
import { ForgeClient } from '@quixomatic/forge-core/client.ts';
import { findWorkspace } from '@quixomatic/forge-core/profiles/profiles.ts';
import { startDevServer } from '@quixomatic/forge-core/dev/server.ts';
import { CliError, EXIT, usage } from '../out.ts';
import { resolveFor, runState, type Ctx } from '../context.ts';
import { markRunningHere } from './update.ts';

/**
 * `rpf dev`: a local preview of the workspace's portal (.plans/rpf-dev-and-forge.md). The clean-room dev host runs
 * on 127.0.0.1 with the portal structure from portal.mjs, components compiled locally, library components fetched
 * from the instance, and data proxied through a session minted from the profile. Saving a file updates the page.
 *
 * The printed link carries the run's secret key (it sets a SameSite=Strict cookie); only this machine can use it.
 * With --json one line `{ "url", "enterUrl" }` goes to stdout for agents (Playwright opens enterUrl).
 */

type Run = (fn: (ctx: Ctx) => Promise<void> | void) => (...a: any[]) => Promise<void>;

/** The dev host's built assets: the package's assets/dev-host, else the repo's packages/dev-host/dist (source runs). */
export function assetsDir(): string {
    const here = dirname(fileURLToPath(import.meta.url));
    // From source (src/commands in the repo), the dev host's own fresh build wins over a copy left in rpforge/assets
    // by a CLI build. The bundle (dist/cli.mjs) only ever uses its own assets: three levels up from an installed
    // package is the global node_modules, where a package that happens to be named dev-host must never be served.
    const fromSource = basename(here) === 'commands';
    const candidates = fromSource
        ? [resolve(here, '..', '..', '..', 'dev-host', 'dist'), join(here, '..', '..', 'assets', 'dev-host')]
        : [join(here, '..', 'assets', 'dev-host')];
    for (const c of candidates) if (existsSync(join(c, 'boot.js'))) return c;
    throw new CliError(
        EXIT.failed,
        'dev_host_missing',
        fromSource
            ? 'The dev host assets are missing: build packages/dev-host (bun run build there)'
            : 'The dev host assets are missing from this install: reinstall rpf'
    );
}

/** Opens a URL in the default browser. */
function openBrowser(url: string): void {
    const cmd = process.platform === 'win32' ? 'cmd' : process.platform === 'darwin' ? 'open' : 'xdg-open';
    const args = process.platform === 'win32' ? ['/c', 'start', '""', url.replace(/&/g, '^&')] : [url];
    spawn(cmd, args, { stdio: 'ignore', detached: true }).unref();
}

async function dev(ctx: Ctx, o: { port?: string; open?: boolean; newKey?: boolean }): Promise<void> {
    const ws = findWorkspace(ctx.opts.dir ? resolve(ctx.opts.dir) : process.cwd());
    if (!ws)
        throw usage('No workspace here: cd into one (a folder with forge.workspace.json and portal.mjs) or pass --dir');
    // A component workspace has no portal.mjs: rpf dev opens its component stage instead.
    if (!existsSync(join(ws, 'portal.mjs')) && !isComponentWorkspace(ws))
        throw usage(`${ws} has no portal.mjs and no components`);
    const r = resolveFor({ ...ctx, opts: { ...ctx.opts, dir: ws } });
    const client = new ForgeClient(r.config);
    const log = (s: string) => ctx.out.info(`[rpf dev] ${s}`);
    const server = await startDevServer({
        dir: ws,
        config: r.config,
        client,
        assetsDir: assetsDir(),
        port: o.port ? parseInt(o.port, 10) : undefined,
        newKey: !!o.newKey,
        log,
    });
    if (ctx.opts.json) process.stdout.write(JSON.stringify({ url: server.url, enterUrl: server.enterUrl }) + '\n');
    else {
        ctx.out.info('');
        ctx.out.info(`  Local preview (this machine only): ${server.enterUrl}`);
        ctx.out.info('  Ctrl+C to stop.');
    }
    if (o.open) openBrowser(server.enterUrl);
    runState.keepRunning = true;
    // Recorded while it runs, so `rpf update` can warn that it holds this install's files.
    markRunningHere('dev');
    const stop = async () => {
        log('stopping');
        await server.close();
        process.exit(0);
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
}

export function registerDev(program: Command, run: Run): void {
    program
        .command('dev')
        .description(
            'Preview the workspace portal locally with live instance data (in a component workspace: the component stage); saving a file updates the page'
        )
        .option('--port <n>', 'listen on this port (default: a random free port)')
        .option('--open', 'open the preview in the default browser')
        .option('--new-key', 'rotate the local run key (browsers that entered before must use the new link)')
        .action(run((ctx) => dev(ctx, ctx.opts as any)));
}
