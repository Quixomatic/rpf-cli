import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import type { Command } from 'commander';
import { ForgeClient } from '@quixomatic/rpf-core/client.ts';
import { describeAuth, loadToken } from '@quixomatic/rpf-core/auth.ts';
import { checkForgeApi, FORGE_API } from '@quixomatic/rpf-core/compat.ts';
import { prettierVersion } from '@quixomatic/rpf-core/workspace/layout.ts';
import { instanceKey } from '@quixomatic/rpf-core/workspace/manifest.ts';
import { CredentialStore } from '@quixomatic/rpf-core/profiles/store.ts';
import { readProfiles, workspaceInstances, type Resolved } from '@quixomatic/rpf-core/profiles/profiles.ts';
import { EXIT, errorJson, exitCodeOf } from '#src/out.ts';
import { resolveFor, type Ctx } from '#src/context.ts';
import { VERSION } from '#src/version.ts';
import { skillsHealth } from './skills.ts';
import { assetsDir } from './dev.ts';

/**
 * `rpforge doctor`: local and instance health, one line per check (ok / warn / fail, with the fix). Read-only: one
 * GET /status, which reports enabled, user, capabilities { author, design, publish }, instance, and the versions:
 * reactPortal (the app), forgeApi (the API level), globalHelpers (the helper's API version, null when missing). An
 * instance from before the handshake reports none of them: the level is "unknown" and the versions are warnings.
 *
 * Exit code: 0 when nothing failed; otherwise the first failure's class (3 sign-in, 4 kill switch off /
 * incompatible, 5 network), else 1.
 */

type Level = 'ok' | 'warn' | 'fail' | 'info';
interface Check {
    id: string;
    level: Level;
    message: string;
    fix?: string;
    exit?: number;
}

const PINNED_PRETTIER = '3.6.1';
/** Global Helpers versions Forge features need (.plans/rp-cli.md §4.6). */
const HELPERS_SWITCH = '1.3.0';
const HELPERS_IMAGES = '1.6.0';
const HELPERS_UPDATE_SETS = '1.7.0';

function cmpVersion(a: string, b: string): number {
    const pa = String(a)
        .split('.')
        .map((x) => parseInt(x, 10) || 0);
    const pb = String(b)
        .split('.')
        .map((x) => parseInt(x, 10) || 0);
    for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
    return 0;
}

