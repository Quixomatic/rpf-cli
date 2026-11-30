import { join, resolve } from 'node:path';
import type { Command } from 'commander';
import { annotationPayload } from '@quixomatic/forge-core/annotations/annotation.ts';
import { annotationShotPath, listAnnotations, readAnnotation } from '@quixomatic/forge-core/annotations/store.ts';
import { takeAnnotationShot } from '@quixomatic/forge-core/annotations/shot.ts';
import { closeAgentBrowsers } from '@quixomatic/forge-core/dev/agent.ts';
import { CliError, EXIT } from '../out.ts';
import type { Ctx } from '../context.ts';
import { currentWorkspace } from './workspace.ts';

/**
 * `rpf annotations` (.plans/forge-portal-builder.md §7.6): the workspace's preview annotations in
 * `.forge/annotations/`, the user pointing at something in the running portal (Forge's Preview "Point at it", or
 * the Annotate button of `rpf dev`'s dock) and saying what to change. The same record the MCP's annotation_read and
 * Forge's chat give the agent.
 *
 *   rpf annotations [--json]                 the list, newest first
 *   rpf annotations show <id> [--screenshot] [--headed] [--json]
 *       the record; --screenshot takes the spot's screenshot when it has none (needs `rpf dev` running)
 */

type Run = (fn: (ctx: Ctx) => Promise<void> | void) => (...a: any[]) => Promise<void>;

/** The workspace the annotations belong to: the current workspace, else --dir, else the current folder. */
function home(ctx: Ctx): string {
    return currentWorkspace(ctx) || resolve(ctx.opts.dir || process.cwd());
}

/** `rpf annotations`: the list. */
function list(ctx: Ctx): void {
    const dir = home(ctx);
    const items = listAnnotations(dir, 50);
    if (!ctx.out.o.json) {
        const k = ctx.out.c;
        if (!items.length)
            ctx.out.line(
                'No annotations yet: point at something in Forge\'s Preview ("Point at it") or with the Annotate button of rpf dev\'s dock.'
            );
        for (const a of items) {
            const picked = [
                a.targets.elements ? `${a.targets.elements} element${a.targets.elements === 1 ? '' : 's'}` : '',
                a.targets.regions ? `${a.targets.regions} region${a.targets.regions === 1 ? '' : 's'}` : '',
            ]
                .filter(Boolean)
                .join(', ');
            ctx.out.line(`${k.bold(a.id)}  ${a.route}  ${k.dim(`${a.viewport} · ${picked}`)}`);
            if (a.comment) ctx.out.line(`  ${a.comment}`);
            if (a.components.length) ctx.out.line(`  ${k.dim(a.components.join(', '))}`);
        }
    }
    ctx.out.result('annotations', { dir, annotations: items });
}

/**
 * `rpf annotations show <id>`: the record, and the screenshot's path.
 * @param ctx the command context
 * @param id the annotation id
 * @param o --screenshot (take one when missing), --headed (a visible browser for it)
 */
async function show(ctx: Ctx, id: string, o: { screenshot?: boolean; headed?: boolean }): Promise<void> {
    const dir = home(ctx);
    let a = readAnnotation(dir, id);
    if (!a) throw new CliError(EXIT.failed, 'not_found', `No annotation ${id} (rpf annotations lists them)`);
    let shotError = '';
    if (o.screenshot && !a.screenshot)
        try {
            const r = await takeAnnotationShot(dir, id, { browser: { headless: !o.headed } });
            if (r) a = r.annotation;
            else shotError = 'nothing picked is on screen at that route and viewport';
        } catch (e: any) {
            shotError = String(e?.message || e);
        } finally {
            await closeAgentBrowsers();
        }
    const shot = a.screenshot ? annotationShotPath(a.id, a.screenshot.file) : null;
    const record = annotationPayload(a, shot ? { path: shot } : {});
    if (!ctx.out.o.json) {
        ctx.out.line(record);
        if (shot) ctx.out.line(ctx.out.c.dim(`screenshot: ${join(dir, shot)}`));
        else if (shotError) ctx.out.line(ctx.out.c.yellow(`no screenshot: ${shotError}`));
        else if (!a.screenshot)
            ctx.out.line(ctx.out.c.dim('no screenshot yet: --screenshot takes one (rpf dev must run)'));
    }
    ctx.out.result('annotations.show', {
        dir,
        annotation: a,
        record,
        ...(shot ? { screenshot: join(dir, shot) } : {}),
        ...(shotError ? { screenshotError: shotError } : {}),
    });
}

/**
 * Registers `rpf annotations`.
 * @param program the command tree
 * @param run the command wrapper
 */
export function registerAnnotations(program: Command, run: Run): void {
    const cmd = program
        .command('annotations')
        .description(
            'Preview annotations in .forge/annotations/ (what the user pointed at in the portal and wants changed): list, show'
        )
        .action(run((ctx) => list(ctx)));
    cmd.command('list')
        .description('The annotations, newest first')
        .action(run((ctx) => list(ctx)));
    const showCmd = cmd
        .command('show')
        .argument('<id>', 'the annotation (ann-…)')
        .description('One annotation as the agent reads it: page, viewport, comment, components, placements, selectors')
        .option('--screenshot', 'take the screenshot of the spot when it has none (rpf dev must run)')
        .option('--headed', 'use a visible browser for the screenshot');
    showCmd.action(run((ctx) => show(ctx, showCmd.processedArgs[0], showCmd.opts())));
}
