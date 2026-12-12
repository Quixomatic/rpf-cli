import type { Command } from 'commander';
import { ForgeClient } from '@quixomatic/rpf-core/client.ts';
import { namespaceProblem, namespaceRefusal } from '@quixomatic/rpf-core/create/component-id.ts';
import {
    copyExample,
    resolveNewComponentId,
    workspaceAppScope,
    workspaceNamespace,
    workspaceReactPortal,
} from '@quixomatic/rpf-core/create/scaffold.ts';
import { exampleCompat, findExample, listExamples, readExampleFile } from '@quixomatic/rpf-core/examples.ts';
import { ORIENT_TOPICS, orient, renderOrientation } from '@quixomatic/rpf-core/orient.ts';
import { configureWorkspace } from '@quixomatic/rpf-core/workspace/layout.ts';
import { usage } from '#src/out.ts';
import { resolveFor, type Ctx } from '#src/context.ts';
import { VERSION } from '#src/version.ts';
import { rel } from '#src/render.ts';
import { currentWorkspace, prettierConfigFor } from './workspace.ts';

/**
 * The knowledge layer for agents (.plans/forge-portal-builder.md §2, §4c): `rpf orient` (what to know before
 * working: rules, workspace, instance, the component anatomy card, examples, catalog, reading list) and
 * `rpf examples` (rpf's library of small, complete setups). The MCP's `orientation` and `examples` tools and Forge's
 * system prompt serve the same forge-core functions, so Claude Code with the CLI gets exactly what Forge's agent gets.
 *
 * Read-only on the instance; `examples copy` writes local files only.
 */

type Run = (fn: (ctx: Ctx) => Promise<void> | void) => (...a: any[]) => Promise<void>;

/**
 * A Forge client for the configured instance, or null when nothing is configured (orientation still works offline).
 * @param ctx the CLI context
 * @returns the client or null
 */
function optionalClient(ctx: Ctx): ForgeClient | null {
    try {
        const r = resolveFor(ctx, undefined, true);
        return r.config && r.config.instance ? new ForgeClient(r.config) : null;
    } catch {
        return null;
    }
}

/**
 * `rpf orient [--topic <id>]`: the orientation as Markdown (or JSON with --json).
 * @param ctx the CLI context
 * @param o the topic to expand
 */
async function orientCommand(ctx: Ctx, o: { topic?: string; cache?: boolean }): Promise<void> {
    if (o.topic && !(ORIENT_TOPICS as readonly string[]).includes(o.topic))
        throw usage(`--topic ${o.topic}: one of ${ORIENT_TOPICS.join(', ')}`);
    const ws = currentWorkspace(ctx);
    const or = await orient({
        rpfVersion: VERSION,
        dir: ws,
        client: optionalClient(ctx),
        surface: 'cli',
        cache: o.cache !== false,
    });
    const text = renderOrientation(or, o.topic);
    if (!ctx.out.o.json) process.stdout.write(text);
    ctx.out.result('orient', {
        rpf: or.rpf,
        reactPortal: or.reactPortal,
        key: or.key,
        workspace: ws || null,
        ...(o.topic ? { topic: o.topic } : {}),
        text,
        blocks: or.blocks.map((b) => ({ id: b.id, title: b.title, text: b.text })),
    });
}

/**
 * `rpf examples`: the list (each with what it teaches and whether this workspace's instance meets its requirement).
 * @param ctx the CLI context
 */
function examplesList(ctx: Ctx): void {
    const ws = currentWorkspace(ctx);
    const version = ws ? workspaceReactPortal(ws) : '';
    const all = listExamples().map((e) => ({ ...e, compatible: exampleCompat(e, version).ok }));
    if (!ctx.out.o.json) {
        for (const e of all) {
            const tag = e.main ? ctx.out.c.dim(' (--from)') : '';
            const warn = e.compatible ? '' : ctx.out.c.yellow(` needs React Portal ${e.requires.reactPortal}`);
            ctx.out.line(`${ctx.out.c.bold(e.id)}${tag}${warn}  ${e.title}`);
            ctx.out.line(ctx.out.c.dim(`    ${e.teaches}`));
        }
        ctx.out.line(
            ctx.out.c.dim(
                'rpf examples show <id> [file] · rpf examples copy <id> [--as ns/key | --ns ns] · rpf new component <id> --from <example>'
            )
        );
    }
    ctx.out.result('examples', { examples: all });
}

/**
 * `rpf examples show <id> [file]`: the README and file list, or one file's text.
 * @param ctx the CLI context
 * @param id the example id
 * @param file one file of it
 */