export async function doctor(ctx: Ctx, o: { quick?: boolean }): Promise<void> {
    const checks: Check[] = [];
    const add = (c: Check) => {
        checks.push(c);
        if (!ctx.opts.json) {
            const k = ctx.out.c;
            const tag =
                c.level === 'ok'
                    ? k.green('ok  ')
                    : c.level === 'warn'
                      ? k.yellow('warn')
                      : c.level === 'fail'
                        ? k.red('fail')
                        : k.dim('info');
            ctx.out.line(`${tag}  ${c.message}${c.fix ? k.dim('  → ' + c.fix) : ''}`);
        }
    };

    /* ---- local ---- */
    const node = process.versions.node;
    add(
        parseInt(node, 10) >= 24
            ? {
                  id: 'node',
                  level: 'ok',
                  message: `Node ${node}${process.versions.bun ? ` (Bun ${process.versions.bun})` : ''}`,
              }
            : { id: 'node', level: 'fail', message: `Node ${node}`, fix: 'rpforge needs Node 24 or newer' }
    );
    add({
        id: 'rpforge',
        level: 'info',
        message: `rpforge ${VERSION}, Forge API levels ${FORGE_API.min}–${FORGE_API.max}`,
    });
    try {
        const v = await prettierVersion();
        add(
            v === PINNED_PRETTIER
                ? { id: 'prettier', level: 'ok', message: `Prettier ${v} (pinned)` }
                : {
                      id: 'prettier',
                      level: 'warn',
                      message: `Prettier ${v}, expected ${PINNED_PRETTIER}`,
                      fix: 'workspace hashes depend on the exact version: reinstall rpforge',
                  }
        );
    } catch (e) {
        add({
            id: 'prettier',
            level: 'fail',
            message: `Prettier not loadable: ${(e as Error).message}`,
            fix: 'reinstall rpforge',
        });
    }
    // rpf dev's toolchain: esbuild (a native binary per platform, the likeliest install problem), Tailwind's
    // compile() and the prebuilt dev host. A one-line transform proves the binary runs, not only that it resolves.
    try {
        const esbuild: any = await import('esbuild');
        await esbuild.transform('let a: number = 1', { loader: 'ts' });
        const tw: any = await import('tailwindcss');
        if (typeof tw.compile !== 'function') throw new Error('tailwindcss has no compile()');
        // The module exports no version; its package.json does (exported by the package).
        const twVersion = createRequire(import.meta.url)('tailwindcss/package.json').version;
        const dir = assetsDir();
        add({
            id: 'dev',
            level: 'ok',
            message: `rpf dev: esbuild ${esbuild.version}, Tailwind ${twVersion}, dev host at ${dir}`,
        });
    } catch (e) {
        add({
            id: 'dev',
            level: 'warn',
            message: `rpf dev can't run here: ${(e as Error).message}`,
            fix: 'reinstall rpf (esbuild ships a binary per platform; an install with --no-optional or a copied node_modules misses it)',
        });
    }
    const skills = skillsHealth(ctx.opts.dir);
    if (skills) add({ id: 'skills', ...skills });
    const git = spawnSync('git', ['--version'], { encoding: 'utf8', windowsHide: true });
    const version = /(\d+)\.(\d+)/.exec(String(git.stdout || ''));
    // rpf checks a project's git settings before it uses git there (rpf-core git.ts), which needs 2.26.
    const old = !!version && Number(version[1]) * 1000 + Number(version[2]) < 2026;
    add(
        git.status !== 0
            ? { id: 'git', level: 'warn', message: 'git not on PATH', fix: 'workspace merges (resolve merge) need git' }
            : old
              ? {
                    id: 'git',
                    level: 'warn',
                    message: String(git.stdout).trim(),
                    fix: "update git to 2.26 or later: rpf can't use this one in a project",
                }
              : { id: 'git', level: 'ok', message: String(git.stdout).trim() }
    );

    /* ---- profiles and the credential store ---- */
    const store = new CredentialStore();
    try {
        const n = Object.keys(readProfiles().profiles).length;
        if (store.exists()) {
            store.read();
            add({
                id: 'store',
                level: 'ok',
                message: `credential store readable (${store.keys.source} key, ${store.file})`,
            });
        } else
            add({ id: 'store', level: 'info', message: `no credential store yet (${n} profile${n === 1 ? '' : 's'})` });
    } catch (e) {
        add({ id: 'store', level: 'fail', message: (e as Error).message, exit: EXIT.auth });
    }

    let r: Resolved | null = null;
    try {
        r = resolveFor(ctx);
        add({
            id: 'profile',
            level: 'ok',
            message: `${r.profile ? `profile ${r.profile}` : `no profile (${r.mode})`} (${r.why}): ${r.config.instance}, ${describeAuth(r.config)}`,
        });
        if (r.config.auth.startsWith('oauth-')) {
            const t = loadToken(r.config);
            add(
                !t
                    ? {
                          id: 'token',
                          level: r.config.auth === 'oauth-code' ? 'fail' : 'info',
                          message: 'no cached token',
                          fix: r.config.auth === 'oauth-code' ? `rpforge auth login ${r.profile}` : undefined,
                          exit: EXIT.auth,
                      }
                    : t.expiresAt > Date.now()
                      ? {
                            id: 'token',
                            level: 'ok',
                            message: `token valid until ${new Date(t.expiresAt).toISOString()}${t.refreshToken ? ', refreshable' : ''}`,
                        }
                      : t.refreshToken
                        ? { id: 'token', level: 'ok', message: 'token expired; a refresh token is cached' }
                        : {
                              id: 'token',
                              level: 'fail',
                              message: 'token expired, no refresh token',
                              fix: `rpforge auth login ${r.profile}`,
                              exit: EXIT.auth,
                          }
            );
        }
    } catch (e) {
        add({
            id: 'profile',
            level: 'fail',
            message: errorJson(e).message,
            fix: 'rpforge auth add, or rpforge auth use <name>',
            exit: exitCodeOf(e),
        });
    }

    /* ---- workspace ---- */
    if (r && r.workspace) {
        const keys = workspaceInstances(r.workspace);
        const mine = instanceKey(r.config.instance);
        add(
            keys.includes(mine)
                ? { id: 'workspace', level: 'ok', message: `workspace ${r.workspace} tracks ${mine}` }
                : {
                      id: 'workspace',
                      level: 'warn',
                      message: `workspace ${r.workspace} tracks ${keys.join(', ') || 'no instance'}, not ${mine}`,
                      fix: 'pick the matching profile with --profile',
                  }
        );
    }

    /* ---- instance ---- */
    let status: any = null;
    if (r) {
        const client = new ForgeClient(r.config);
        try {
            status = await client.get('/status');
            if (!status.enabled) {
                add({
                    id: 'killswitch',
                    level: 'fail',
                    message: `Forge is disabled on this instance (${status.property || 'x_312987_portal.forge.mcp.enabled'} is not true)`,
                    fix: 'an admin sets the property to true',
                    exit: EXIT.incompatible,
                });
            } else {
                add({
                    id: 'instance',
                    level: 'ok',
                    message: `${r.config.instance} reachable; Forge enabled; runs as ${status.user}`,
                });
                const cap = status.capabilities || {};
                const has = ['author', 'design', 'publish'].filter((k) => cap[k]);
                add(
                    cap.author || cap.design
                        ? { id: 'roles', level: 'ok', message: `Studio capabilities: ${has.join(', ')}` }
                        : {
                              id: 'roles',
                              level: 'fail',
                              message: 'no Studio capability',
                              fix: 'the user needs a React Portal Studio role (developer, designer or publisher)',
                              exit: EXIT.failed,
                          }
                );
            }
        } catch (e) {
            add({ id: 'instance', level: 'fail', message: errorJson(e).message, exit: exitCodeOf(e) });
        }
        if (status && status.enabled) {
            const compat = checkForgeApi(status);
            add({
                id: 'forgeApi',
                level:
                    compat.state === 'ok'
                        ? 'ok'
                        : compat.state === 'unknown' || compat.state === 'too-new'
                          ? 'warn'
                          : 'fail',
                message: compat.message,
                exit: compat.state === 'too-old' ? EXIT.incompatible : undefined,
            });
            if (!o.quick) {
                add(
                    status.reactPortal
                        ? { id: 'reactPortal', level: 'ok', message: `React Portal ${status.reactPortal}` }
                        : {
                              id: 'reactPortal',
                              level: 'warn',
                              message: 'React Portal version not reported (an instance from before the handshake)',
                              fix: 'update React Portal on the instance',
                          }
                );
                const gh = status.globalHelpers ? String(status.globalHelpers) : '';
                if (!('globalHelpers' in status))
                    add({
                        id: 'globalHelpers',
                        level: 'warn',
                        message: 'Global Helpers version not reported (an instance from before the handshake)',
                    });
                else if (!gh)
                    add({
                        id: 'globalHelpers',
                        level: 'warn',
                        message: 'React Portal Global Helpers not installed',
                        fix: 'app switching, init and image writes need it',
                    });
                else if (cmpVersion(gh, HELPERS_SWITCH) < 0)
                    add({
                        id: 'globalHelpers',
                        level: 'warn',
                        message: `Global Helpers ${gh}: below ${HELPERS_SWITCH} (app switching, init)`,
                        fix: 'update the Global Helpers app',
                    });
                else if (cmpVersion(gh, HELPERS_IMAGES) < 0)
                    add({
                        id: 'globalHelpers',
                        level: 'warn',
                        message: `Global Helpers ${gh}: below ${HELPERS_IMAGES} (image writes)`,
                        fix: 'update the Global Helpers app',
                    });
                else if (cmpVersion(gh, HELPERS_UPDATE_SETS) < 0)
                    add({
                        id: 'globalHelpers',
                        level: 'warn',
                        message: `Global Helpers ${gh}: below ${HELPERS_UPDATE_SETS} (init can't create update sets)`,
                        fix: 'update the Global Helpers app',
                    });
                else add({ id: 'globalHelpers', level: 'ok', message: `Global Helpers ${gh}` });
            }
        }
    }

    const failed = checks.filter((c) => c.level === 'fail');
    const exit = failed.length ? failed.find((c) => c.exit && c.exit !== EXIT.failed)?.exit || EXIT.failed : EXIT.ok;
    ctx.out.result(
        'doctor',
        {
            profile: r ? r.profile || null : null,
            instance: r ? r.config.instance : null,
            checks,
            forge: status,
        },
        !failed.length
    );
    if (exit) process.exitCode = exit;
}

export function registerDoctor(
    program: Command,
    run: (fn: (ctx: Ctx) => Promise<void> | void) => (...a: any[]) => Promise<void>
): void {
    const cmd = program
        .command('doctor')
        .description(
            'Check Node, Prettier, git, the credential store, the profile, and the instance (kill switch, roles, versions, Forge API level)'
        )
        .option('--quick', 'skip the version checks');
    cmd.action(run((ctx) => doctor(ctx, cmd.opts())));
}
