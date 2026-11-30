import { Command, CommanderError, Option } from 'commander';
import { makeCtx, type Ctx, type GlobalOptions } from './context.ts';
import { EXIT } from './out.ts';
import { VERSION } from './version.ts';
import { registerAuth } from './commands/auth.ts';
import { registerDoctor } from './commands/doctor.ts';
import { registerMcp } from './commands/mcp.ts';
import { registerWorkspace } from './commands/workspace.ts';
import { registerInit } from './commands/init.ts';
import { registerNew } from './commands/new.ts';
import { registerLookup } from './commands/lookup.ts';
import { registerSkills } from './commands/skills.ts';
import { registerSeed } from './commands/seed.ts';
import { afterCommand, registerUpdate } from './commands/update.ts';
import { registerDev } from './commands/dev.ts';
import { registerPreview } from './commands/preview.ts';
import { registerForge } from './commands/forge.ts';
import { registerKnowledge } from './commands/knowledge.ts';
import { registerDiscover } from './commands/discover.ts';
import { registerPlan } from './commands/plan.ts';
import { registerRefs } from './commands/refs.ts';
import { registerReuse } from './commands/reuse.ts';
import { registerAnnotations } from './commands/annotations.ts';

/** The command that ran (top-level name and flags), for the update notice after it. */
const lastRun: { opts: GlobalOptions | null; name: string } = { opts: null, name: '' };

/**
 * The rpforge command tree (commander). Global flags work before or after the command; every command runs through
 * `run`, which builds the context (output mode, interactivity) and turns errors into the fixed exit codes.
 */
export function buildProgram(): Command {
    const program = new Command('rpforge')
        .description(
            'React Portal from the terminal: init (a new draft portal and its workspace), local workspaces (pull, status, diff, resolve, check, push, rename, new component), seed (an app pack onto another instance), live lookups (components, docs, api, themes, portals), orient and examples (what an agent should know first), the built-in agent skills, profiles, sign-in, doctor, and the Forge MCP server'
        )
        .version(VERSION, '-v, --version')
        .option(
            '-p, --profile <name>',
            'the profile to use (else RPFORGE_PROFILE, the workspace’s instance, the default)'
        )
        .option('--instance <url>', 'one-off run against an instance without a profile (sign-in from RP_* env)')
        .addOption(new Option('--kind <kind>', 'one-off sign-in kind').hideHelp())
        .option(
            '--dir <folder>',
            'the workspace folder (default: the current folder and its parents); for a new pull, where it goes'
        )
        .option('--json', 'one JSON document on stdout; progress on stderr')
        .option('--no-interactive', 'never prompt: a missing answer is exit code 2')
        .option('-y, --yes', 'accept plans and confirmations')
        .option('--dry-run', 'every write becomes a dry run (FORGE_DRY_RUN)')
        .option('--no-store', 'keep OAuth tokens in memory for this run only')
        .option('-q, --quiet', 'no progress output')
        .option('--debug', 'stack traces on errors')
        .option('--no-color', 'plain output')
        .showHelpAfterError()
        .exitOverride();
    program.configureOutput({ writeErr: (s) => process.stderr.write(s) });

    const run =
        (fn: (ctx: Ctx) => Promise<void> | void) =>
        async (...args: any[]): Promise<void> => {
            const cmd: Command = args[args.length - 1];
            const opts = cmd.optsWithGlobals() as GlobalOptions;
            const ctx = makeCtx(opts);
            lastRun.opts = opts;
            lastRun.name = topName(cmd);
            try {
                await fn(ctx);
            } catch (e) {
                process.exitCode = ctx.out.error(cmd.name() === 'rpforge' ? '' : commandPath(cmd), e);
            }
        };

    registerAuth(program, run);
    registerInit(program, run);
    registerWorkspace(program, run);
    registerSeed(program, run);
    registerNew(program, run);
    registerLookup(program, run);
    registerKnowledge(program, run);
    registerDiscover(program, run);
    registerPlan(program, run);
    registerRefs(program, run);
    registerReuse(program, run);
    registerAnnotations(program, run);
    registerSkills(program, run);
    registerDoctor(program, run);
    registerMcp(program, run);
    registerUpdate(program, run);
    registerDev(program, run);
    registerPreview(program, run);
    registerForge(program, run);
    // Every subcommand reports usage errors the same way and exits through main().
    for (const c of allCommands(program)) c.exitOverride().showHelpAfterError();
    return program;
}

function allCommands(c: Command): Command[] {
    return c.commands.flatMap((x) => [x, ...allCommands(x)]);
}

/** The top-level command a (sub)command belongs to (`workspace pull` → `workspace`). */
function topName(cmd: Command): string {
    let c: Command = cmd;
    while (c.parent && c.parent.parent) c = c.parent;
    return c.name();
}

function commandPath(cmd: Command): string {
    const names: string[] = [];
    for (let c: Command | null = cmd; c && c.parent; c = c.parent) names.unshift(c.name());
    return names.join(' ');
}

/** Run the CLI: returns the exit code (usage errors 2, help / version 0). */
export async function main(argv: string[]): Promise<number> {
    const program = buildProgram();
    try {
        await program.parseAsync(argv, { from: 'user' });
    } catch (e) {
        if (e instanceof CommanderError) {
            if (e.code === 'commander.helpDisplayed' || e.code === 'commander.version' || e.code === 'commander.help')
                return EXIT.ok;
            if (e.code === 'commander.executeSubCommandAsync') return EXIT.ok;
            return EXIT.usage;
        }
        throw e;
    }
    if (lastRun.opts) await afterCommand(lastRun.opts, lastRun.name);
    return typeof process.exitCode === 'number' ? process.exitCode : EXIT.ok;
}
