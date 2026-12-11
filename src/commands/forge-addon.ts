import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as p from '@clack/prompts';
import { installCommand } from '@quixomatic/rpf-core/update/update-check.ts';
import { readResult } from '@quixomatic/rpf-core/update/update-job.ts';
import { CliError, EXIT } from '../out.ts';
import { VERSION } from '../version.ts';
import { currentInstaller } from './update.ts';

/**
 * `rpf forge` is an opt-in add-on: the Forge server and app ship in @quixomatic/rpf-forge, installed next to rpf
 * (`npm i -g @quixomatic/rpf-forge`). The CLI, `rpf mcp` and `rpf dev` never load it.
 */

/** The npm name of the Forge add-on. */
export const FORGE_PACKAGE = '@quixomatic/rpf-forge';

/**
 * The levels of the host interface this rpf hands the Forge server (makeForgeCore in forge.ts). Bumped when that
 * interface changes shape; rpf-forge's package.json declares the level it was built for (`rpf.forgeHostApi`).
 */
export const FORGE_HOST_API = { min: 1, max: 1 } as const;

/** Where the Forge server and its client build are. */
export interface ForgeAssets {
    /** The server module (dist/server.mjs, or src/server/index.ts in a source run). */
    server: string;
    /** The client build (dist/app). */
    appDir: string;
    /** A source run (bun, from a checkout) using the linked rpf-forge sources. */
    fromSource: boolean;
    /** The add-on's folder and version. */
    dir: string;
    version: string;
}

/**
 * The installed rpf-forge folder: RPF_FORGE_DIR (the desktop app, tests), else node resolution from rpf itself (a
 * global install puts both packages in the same node_modules), else the `rpf-forge` folder next to rpf's own (the
 * TurboForge workspace, where the repos sit side by side and rpf doesn't depend on the add-on).
 * @returns the folder, or '' when the add-on isn't installed
 */
export function forgeDir(): string {
    if (process.env.RPF_FORGE_DIR) return resolve(process.env.RPF_FORGE_DIR);
    try {
        return dirname(fileURLToPath(import.meta.resolve(`${FORGE_PACKAGE}/package.json`)));
    } catch {
        // Not resolvable: try the workspace sibling below.
    }
    // rpf's package root: two levels up from src/commands (source runs) or one up from dist/ (the bundle).
    const here = dirname(fileURLToPath(import.meta.url));
    const root = basename(here) === 'commands' ? resolve(here, '..', '..') : resolve(here, '..');
    const sibling = resolve(root, '..', 'rpf-forge');
    return existsSync(join(sibling, 'package.json')) ? sibling : '';
}

/**
 * The add-on's assets, when it is installed and speaks a host interface level this rpf supports.
 * @returns the assets, or null when the add-on isn't installed
 * @throws CliError when the installed add-on is incompatible
 */
export function findForge(): ForgeAssets | null {
    const dir = forgeDir();
    if (!dir || !existsSync(join(dir, 'package.json'))) return null;
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    const level = Number(pkg.rpf && pkg.rpf.forgeHostApi);
    if (!(level >= FORGE_HOST_API.min && level <= FORGE_HOST_API.max)) {
        const update = level > FORGE_HOST_API.max ? 'rpf (npm i -g @quixomatic/rpf)' : `the add-on (${installText()})`;
        throw new CliError(
            EXIT.failed,
            'forge_incompatible',
            `${FORGE_PACKAGE} ${pkg.version} speaks Forge host level ${level || '?'}; this rpf ${VERSION} speaks ` +
                `${FORGE_HOST_API.min}–${FORGE_HOST_API.max}. Update ${update}.`
        );
    }
    // From source (src/commands in a checkout, run with bun): the add-on's server TypeScript and its own client build.
    const fromSource =
        basename(dirname(fileURLToPath(import.meta.url))) === 'commands' &&
        existsSync(join(dir, 'src', 'server', 'index.ts'));
    return {
        server: fromSource ? join(dir, 'src', 'server', 'index.ts') : join(dir, 'dist', 'server.mjs'),
        appDir: join(dir, 'dist', 'app'),
        fromSource,
        dir,
        version: String(pkg.version || ''),
    };
}

/**
 * The install command for the add-on at this rpf's version (the public packages release in lockstep).
 * RPF_FORGE_INSTALL_SPEC (a tarball path or exact version) replaces the target, to test the install locally without
 * publishing, as RPF_UPDATE_SPEC does for updates.
 * @returns the command, with the installer rpf itself came from
 */
function install(): { cmd: string; args: string[]; text: string } {
    const target = process.env.RPF_FORGE_INSTALL_SPEC?.trim() || `${FORGE_PACKAGE}@${VERSION}`;
    return installCommand(currentInstaller(), target);
}

/** The install command as text (npm's when the installer is unknown). */
function installText(): string {
    return install().text;
}

/**
 * Whether this `rpf forge` is the update helper's relaunch: the helper records phase "relaunching" (with a successful
 * install) in <home>/update/result.json right before it starts Forge again. This is how an rpf 0.3.x update reaches
 * 1.0: the old helper installs only @quixomatic/rpf, then starts the new `rpf forge`, which finds no add-on.
 * @param home the rpf home
 * @returns true when Forge is being started again after an update
 */
export function relaunchedAfterUpdate(home: string): boolean {
    const r = readResult(home);
    return !!r && r.phase === 'relaunching' && r.ok;
}

/**
 * The add-on's assets. When it isn't installed: installs it without asking when `auto` (the relaunch after an update,
 * where Forge must come back by itself, or RPF_FORGE_AUTO_INSTALL=1), offers to install it when prompts are allowed,
 * else fails with the command.
 * @param interactive whether prompts are allowed (a TTY, no --json, not CI)
 * @param auto install without a prompt
 * @returns the assets
 */
export async function requireForge(interactive: boolean, auto = false): Promise<ForgeAssets> {
    const found = findForge();
    if (found) return found;
    const cmd = install();
    const why = `Forge is an add-on to rpf: ${FORGE_PACKAGE} isn't installed.`;
    if (auto || process.env.RPF_FORGE_AUTO_INSTALL === '1')
        process.stderr.write(`[rpf forge] ${why} Installing it: ${cmd.text}\n`);
    else if (!interactive) throw new CliError(EXIT.failed, 'forge_not_installed', `${why} Install it: ${cmd.text}`);
    else {
        const yes = await p.confirm({ message: `${why} Install it now (${cmd.text})?`, initialValue: true });
        if (p.isCancel(yes) || !yes)
            throw new CliError(EXIT.failed, 'forge_not_installed', `Install it with: ${cmd.text}`);
    }
    // stdout carries Forge's own JSON (--json, the desktop's fds), so the installer's output goes to stderr.
    const r = spawnSync(cmd.cmd, cmd.args, {
        stdio: ['ignore', process.stderr, process.stderr],
        shell: process.platform === 'win32',
        windowsHide: true,
    });
    const after = r.status === 0 ? findForge() : null;
    if (!after)
        throw new CliError(
            EXIT.failed,
            'forge_install_failed',
            `Installing ${FORGE_PACKAGE} didn't work${r.status ? ` (exit ${r.status})` : ''}. Run: ${cmd.text}`
        );
    return after;
}
