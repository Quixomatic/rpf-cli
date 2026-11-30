import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { Command } from 'commander';
import { ForgeClient } from '@quixomatic/rpf-core/client.ts';
import {
    contrastSummary,
    layTokens,
    tokensFromColor,
    tokensFromCss,
    type ColorFrom,
    type ThemeTokens,
} from '@quixomatic/rpf-core/color/theme.ts';
import { usage } from '#src/out.ts';
import { resolveFor, type Ctx } from '#src/context.ts';
import { rel } from '#src/render.ts';

/**
 * Read-only lookups (.plans/rp-cli.md §4.1 "thin remote reads"): the instance's portals, component catalog, themes,
 * docs and API reference, through the same Forge read routes the MCP's list_* / describe_* / search_docs / read_doc /
 * lookup_api tools call. They exist so agents (and the built-in skills) look things up live instead of relying on
 * copies that go stale after a React Portal upgrade. Plus `themes generate`, which makes theme tokens locally from a
 * brand color (no instance call at all).
 *
 * Nothing here writes to the instance.
 */

type Run = (fn: (ctx: Ctx) => Promise<void> | void) => (...a: any[]) => Promise<void>;

export const COMPONENT_KINDS = ['widget', 'primitive', 'block', 'layout', 'utility'] as const;
const COLLECTIONS = ['react-portal', 'reference', 'api-manifest'] as const;

interface Conn {
    client: ForgeClient;
    envelope: Record<string, unknown>;
}

function connect(ctx: Ctx): Conn {
    const r = resolveFor(ctx);
    return { client: new ForgeClient(r.config), envelope: { profile: r.profile || null, instance: r.config.instance } };
}

function limitOf(v: string | undefined, max: number): number | undefined {
    if (v === undefined) return undefined;
    const n = parseInt(v, 10);
    if (!Number.isFinite(n) || n < 1 || n > max) throw usage(`--limit ${v}: a number from 1 to ${max}`);
    return n;
}

function oneOf(flag: string, v: string | undefined, allowed: readonly string[]): string | undefined {
    if (v === undefined || v === '') return undefined;
    if (!allowed.includes(v)) throw usage(`${flag} ${v}: one of ${allowed.join(', ')}`);
    return v;
}

