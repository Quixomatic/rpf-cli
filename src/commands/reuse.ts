import { resolve } from 'node:path';
import type { Command } from 'commander';
import { reuseReport } from '@quixomatic/rpf-core/reuse.ts';
import type { Ctx } from '#src/context.ts';
import { currentWorkspace } from './workspace.ts';

/**
 * `rpf reuse` (.plans/forge-portal-builder.md §3.7): how much of the workspace's build reused what exists, against its
 * last pull (.forge/base/): placements on new and changed pages split into existing and new components, new
 * components and lines written, host-kit imports, and hand-rolled equivalents of kit pieces. The MCP's reuse_report
 * and Forge's Build plan tab show the same report.
 *
 *   rpf reuse [--json]
 */

type Run = (fn: (ctx: Ctx) => Promise<void> | void) => (...a: any[]) => Promise<void>;

/** `rpf reuse`: the report. */
async function reuse(ctx: Ctx) {
    const dir = currentWorkspace(ctx) || resolve(ctx.opts.dir || process.cwd());
    const r = await reuseReport(dir);
    if (!ctx.out.o.json) {
        const k = ctx.out.c;
        for (const s of r.summary) ctx.out.line(s);
        if (r.placements.byComponent.length) {
            ctx.out.line(k.bold('Placements on new and changed pages'));
            for (const b of r.placements.byComponent)
                ctx.out.line(`  ${b.count}×  ${b.component}${b.created ? k.yellow('  (created here)') : ''}`);
        }
        if (r.handRolled.length) {
            ctx.out.line(k.bold('Hand-rolled equivalents'));
            for (const h of r.handRolled.slice(0, 40))
                ctx.out.line(`  ${k.dim(`${h.file}:${h.line}`)}  ${h.found} → ${h.use}`);
        }
    }
    ctx.out.result('reuse', { dir, ...r });
}

/**
 * Registers `rpf reuse`.
 * @param program the command tree
 * @param run the command wrapper
 */
export function registerReuse(program: Command, run: Run): void {
    program
        .command('reuse')
        .description(
            'How much of the build reused existing components: placements, new components, lines written, kit imports, hand-rolled equivalents'
        )
        .action(run((ctx) => reuse(ctx)));
}
