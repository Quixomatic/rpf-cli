import type { Command } from 'commander';
import { configureWorkspace } from '@quixomatic/forge-core/workspace/layout.ts';
import { resolveFor, runState, type Ctx } from '../context.ts';
import { markRunningHere } from './update.ts';
import { VERSION } from '../version.ts';

/**
 * `rpforge mcp [--profile p]`: the Forge MCP server on stdio, from this install (.plans/rp-cli.md §2.2, Decision 7).
 * Same tools and kill switch as the repo's forge-mcp; settings come from the profile (or RP_* env) instead of
 * packages/forge-mcp/.env. stdout is the MCP channel, so everything else goes to stderr.
 *
 *   claude mcp add forge -- rpforge mcp --profile dev
 *
 * Workspace tools take paths (or names relative to the folder the client starts the server in); local workspaces
 * outside it are found through FORGE_WORKSPACE_ROOTS. create_theme from a brand color or pasted CSS uses
 * forge-core's color code, as in the repo.
 */
export async function mcp(ctx: Ctx): Promise<void> {
    const r = resolveFor(ctx);
    configureWorkspace({ repo: '', apps: '' });
    process.stderr.write(
        `[rpforge mcp] ${r.profile ? `profile ${r.profile}` : r.mode} (${r.why}): ${r.config.instance}\n`
    );
    const { startServer } = await import('../../../forge-mcp/src/server.ts');
    await startServer(r.config, { name: 'rpforge mcp', rpfVersion: VERSION });
    runState.keepRunning = true;
    // Recorded while it runs, so `rpf update` can warn that it holds this install's files.
    markRunningHere('mcp');
}

export function registerMcp(
    program: Command,
    run: (fn: (ctx: Ctx) => Promise<void> | void) => (...a: any[]) => Promise<void>
): void {
    program
        .command('mcp')
        .description('Run the Forge MCP server on stdio with this profile (for Claude Code / Claude Desktop)')
        .action(run((ctx) => mcp({ ...ctx, interactive: false })));
}