function clip(s: unknown, n: number): string {
    const t = String(s || '')
        .replace(/\s+/g, ' ')
        .trim();
    return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

function pad(s: string, n: number): string {
    return s.length >= n ? s + ' ' : s + ' '.repeat(n - s.length);
}

/* ---------------- portals ---------------- */

export async function portals(ctx: Ctx): Promise<void> {
    const c = connect(ctx);
    const rows: any[] = (await c.client.get('/portals')) || [];
    if (!ctx.out.o.json) {
        const k = ctx.out.c;
        for (const p of rows) {
            const app = p.app && typeof p.app === 'object' ? p.app.scope || p.app.name : p.app;
            ctx.out.line(
                `${pad(String(p.slug || ''), 22)}${pad(clip(p.name, 40), 42)}${p.active ? k.green('live ') : k.yellow('draft')}${app ? k.dim('  ' + app) : ''}${p.workspace ? k.dim('  workspace ' + p.workspace) : ''}`
            );
        }
        if (!rows.length) ctx.out.line(k.dim('no portals'));
    }
    ctx.out.result('portals', { ...c.envelope, portals: rows });
}

/* ---------------- components ---------------- */

export async function componentsSearch(ctx: Ctx, query: string[], o: { kind?: string; limit?: string }): Promise<void> {
    const kind = oneOf('--kind', o.kind, COMPONENT_KINDS);
    const limit = limitOf(o.limit, 300);
    const c = connect(ctx);
    const q = (query || []).join(' ').trim();
    const rows: any[] = (await c.client.get('/components', { q, kind, limit })) || [];
    if (!ctx.out.o.json) {
        const k = ctx.out.c;
        for (const r of rows) {
            const state = r.buildState && r.buildState !== 'ready' ? k.yellow(` [build ${r.buildState}]`) : '';
            ctx.out.line(`${pad(String(r.uniqueId || ''), 34)}${pad(String(r.kind || ''), 10)}${state}`);
            if (r.description) ctx.out.line(k.dim('    ' + clip(r.description, 150)));
        }
        ctx.out.line(
            k.dim(
                rows.length
                    ? `${rows.length} component(s). Details: rpforge components get <uniqueId>`
                    : 'no components match'
            )
        );
    }
    ctx.out.result('components', { ...c.envelope, query: q, kind: kind || null, components: rows });
}

export async function componentGet(ctx: Ctx, ref: string): Promise<void> {
    if (!ref) throw usage('Which component? rpforge components get <ns/key or sys_id>');
    const c = connect(ctx);
    const d: any = await c.client.get('/component', { ref });
    if (!ctx.out.o.json) {
        const k = ctx.out.c;
        ctx.out.line(`${k.bold(d.uniqueId)}  ${d.kind}${d.active === false ? k.yellow(' (inactive)') : ''}`);
        if (d.name) ctx.out.line(`name         ${d.name}`);
        if (d.description) ctx.out.line(`description  ${clip(d.description, 300)}`);
        if (d.kind === 'widget' || d.kind === 'layout') ctx.out.line(`server mode  ${d.serverMode || 'none'}`);
        ctx.out.line(
            `import       ${d.kind === 'utility' ? 'utilities' : 'components'}:${d.uniqueId}${d.kind === 'widget' || d.kind === 'layout' ? k.dim(' (placed, not imported, unless embedded)') : ''}`
        );
        if (d.build) ctx.out.line(`build        ${d.build.state || ''}${d.build.at ? ' ' + d.build.at : ''}`);
        const block = (label: string, v: unknown) => {
            if (v === null || v === undefined) return;
            if (typeof v === 'object' && !Object.keys(v as object).length) return;
            ctx.out.line(`${label}:`);
            ctx.out.line(
                JSON.stringify(v, null, 2)
                    .split('\n')
                    .map((l) => '  ' + l)
                    .join('\n')
            );
        };
        block('options schema', d.optionsSchema);
        block('default options', d.defaultOptions);
        block('regions', d.regions);
        block('exports', d.exports);
    }
    ctx.out.result('components get', { ...c.envelope, component: d });
}

/* ---------------- docs and API reference ---------------- */

export async function docsSearch(ctx: Ctx, query: string[], o: { collection?: string; limit?: string }): Promise<void> {
    const q = (query || []).join(' ').trim();
    if (q.length < 2) throw usage('What to search for? rpforge docs search <words>');
    const collection = oneOf('--collection', o.collection, COLLECTIONS);
    const limit = limitOf(o.limit, 20);
    const c = connect(ctx);
    const rows: any[] = (await c.client.get('/docs/search', { q, collection, limit })) || [];
    if (!ctx.out.o.json) {
        const k = ctx.out.c;
        for (const r of rows) {
            ctx.out.line(
                `${k.bold(r.path)}  ${r.title || ''}${r.collection && r.collection !== 'react-portal' ? k.dim(' (' + r.collection + ')') : ''}`
            );
            if (r.snippet) ctx.out.line(k.dim('    ' + clip(r.snippet, 220)));
        }
        ctx.out.line(k.dim(rows.length ? 'Read one: rpforge docs read <path>' : 'no pages match'));
    }
    ctx.out.result('docs search', { ...c.envelope, query: q, results: rows });
}

export async function docsRead(ctx: Ctx, path: string, o: { heading?: string; collection?: string }): Promise<void> {
    if (!path) throw usage('Which page? rpforge docs read <path> (paths come from rpforge docs search)');
    const collection = oneOf('--collection', o.collection, COLLECTIONS);
    const c = connect(ctx);
    const d: any = await c.client.get('/doc', { path, collection, heading: o.heading });
    if (!ctx.out.o.json) {
        ctx.out.line(String(d.markdown || d.content || '').replace(/\s+$/, ''));
        if (d.truncated) ctx.out.line(ctx.out.c.yellow('\n(truncated: read one section with --heading "<heading>")'));
    }
    ctx.out.result('docs read', { ...c.envelope, doc: d });
}

export async function apiLookup(ctx: Ctx, symbol: string): Promise<void> {
    if (!symbol) throw usage('Which symbol? e.g. rpforge api useServer, rpforge api components:card');
    const c = connect(ctx);
    const d: any = await c.client.get('/lookup', { symbol });
    if (!ctx.out.o.json) {
        const k = ctx.out.c;
        for (const m of d.matches || []) {
            ctx.out.line(`${k.bold(m.id || m.name)}${m.kind ? k.dim('  ' + m.kind) : ''}`);
            if (m.signature) ctx.out.line('  ' + m.signature);
            if (m.summary || m.description) ctx.out.line('  ' + clip(m.summary || m.description, 400));
            for (const p of Array.isArray(m.params) ? m.params : [])
                ctx.out.line(
                    k.dim(`  - ${p.name}${p.type ? ': ' + p.type : ''}${p.description ? '  ' + p.description : ''}`)
                );
            if (m.returns)
                ctx.out.line(
                    k.dim(`  returns ${typeof m.returns === 'string' ? m.returns : JSON.stringify(m.returns)}`)
                );
            if (m.notes) ctx.out.line(k.dim('  ' + clip(m.notes, 600)));
            for (const mem of m.members || []) ctx.out.line(`  · ${mem}`);
        }
        if (d.pages && d.pages.length) ctx.out.line(k.dim(`docs: ${d.pages.join(', ')}`));
    }
    ctx.out.result('api', { ...c.envelope, ...d });
}

/* ---------------- themes ---------------- */

export async function themesList(ctx: Ctx): Promise<void> {
    const c = connect(ctx);
    const rows: any[] = (await c.client.get('/themes')) || [];
    if (!ctx.out.o.json) {
        const k = ctx.out.c;
        for (const t of rows) {
            const used =
                Array.isArray(t.usedBy) && t.usedBy.length
                    ? k.dim(`  used by ${t.usedBy.map((p: any) => p.slug).join(', ')}`)
                    : '';
            const group = t.source === 'preset' ? k.dim(`  preset${t.presetGroup ? ' · ' + t.presetGroup : ''}`) : '';
            ctx.out.line(`${pad(String(t.key || ''), 24)}${pad(clip(t.name, 36), 38)}${group}${used}`);
        }
        if (!rows.length) ctx.out.line(k.dim('no themes'));
    }
    ctx.out.result('themes', { ...c.envelope, themes: rows });
}

export async function themeGet(ctx: Ctx, ref: string): Promise<void> {
    if (!ref) throw usage('Which theme? rpforge themes get <key or sys_id>');
    const c = connect(ctx);
    const d: any = await c.client.get('/theme', { ref });
    if (!ctx.out.o.json) {
        const k = ctx.out.c;
        ctx.out.line(`${k.bold(d.key)}  ${d.name || ''}`);
        for (const f of d.files || []) {
            ctx.out.line(k.dim(`--- ${f.path}`));
            ctx.out.line(String(f.content || '').replace(/\s+$/, ''));
        }
    }
    ctx.out.result('themes get', { ...c.envelope, theme: d });
}

export interface GenerateOptions {
    color?: string;
    fromCss?: string;
    tint?: string;
    contrast?: string;
    radius?: string;
    sans?: string;
    serif?: string;
    mono?: string;
    out?: string;
}

/** Theme tokens made locally (forge-core's generator, the same as Studio's): no instance call. */
export async function themesGenerate(ctx: Ctx, o: GenerateOptions): Promise<void> {
    if (!o.color && !o.fromCss)
        throw usage('Give --color <brand color> (e.g. "#2563eb") or --from-css <file> (shadcn :root / .dark CSS)');
    if (o.color && o.fromCss) throw usage('--color or --from-css, not both');
    const tint = oneOf('--tint', o.tint, ['neutral', 'tinted']) as ColorFrom['tint'];
    const contrast = oneOf('--contrast', o.contrast, ['AA', 'AAA']) as ColorFrom['contrast'];
    let tokens: ThemeTokens;
    let custom: string[] = [];
    if (o.color) {
        try {
            tokens = await tokensFromColor({ color: o.color, tint, contrast, radius: o.radius });
        } catch (e) {
            throw usage(`--color ${o.color}: ${(e as Error).message}`);
        }
    } else {
        const css = readFileSync(resolve(String(o.fromCss)), 'utf8');
        const parsed = await tokensFromCss(css);
        custom = parsed.custom;
        tokens = { light: parsed.light, dark: parsed.dark };
    }
    const fonts: Record<string, string> = {};
    if (o.sans) fonts['font-sans'] = o.sans;
    if (o.serif) fonts['font-serif'] = o.serif;
    if (o.mono) fonts['font-mono'] = o.mono;
    if (o.radius && o.fromCss) fonts.radius = o.radius;
    if (Object.keys(fonts).length) tokens = layTokens(tokens, { light: fonts });
    const contrastProblems = await contrastSummary(tokens);
    const text = JSON.stringify(tokens, null, 4) + '\n';
    let written = '';
    if (o.out) {
        written = resolve(o.out);
        mkdirSync(dirname(written), { recursive: true });
        writeFileSync(written, text);
    }
    if (!ctx.out.o.json) {
        const k = ctx.out.c;
        if (written) ctx.out.line(k.green(`wrote ${rel(written)}`));
        else process.stdout.write(text);
        ctx.out.info(
            contrastProblems.length
                ? k.yellow(`contrast below target:\n  ${contrastProblems.join('\n  ')}`)
                : k.dim('contrast: every pair meets its target')
        );
        if (custom.length) ctx.out.info(k.dim(`custom variables kept: ${custom.join(', ')}`));
    }
    ctx.out.result('themes generate', { tokens, contrast: contrastProblems, custom, file: written || null });
}

/* ---------------- registration ---------------- */

export function registerLookup(program: Command, run: Run): void {
    program
        .command('portals')
        .description("List the instance's portals: slug, name, draft or live, owning app (read-only)")
        .action(run((ctx) => portals(ctx)));

    const comps = program
        .command('components')
        .description(
            "Look up the instance's component catalog (primitives, widgets, blocks, layouts, utilities): search, or get one (read-only)"
        );
    const search = comps
        .command('search', { isDefault: true })
        .argument('[query...]', 'words in the name, unique id or description (default: everything)')
        .description('Search components to reuse (the default: rpforge components <query>)')
        .option('--kind <kind>', COMPONENT_KINDS.join(', '))
        .option('--limit <n>', 'at most n results (1–300, default 100)');
    // The program's hidden global --kind (a one-off sign-in kind) shares the name and may catch the value: a
    // component kind is the filter (and not a sign-in kind); anything else stays the sign-in kind.
    search.action(
        run((ctx) => {
            let kind: string | undefined = search.opts().kind;
            if (!kind && (COMPONENT_KINDS as readonly string[]).includes(String(ctx.opts.kind))) {
                kind = ctx.opts.kind;
                ctx.opts.kind = undefined;
            }
            return componentsSearch(ctx, search.processedArgs[0] || [], { ...search.opts(), kind });
        })
    );
    const get = comps
        .command('get')
        .argument('<component>', 'unique id (e.g. app/record-form) or sys_id')
        .description("One component's metadata: kind, import specifier, options schema, defaults, regions, exports");
    get.action(run((ctx) => componentGet(ctx, get.processedArgs[0])));

    const docs = program
        .command('docs')
        .description("Search and read the instance's React Portal guide and API reference (read-only)");
    const dsearch = docs
        .command('search', { isDefault: true })
        .argument('<query...>', 'the words to look for')
        .description('Search the docs (the default: rpforge docs <query>): path, title, snippet')
        .option('--collection <name>', COLLECTIONS.join(', '))
        .option('--limit <n>', 'at most n results (1–20, default 8)');
    dsearch.action(run((ctx) => docsSearch(ctx, dsearch.processedArgs[0] || [], dsearch.opts())));
    const dread = docs
        .command('read')
        .argument('<path>', 'a page path from rpforge docs search, e.g. authoring/server-script')
        .description('Print one doc page (Markdown), or one section of it')
        .option('--heading <text>', 'only the section under this heading')
        .option('--collection <name>', COLLECTIONS.join(', '));
    dread.action(run((ctx) => docsRead(ctx, dread.processedArgs[0], dread.opts())));

    const api = program
        .command('api')
        .argument(
            '<symbol>',
            'a hook or function (useServer, @portal/runtime#useTableQuery), a kit module (components:card) or a record component (components:app/record-list)'
        )
        .description('Exact API reference from the instance: signature, parameters, return type, members (read-only)');
    api.action(run((ctx) => apiLookup(ctx, api.processedArgs[0])));

    const themes = program
        .command('themes')
        .description("The instance's themes and presets (read-only), and theme tokens made locally from a brand color");
    themes
        .command('list', { isDefault: true })
        .description('List themes and presets: key, name, group, which portals use them')
        .action(run((ctx) => themesList(ctx)));
    const tget = themes
        .command('get')
        .argument('<theme>', 'theme or preset key, or sys_id')
        .description("A theme's files: tokens.json and theme.css");
    tget.action(run((ctx) => themeGet(ctx, tget.processedArgs[0])));
    const gen = themes
        .command('generate')
        .description(
            'Make a full light + dark token set (contrast-checked) from a brand color or pasted shadcn CSS, locally: prints tokens.json or writes it with --out'
        )
        .option('--color <color>', 'the brand color (hex, rgb(), hsl() or oklch())')
        .option('--from-css <file>', 'a file of shadcn theme CSS (:root / .dark) or JSON to convert')
        .option('--tint <v>', 'neutrals: neutral (default) or tinted')
        .option('--contrast <v>', 'contrast target: AA (default) or AAA')
        .option('--radius <v>', 'the radius token, e.g. 0.5rem')
        .option('--sans <stack>', 'font-sans, e.g. "Inter, ui-sans-serif, system-ui, sans-serif"')
        .option('--serif <stack>', 'font-serif')
        .option('--mono <stack>', 'font-mono')
        .option('--out <file>', 'write tokens.json here instead of printing it');
    gen.action(run((ctx) => themesGenerate({ ...ctx, interactive: false }, gen.opts() as GenerateOptions)));
}
