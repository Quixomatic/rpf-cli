import { readProfiles, resolveConfig, type Resolved } from '@quixomatic/forge-core/profiles/profiles.ts';
import { configProblem } from '@quixomatic/forge-core/config.ts';
import { CliError, EXIT, Out } from './out.ts';
import { VERSION } from './version.ts';

/** The global flags every command takes (.plans/rp-cli.md §4.1). */
export interface GlobalOptions {
    profile?: string;
    instance?: string;
    kind?: string;
    dir?: string;
    json?: boolean;
    interactive?: boolean;
    yes?: boolean;
    dryRun?: boolean;
    quiet?: boolean;
    debug?: boolean;
    color?: boolean;
    store?: boolean;
}

export interface Ctx {
    opts: GlobalOptions;
    out: Out;
    /** Prompts are allowed: TTY in and out, not CI, no --no-interactive, no --json. */
    interactive: boolean;
}

export function makeCtx(opts: GlobalOptions): Ctx {
    const out = new Out({ json: !!opts.json, quiet: !!opts.quiet, color: opts.color !== false, debug: !!opts.debug });
    const interactive =
        opts.interactive !== false && !opts.json && !!process.stdin.isTTY && !!process.stdout.isTTY && !process.env.CI;
    return { opts, out, interactive };
}

/** The sign-in command named in errors, for this profile. */
export function loginCommand(profile: string): string {
    return `\`rpforge auth login${profile ? ' ' + profile : ''}\``;
}

/**
 * The configuration a command runs with: --profile / --instance / --kind, the environment, the workspace's
 * instance, then the default profile. Throws a usage error when nothing is configured, and the config's own
 * problem ("needs RP_PASSWORD") unless `allowProblem`.
 */
export function resolveFor(ctx: Ctx, profileName?: string, allowProblem = false): Resolved {
    const o = ctx.opts;
    const r = resolveConfig(
        {
            profile: profileName || o.profile,
            instance: o.instance,
            kind: o.kind,
            dir: o.dir,
            profiles: readProfiles(),
            noStore: o.store === false,
        },
        { clientVersion: `rpforge/${VERSION}` }
    );
    r.config.loginCommand = loginCommand(r.profile);
    if (o.dryRun) r.config.forceDryRun = true;
    const problem = configProblem(r.config);
    if (problem && !allowProblem)
        throw new CliError(
            EXIT.usage,
            'config',
            r.profile
                ? `Profile "${r.profile}": ${problem.replace(/\(see the README\)/, '(rpforge auth add)')}`
                : problem
        );
    return r;
}

/** Set by long-running commands (`mcp`) so the entry doesn't exit when the command returns. */
export const runState = { keepRunning: false };