function examplesShow(ctx: Ctx, id: string, file?: string): void {
    const e = findExample(id);
    if (!e)
        throw usage(
            `No example "${id}": ${listExamples()
                .map((x) => x.id)
                .join(', ')}`
        );
    if (file) {
        const text = readExampleFile(id, file);
        if (text === null) throw usage(`No file "${file}" in ${id}: ${e.files.join(', ')}`);
        if (!ctx.out.o.json) process.stdout.write(text.endsWith('\n') ? text : text + '\n');
        ctx.out.result('examples show', { id, file, text });
        return;
    }
    const readme = readExampleFile(id, 'README.md') || '';
    if (!ctx.out.o.json) {
        process.stdout.write(readme.endsWith('\n') ? readme : readme + '\n');
        ctx.out.line('');
        ctx.out.line(ctx.out.c.bold('Files'));
        for (const f of e.files) ctx.out.line(`  ${f}`);
        ctx.out.line(ctx.out.c.dim(`rpf examples show ${id} <file> prints one`));
    }
    ctx.out.result('examples show', { example: e, readme });
}

/**
 * `rpf examples copy <id> [--as ns/key | --ns ns]`: the example's components and themes into this workspace.
 * @param ctx the CLI context
 * @param id the example id
 * @param o the new id (one component) or namespace
 */
async function examplesCopy(ctx: Ctx, id: string, o: { as?: string; ns?: string }): Promise<void> {
    const ws = currentWorkspace(ctx);
    if (!ws) throw usage('No workspace here: run it inside a workspace (forge.workspace.json), or pass --dir');
    const scope = workspaceAppScope(ws);
    let as = o.as;
    if (as) {
        const r = resolveNewComponentId(as, scope, workspaceNamespace(ws));
        if (r.problem) throw usage(`--as ${r.problem}`);
        as = r.uid;
    }
    if (o.ns) {
        const problem = namespaceProblem(o.ns) || namespaceRefusal(o.ns, scope);
        if (problem) throw usage(`--ns ${o.ns}: ${problem}`);
    }
    configureWorkspace({
        repo: '',
        apps: ws,
        prettierConfigFrom: prettierConfigFor(ws),
        tsc: '',
        hostTypes: '',
        typesFrom: '',
    });
    let r;
    try {
        r = await copyExample(ws, id, { as, ns: o.ns, reactPortal: workspaceReactPortal(ws) });
    } catch (e) {
        throw usage(String((e as Error).message || e));
    }
    if (!ctx.out.o.json) {
        ctx.out.line(ctx.out.c.green(`copied ${id}`) + ctx.out.c.dim(` into ${rel(ws)}`));
        for (const f of r.files) ctx.out.line('  + ' + f);
        for (const s of r.skipped) ctx.out.line(ctx.out.c.dim(`  - ${s.file}: ${s.why}`));
        ctx.out.line(ctx.out.c.dim('next: rpf check (compiles them on the instance, writes nothing)'));
    }
    ctx.out.result('examples copy', { workspace: ws, ...r });
}

/**
 * Registers `rpf orient` and `rpf examples`.
 * @param program the command tree
 * @param run the command runner
 */
export function registerKnowledge(program: Command, run: Run): void {
    const o = program
        .command('orient')
        .description(
            'What an agent should know before working here: the hard rules, the workspace, the instance (React Portal version, features), the component anatomy card, the examples, a catalog summary and a reading list'
        )
        .option('--topic <id>', `expand one block: ${ORIENT_TOPICS.join(', ')}`)
        .option('--no-cache', 'refetch the instance catalog instead of using .forge/orientation.json');
    o.action(run((ctx) => orientCommand(ctx, o.opts())));

    const ex = program
        .command('examples')
        .description('rpf’s examples: small, complete React Portal setups in the exact workspace file formats');
    ex.action(run((ctx) => examplesList(ctx)));
    const show = ex
        .command('show')
        .argument('<id>', 'the example')
        .argument('[file]', 'one file of it (default: the README and the file list)')
        .description('Print an example');
    show.action(run((ctx) => examplesShow(ctx, show.processedArgs[0], show.processedArgs[1])));
    const copy = ex
        .command('copy')
        .argument('<id>', 'the example')
        .description(
            'Copy an example’s components and themes into this workspace (portal.mjs fragments are shown, not merged)'
        )
        .option('--as <ns/key>', 'the new id, for an example with one component')
        .option('--ns <namespace>', "the namespace for every component (default: the workspace app's)");
    copy.action(run((ctx) => examplesCopy(ctx, copy.processedArgs[0], copy.opts())));
}
