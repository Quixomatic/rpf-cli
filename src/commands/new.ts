import { existsSync } from 'node:fs';
import { join } from 'node:path';
import * as p from '@clack/prompts';
import type { Command } from 'commander';
import {
    keyFromName,
    keyProblem,
    namespaceProblem,
    namespaceRefusal,
} from '@quixomatic/rpf-core/create/component-id.ts';
import {
    KINDS,
    resolveNewComponentId,
    scaffoldComponent,
    workspaceAppScope,
    workspaceNamespace,
    workspaceReactPortal,
    type Kind,
} from '@quixomatic/rpf-core/create/scaffold.ts';
import { configureWorkspace } from '@quixomatic/rpf-core/workspace/layout.ts';
import { usage } from '#src/out.ts';
import type { Ctx } from '#src/context.ts';
import { answered } from './auth.ts';
import { currentWorkspace, prettierConfigFor } from './workspace.ts';
import { rel } from '#src/render.ts';

/**
 * `rpforge new component <ns>/<key> [--kind widget|primitive|block|layout|utility] [--from <example>]`: scaffold a
 * component folder in the workspace, in the folder format a pull writes, from forge-core's per-kind templates (the
 * same ones the wizard and the MCP's scaffold_component use: a widget gets main.tsx with useServer, server.js,
 * options.schema.json, styles.css and serverMode "on-demand") or from one of rpf's examples, formatted in the
 * workspace's style. Local only: `rpforge check` compiles it through the instance's dry run, `rpforge push` creates it.
 */

type Run = (fn: (ctx: Ctx) => Promise<void> | void) => (...a: any[]) => Promise<void>;

// The templates live in forge-core (one set for the CLI, the wizard and the MCP's scaffold_component).
export { KINDS, scaffold, type Kind } from '@quixomatic/rpf-core/create/scaffold.ts';

/**
 * `rpforge new component [ns/key | key]`. The id follows the instance's shared rules (create/component-id.ts):
 * the namespace defaults to the workspace's (forge.workspace.json `namespace`, else the app's scope: x_acme_crm; global
 * applications and plain Global have only the recorded one), a bare key gets that namespace, React Portal's
 * restricted namespaces (app, charts, sn, …) are refused, and another app's scope as the namespace warns.
 * @param ctx the CLI context
 * @param ref the id argument
 * @param o kind, name, description and the example to start from
 */
