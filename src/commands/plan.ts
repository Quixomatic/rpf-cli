import { resolve } from 'node:path';
import type { Command } from 'commander';
import { ForgeClient } from '@quixomatic/forge-core/client.ts';
import { checkPlanFile } from '@quixomatic/forge-core/plans-check.ts';
import { PLAN_FORMAT, ParityError } from '@quixomatic/forge-core/plans.ts';
import { checkPlanItem } from '@quixomatic/forge-core/plans-parity.ts';
import { CliError, EXIT } from '../out.ts';
import { resolveFor, type Ctx } from '../context.ts';
import { currentWorkspace } from './workspace.ts';

/**
 * `rpf plan check <file>` (.plans/forge-portal-builder.md §6.5): the checks Forge runs before Approve, for a plan file
 * written with Claude Code or by hand. Pattern ids come from the instance's patterns collection (plus the workspace's
 * patterns/), reference ids from references/index.json, and every encoded query runs through data_query (read-only,
 * as you). `--offline` skips the instance (those checks become warnings). Exit code 1 while errors remain.
 *
 *   rpf plan check .plans/hr-portal.md [--json] [--offline]
 *
 * `rpf plan item <item> <status>` (§9.4): records a parity checklist result in the plan file, as the MCP's plan_check
 * and Forge's Compare tab do (a look item passes only with evidence: a compare id from `rpf refs compare`).
 *
 *   rpf plan item C1 pass --evidence cmp-20261128101500-ab12cd --note "header matches" [--plan .plans/hr.md]
 */

type Run = (fn: (ctx: Ctx) => Promise<void> | void) => (...a: any[]) => Promise<void>;

/**
 * The instance client, or null when no profile resolves (the checks then run offline).
 * @param ctx the CLI context
 */
function clientOrNull(ctx: Ctx): ForgeClient | null {
    try {
        return new ForgeClient(resolveFor(ctx).config);
    } catch {
        return null;
    }
}

/** `rpf plan check <file>`: the report, problems by line. */
async function planCheck(ctx: Ctx, file: string, o: { offline?: boolean }) {
    const dir = currentWorkspace(ctx) || resolve(ctx.opts.dir || process.cwd());
    const client = o.offline ? null : clientOrNull(ctx);
    const r = await checkPlanFile(file, { dir, client, offline: !!o.offline });
    if (!ctx.out.o.json) {
        const k = ctx.out.c;
        ctx.out.line(`${k.bold(r.title || r.path)} ${k.dim(r.path)}`);
        ctx.out.line(
            k.dim(
                `${r.counts.pages} pages · ${r.counts.components} new components · ${r.counts.queries} queries · ${r.phases.length} phases · ${r.counts.parity} parity items`
            )
        );
        for (const p of r.problems)
            ctx.out.line(
                `${p.severity === 'error' ? k.red('error  ') : k.yellow('warning')} ${p.line ? k.dim(`L${p.line} `) : ''}${p.message}`
            );
        if (r.note) ctx.out.line(k.dim(r.note));
        ctx.out.line(
            r.ok
                ? k.green(
                      `ok: Approve would be enabled${r.warnings ? ` (${r.warnings} warning${r.warnings === 1 ? '' : 's'})` : ''}`
                  )
                : k.red(`${r.errors} error${r.errors === 1 ? '' : 's'} block Approve`)
        );
    }
    ctx.out.result('plan check', { ...r }, r.ok);
    if (!r.ok) process.exitCode = EXIT.failed;
}

/** `rpf plan item <item> <status>`: the parity result recorded in the plan file. */
async function planItem(
    ctx: Ctx,
    item: string,
    status: string,
    o: { evidence?: string; note?: string; plan?: string }
) {
    const dir = currentWorkspace(ctx) || resolve(ctx.opts.dir || process.cwd());
    if (!['pass', 'fail', 'n/a'].includes(status))
        throw new CliError(EXIT.usage, 'bad_status', 'status is pass, fail or n/a');
    let r;
    try {
        r = checkPlanItem(dir, {
            item,
            status: status as 'pass' | 'fail' | 'n/a',
            evidence: o.evidence,
            note: o.note || '',
            plan: o.plan,
        });
    } catch (e) {
        if (e instanceof ParityError)
            throw new CliError(e.code === 'bad_status' ? EXIT.usage : EXIT.failed, e.code, e.message);
        throw e;
    }
    if (!ctx.out.o.json) {
        const k = ctx.out.c;
        const mark = r.status === 'pass' ? k.green('pass') : r.status === 'fail' ? k.red('fail') : k.dim('n/a');
        ctx.out.line(`${r.item} ${mark} ${k.dim(`${r.kind} · ${r.path}${r.evidence ? ` · ${r.evidence}` : ''}`)}`);
        for (const w of r.warnings) ctx.out.line(k.yellow(w));
        ctx.out.line(
            r.gate.blocking.length
                ? k.dim(
                      `phase ${r.gate.phase || '-'} still waits on ${r.gate.blocking.map((b) => `${b.id} (${b.status})`).join(', ')}`
                  )
                : k.dim(`phase ${r.gate.phase || '-'}: every parity item passed`)
        );
    }
    ctx.out.result('plan item', { ...r });
}

/**
 * Registers `rpf plan`.
 * @param program the command tree
 * @param run the command wrapper
 */
export function registerPlan(program: Command, run: Run): void {
    const plan = program
        .command('plan')
        .description('Plans in .plans/: check one the way Forge does before Approve, record parity results')
        .addHelpText('after', `\nThe plan format:\n${PLAN_FORMAT.replace(/`/g, '')}\n`);
    const check = plan
        .command('check')
        .argument('<file>', 'the plan file, e.g. .plans/hr-portal.md')
        .description(
            'Check a plan: pattern ids find_pattern knows (or new: with a reason), complete new components, every encoded query run through data_query, parity items with a known reference and a width, unique phase and item ids. Exit code 1 while errors remain'
        )
        .option('--offline', 'skip the instance (pattern ids and queries become warnings)');
    check.action(run((ctx) => planCheck(ctx, check.processedArgs[0], check.opts())));
    const item = plan
        .command('item')
        .argument('<item>', 'the parity item id, e.g. C1')
        .argument('<status>', 'pass, fail or n/a')
        .description(
            "Record a parity checklist result in the plan file: ticks the item and writes a '> check:' line (a look item passes only with --evidence: a compare id, a kept screenshot id or an image path)"
        )
        .option('--evidence <id>', 'a compare id (rpf refs compare), a kept screenshot id or an image path')
        .option('--note <text>', 'what you compared and what you saw (required)')
        .option('--plan <file>', 'the plan file (default: the newest plan with this item)');
    item.action(run((ctx) => planItem(ctx, item.processedArgs[0], item.processedArgs[1], item.opts())));
}
