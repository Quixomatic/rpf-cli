import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as p from '@clack/prompts';
import type { Command } from 'commander';
import {
    defaultNamespaceFor,
    keyFromName,
    keyProblem,
    namespaceProblem,
    namespaceRefusal,
} from '@quixomatic/forge-core/create/component-id.ts';
import { configureWorkspace, formatFile } from '@quixomatic/forge-core/workspace/layout.ts';
import { isComponentManifest, readManifest, writeManifest } from '@quixomatic/forge-core/workspace/manifest.ts';
import { usage } from '../out.ts';
import type { Ctx } from '../context.ts';
import { answered } from './auth.ts';
import { currentWorkspace, prettierConfigFor } from './workspace.ts';
import { rel } from '../render.ts';

/**
 * `rpforge new component <ns>/<key> [--kind widget|primitive|block|layout|utility]`: scaffold a component folder in
 * the workspace, in the folder format a pull writes (components/@<ns>/<key>/: component.json, main.tsx and, for
 * kinds with options, options.schema.json), formatted in the workspace's style. Local only: `rpforge check` compiles
 * it through the instance's dry run, `rpforge push` creates it.
 */

type Run = (fn: (ctx: Ctx) => Promise<void> | void) => (...a: any[]) => Promise<void>;

export const KINDS = ['widget', 'primitive', 'block', 'layout', 'utility'] as const;
export type Kind = (typeof KINDS)[number];

function title(key: string): string {
    return key
        .split('-')
        .filter(Boolean)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(' ');
}

function pascal(key: string): string {
    return title(key).replace(/\s+/g, '') || 'Component';
}

/** The files of a new component of `kind` (name → content, before formatting). */
export function scaffold(uid: string, kind: Kind, name: string, description: string): Record<string, string> {
    const [, key] = uid.split('/');
    const C = pascal(key);
    const meta: Record<string, unknown> = { name, kind, description, tailwind: kind !== 'layout' };
    const files: Record<string, string> = {};
    const doc = `/**\n * components:${uid}: ${description || name}.\n */\n`;
    if (kind === 'widget') {
        meta.defaults = { title: name };
        files['main.tsx'] =
            `import { Card, CardHeader, CardTitle, CardContent } from 'components:card';\n\n${doc}` +
            `type Options = { title?: string };\n\n` +
            `export default function ${C}({ options = {} }: { options?: Options }) {\n` +
            `    return (\n        <Card>\n            <CardHeader>\n                <CardTitle>{options.title || '${name}'}</CardTitle>\n            </CardHeader>\n` +
            `            <CardContent>\n                <p className="text-sm text-muted-foreground">Edit components/@${uid}/main.tsx.</p>\n            </CardContent>\n        </Card>\n    );\n}\n`;
        files['options.schema.json'] = JSON.stringify(
            {
                type: 'object',
                properties: { title: { type: 'string', title: 'Title', default: name } },
            },
            null,
            4
        );
    } else if (kind === 'primitive') {
        files['main.tsx'] =
            `import type { ReactNode } from 'react';\n\n${doc}` +
            `export interface ${C}Props {\n    children?: ReactNode;\n    className?: string;\n}\n\n` +
            `export function ${C}({ children, className = '' }: ${C}Props) {\n` +
            `    return <div className={\`rounded-md border p-3 \${className}\`}>{children}</div>;\n}\n\n` +
            `/** Shown in Studio's preview of the primitive. */\nexport default function ${C}Preview() {\n    return <${C}>${name}</${C}>;\n}\n`;
    } else if (kind === 'block') {
        meta.regions = [{ name: 'main', label: 'Content' }];
        meta.defaults = { gap: '1rem' };
        files['main.tsx'] =
            `import type { ReactNode } from 'react';\n\n${doc}` +
            `type Options = { gap?: string };\n\n` +
            `export default function ${C}({ options = {}, regions = {} }: { options?: Options; regions?: Record<string, ReactNode> }) {\n` +
            `    return <div style={{ display: 'grid', gap: options.gap || '1rem' }}>{regions.main}</div>;\n}\n`;
        files['options.schema.json'] = JSON.stringify(
            { type: 'object', properties: { gap: { type: 'string', title: 'Gap', default: '1rem' } } },
            null,
            4
        );
    } else if (kind === 'layout') {
        meta.regions = [
            { name: 'header', acceptsContributions: true },
            { name: 'main', acceptsContributions: false },
            { name: 'footer', acceptsContributions: true },
        ];
        meta.defaults = { contentPadding: 'md' };
        files['main.tsx'] =
            `import type { ReactNode } from 'react';\n\n${doc}` +
            `type Options = { contentPadding?: 'none' | 'sm' | 'md' | 'lg' };\n` +
            `const PAD = { none: '0', sm: '0.75rem', md: '1.5rem', lg: '2.5rem' };\n\n` +
            `export default function ${C}({ options = {}, regions = {} }: { options?: Options; regions?: Record<string, ReactNode> }) {\n` +
            `    return (\n        <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column' }}>\n` +
            `            <header>{regions.header}</header>\n` +
            `            <main style={{ flex: 1, padding: PAD[options.contentPadding || 'md'] }}>{regions.main}</main>\n` +
            `            <footer>{regions.footer}</footer>\n        </div>\n    );\n}\n`;
        files['options.schema.json'] = JSON.stringify(
            {
                type: 'object',
                properties: {
                    contentPadding: {
                        type: 'string',
                        title: 'Content padding',
                        enum: ['none', 'sm', 'md', 'lg'],
                        default: 'md',
                    },
                },
            },
            null,
            4
        );
    } else {
        files['main.tsx'] =
            `import { useMemo } from 'react';\n\n${doc}` +
            `/** Import it as utilities:${uid}. */\nexport function use${C}(value: string) {\n    return useMemo(() => value.trim(), [value]);\n}\n`;
    }
    files['component.json'] = JSON.stringify(meta, null, 4);
    return files;
}