export async function newComponent(
    ctx: Ctx,
    ref: string | undefined,
    o: { kind?: string; name?: string; description?: string; from?: string }
): Promise<void> {
    const ws = currentWorkspace(ctx);
    if (!ws) throw usage('No workspace here: run it inside a workspace (forge.workspace.json), or pass --dir');
    const scope = workspaceAppScope(ws);
    const defaultNs = workspaceNamespace(ws);
    let raw = String(ref || '').replace(/^@/, '');
    if (!raw && ctx.interactive) {
        const name =
            o.name ||
            answered(
                await p.text({
                    message: 'Name',
                    placeholder: 'Order card',
                    validate: (v) => (v ? undefined : 'Required'),
                })
            );
        o.name = name;
        const ns = answered(
            await p.text({
                message: 'Namespace',
                initialValue: defaultNs,
                placeholder: defaultNs || 'acme',
                validate: (v) => namespaceProblem(v || '') || namespaceRefusal(v || '', scope) || undefined,
            })
        );
        const key = answered(
            await p.text({
                message: 'Key',
                initialValue: keyFromName(name),
                validate: (v) => keyProblem(v || '') || undefined,
            })
        );
        raw = `${ns}/${key}`;
    }
    const id = resolveNewComponentId(raw, scope, defaultNs);
    if (id.problem) throw usage(id.problem);
    if (id.warning && !ctx.out.o.json) ctx.out.line(ctx.out.c.yellow(`warning: ${id.warning}`));
    let kind = o.kind;
    // An example brings its own kind; asking for one would only be overridden.
    if (!kind && !o.from && ctx.interactive)
        kind = answered(
            await p.select({
                message: 'Kind',
                options: [
                    { value: 'widget', label: 'widget', hint: 'placeable on pages, with options and server.js' },
                    { value: 'primitive', label: 'primitive', hint: 'a reusable piece other components import' },
                    { value: 'block', label: 'block', hint: 'a placeable container with regions' },
                    { value: 'layout', label: 'layout', hint: 'a portal shell with regions' },
                    { value: 'utility', label: 'utility', hint: 'hooks and helpers (utilities:<ns>/<key>)' },
                ],
                initialValue: 'widget',
            })
        ) as string;
    kind = kind || 'widget';
    if (!(KINDS as readonly string[]).includes(kind)) throw usage(`--kind ${kind}: one of ${KINDS.join(', ')}`);
    const [ns, key] = id.uid.split('/');
    const dir = join(ws, 'components', '@' + ns, key);
    if (existsSync(dir)) throw usage(`${rel(dir)} already exists`);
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
        r = await scaffoldComponent(ws, {
            id: id.uid,
            kind: kind as Kind,
            name: o.name,
            description: o.description,
            from: o.from,
            reactPortal: workspaceReactPortal(ws),
        });
    } catch (e) {
        // An unknown example or one the instance is too old for is a usage problem, not a crash.
        throw usage(String((e as Error).message || e));
    }
    if (!ctx.out.o.json) {
        ctx.out.line(
            ctx.out.c.green(`created ${r.kind} ${id.uid}`) +
                ctx.out.c.dim(` in ${rel(ws)}${r.from ? ` (from the ${r.from} example)` : ''}`)
        );
        for (const f of r.files) ctx.out.line('  + ' + f);
        ctx.out.line(ctx.out.c.dim(r.next));
    }
    ctx.out.result('new component', {
        workspace: ws,
        uniqueId: id.uid,
        kind: r.kind,
        files: r.files,
        ...(r.from ? { from: r.from } : {}),
        next: r.next,
    });
}

/**
 * Writes a scaffolded component folder (the kind's template, formatted with the configured Prettier style) and, in a
 * component workspace, adds it to the manifest's tracked components. The caller has validated the id and configured
 * the workspace (configureWorkspace). Used by `rpf init --component --new` and Forge's Component start.
 * @param ws the workspace folder
 * @param uid `<namespace>/<key>`
 * @param kind the component kind
 * @param name the display name (default: from the key)
 * @param description the description
 * @returns the written paths, relative to the workspace
 */
export async function writeNewComponent(
    ws: string,
    uid: string,
    kind: Kind,
    name?: string,
    description?: string
): Promise<string[]> {
    return (await scaffoldComponent(ws, { id: uid, kind, name, description })).files;
}

/**
 * Registers `rpforge new component`.
 * @param program the command tree
 * @param run the command runner
 */
export function registerNew(program: Command, run: Run): void {
    const group = program.command('new').description('Scaffold local workspace files');
    const comp = group
        .command('component')
        .argument(
            '[ns/key]',
            "the component id, e.g. x_acme_crm/order-card; a bare key takes the workspace app's scope"
        )
        .description(
            'Scaffold components/@<ns>/<key>/ with every file its kind needs (a widget: main.tsx, server.js, options.schema.json, styles.css, component.json) or from an example (--from); rpforge check compiles it, rpforge push creates it'
        )
        .option('--kind <kind>', `${KINDS.join(', ')} (default widget)`)
        .option('--from <example>', 'start from one of rpf’s examples (rpforge examples lists them)')
        .option('--name <name>', 'the display name (default: from the key)')
        .option('--description <text>', 'the description');
    // The program's hidden global --kind (a one-off sign-in kind) shares the name: read whichever caught it.
    comp.action(
        run((ctx) =>
            newComponent(ctx, comp.processedArgs[0], {
                ...comp.opts(),
                kind: comp.opts().kind || (comp.optsWithGlobals() as { kind?: string }).kind,
            })
        )
    );
}