/**
 * The owning application's scope of a workspace: the one app its forge.workspace.json records across
 * instances, or '' when it records none (never pushed) or more than one.
 * @param ws the workspace folder
 */
function workspaceScope(ws: string): string {
    try {
        const m = JSON.parse(readFileSync(join(ws, 'forge.workspace.json'), 'utf8'));
        const scopes = new Set<string>();
        for (const inst of Object.values<any>((m && m.instances) || {}))
            if (inst && inst.app && inst.app.scope) scopes.add(String(inst.app.scope));
        return scopes.size === 1 ? [...scopes][0] : '';
    } catch {
        return '';
    }
}

/**
 * `rpforge new component [ns/key | key]`. The id follows the instance's shared rules (create/component-id.ts):
 * the namespace defaults to the workspace app's scope (x_saw_crm), a bare key gets that namespace, React Portal's
 * restricted namespaces (app, charts, sn, …) are refused, and another app's scope as the namespace warns.
 */
export async function newComponent(
    ctx: Ctx,
    ref: string | undefined,
    o: { kind?: string; name?: string; description?: string }
): Promise<void> {
    const ws = currentWorkspace(ctx);
    if (!ws) throw usage('No workspace here: run it inside a workspace (forge.workspace.json), or pass --dir');
    const scope = workspaceScope(ws);
    const defaultNs = defaultNamespaceFor(scope);
    let uid = String(ref || '').replace(/^@/, '');
    if (!uid && ctx.interactive) {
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
        uid = `${ns}/${key}`;
    }
    // A bare key takes the default namespace.
    if (uid && uid.indexOf('/') < 0 && defaultNs) uid = `${defaultNs}/${uid}`;
    const [ns, key, extra] = uid.split('/');
    const problem =
        !ns || !key || extra !== undefined
            ? `"${uid}": give <namespace>/<key>${defaultNs ? ` (or just <key> for ${defaultNs}/<key>)` : ''}`
            : namespaceProblem(ns) || keyProblem(key) || namespaceRefusal(ns, scope);
    if (problem) throw usage(problem);
    // Another application's scope as the namespace is allowed, with a warning (scopes always hold "_").
    if (scope && ns !== scope && /^[a-z][a-z0-9]*_[a-z0-9_]+$/.test(ns) && !ctx.out.o.json)
        ctx.out.line(
            ctx.out.c.yellow(
                `warning: "${ns}" looks like another application's scope (this workspace is ${scope}); ids there can collide with what that app ships`
            )
        );
    let kind = o.kind;
    if (!kind && ctx.interactive)
        kind = answered(
            await p.select({
                message: 'Kind',
                options: [
                    { value: 'widget', label: 'widget', hint: 'placeable on pages, with options' },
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
    const written = await writeNewComponent(ws, `${ns}/${key}`, kind as Kind, o.name, o.description);
    if (!ctx.out.o.json) {
        ctx.out.line(ctx.out.c.green(`created ${kind} ${ns}/${key}`) + ctx.out.c.dim(` in ${rel(ws)}`));
        for (const f of written) ctx.out.line('  + ' + f);
        ctx.out.line(ctx.out.c.dim('next: rpforge check (compiles it on the instance, writes nothing) · rpforge push'));
    }
    ctx.out.result('new component', { workspace: ws, uniqueId: `${ns}/${key}`, kind, files: written });
}

/**
 * Writes a scaffolded component folder (formatted with the configured Prettier style) and, in a component
 * workspace, adds it to the manifest's tracked components (.plans/component-workspaces.md §2). The caller has
 * validated the id and configured the workspace (configureWorkspace).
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
    const [ns, key] = uid.split('/');
    const dir = join(ws, 'components', '@' + ns, key);
    const files = scaffold(uid, kind, name || title(key), description || '');
    mkdirSync(dir, { recursive: true });
    const written: string[] = [];
    for (const [f, content] of Object.entries(files)) {
        const rp = `components/@${ns}/${key}/${f}`;
        writeFileSync(join(dir, f), await formatFile(rp, content.endsWith('\n') ? content : content + '\n'));
        written.push(rp);
    }
    const m = readManifest(ws);
    if (m && isComponentManifest(m)) {
        for (const inst of Object.values(m.instances))
            inst.components = Array.from(new Set([...(inst.components || []), uid])).sort();
        await writeManifest(ws, m);
    }
    return written;
}

export function registerNew(program: Command, run: Run): void {
    const group = program.command('new').description('Scaffold local workspace files');
    const comp = group
        .command('component')
        .argument(
            '[ns/key]',
            "the component id, e.g. x_acme_crm/order-card; a bare key takes the workspace app's scope"
        )
        .description(
            'Scaffold components/@<ns>/<key>/ (component.json, main.tsx, options.schema.json) in the workspace; rpforge check compiles it, rpforge push creates it'
        )
        .option('--kind <kind>', `${KINDS.join(', ')} (default widget)`)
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
