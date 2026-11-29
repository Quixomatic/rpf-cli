import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Command } from 'commander';
import { ForgeClient } from '@quixomatic/forge-core/client.ts';
import {
    dataGraphql,
    dataQuery,
    dataRelations,
    dataStats,
    describeTable,
    findTables,
    showExample,
    whereUsed,
} from '@quixomatic/forge-core/discover/data.ts';
import { loadCatalog, searchCatalogLive } from '@quixomatic/forge-core/discover/catalog.ts';
import { findPatterns, loadInstancePatterns, workspacePatterns } from '@quixomatic/forge-core/discover/patterns.ts';
import { instanceInfo } from '@quixomatic/forge-core/discover/instance.ts';
import { usage } from '../out.ts';
import { resolveFor, type Ctx } from '../context.ts';
import { currentWorkspace } from './workspace.ts';

/**
 * The discovery commands (.plans/forge-portal-builder.md B3), the CLI side of the MCP's data, pattern and catalog
 * tools (the same forge-core functions, so Claude Code with the CLI gets what Forge's agent gets):
 *
 *   rpf data tables <words>            data_find_tables      rpf data table <name>         describe_table
 *   rpf data query <table> [query]     data_query            rpf data sample <table>       data_sample
 *   rpf data relations <table>         data_relations        rpf data stats <table>        data_stats
 *   rpf data graphql <query | @file>   data_graphql          rpf catalog [words]           search_catalog
 *   rpf patterns [intent]              find_pattern          rpf patterns show <id>        show_example
 *   rpf usage <component>              where_used
 *
 * Read-only on the instance, as the signed-in user; --json prints the tools' JSON.
 */

type Run = (fn: (ctx: Ctx) => Promise<void> | void) => (...a: any[]) => Promise<void>;

/**
 * The client and the JSON envelope for the configured instance.
 * @param ctx the CLI context
 */
function connect(ctx: Ctx): { client: ForgeClient; envelope: Record<string, unknown> } {
    const r = resolveFor(ctx);
    return { client: new ForgeClient(r.config), envelope: { profile: r.profile || null, instance: r.config.instance } };
}

/**
 * A --limit value checked against its range.
 * @param v the flag value
 * @param max the cap
 */
function limitOf(v: string | undefined, max: number): number | undefined {
    if (v === undefined) return undefined;
    const n = parseInt(v, 10);
    if (!Number.isFinite(n) || n < 1 || n > max) throw usage(`--limit ${v}: a number from 1 to ${max}`);
    return n;
}

/** A comma-separated flag as a list. */
const listOf = (v: string | undefined) =>
    v
        ? v
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
        : undefined;

/** A --display-value flag: true, false or all. */
function displayOf(v: string | undefined): boolean | 'all' | undefined {
    if (v === undefined) return undefined;
    if (v === 'all') return 'all';
    if (v === 'true' || v === 'false') return v === 'true';
    throw usage(`--display-value ${v}: true, false or all`);
}

/** One value as one short line. */
const flat = (v: unknown, n = 60) => {
    // Whitespace runs (HTML text, multi-line descriptions) collapse so a row stays on one line.
    const s = (v && typeof v === 'object' ? JSON.stringify(v) : String(v ?? '')).replace(/\s+/g, ' ').trim();
    return s.length > n ? s.slice(0, n - 1) + '…' : s;
};

/** Pads a string to n characters. */
const pad = (s: string, n: number) => (s.length >= n ? s + ' ' : s + ' '.repeat(n - s.length));

/**
 * Prints rows as aligned columns (the fields of the first rows, values cut).
 * @param ctx the CLI context
 * @param rows the rows
 * @param fields the columns
 */
function printRows(ctx: Ctx, rows: Record<string, unknown>[], fields: string[]): void {
    if (!rows.length) return;
    const width = (f: string) => Math.min(40, Math.max(f.length, ...rows.map((r) => flat(r[f], 40).length)));
    const w = fields.map(width);
    ctx.out.line(ctx.out.c.dim(fields.map((f, i) => pad(f, w[i]!)).join(' ')));
    for (const r of rows) ctx.out.line(fields.map((f, i) => pad(flat(r[f], 40), w[i]!)).join(' '));
}

/** Prints the warnings and notes a discovery result carries. */
function printNotes(ctx: Ctx, r: Record<string, any>): void {
    const k = ctx.out.c;
    for (const t of r.invalidTerms || []) ctx.out.line(k.yellow(`invalid term ${t.term}: ${t.reason}`));
    if (r.warning) ctx.out.line(k.yellow(String(r.warning)));
    if (r.note) ctx.out.line(k.dim(String(r.note)));
    for (const t of r.invalidFields || []) ctx.out.line(k.yellow(`invalid field ${t.term}: ${t.reason}`));
    for (const [label, key] of [
        ['hidden (no read access)', 'hiddenFields'],
        ['sensitive (never returned)', 'sensitiveFields'],
        ['journal (text never returned)', 'journalFields'],
    ] as const)
        if (Array.isArray(r[key]) && r[key].length) ctx.out.line(k.dim(`${label}: ${r[key].join(', ')}`));
}

/* ---------------- data ---------------- */

/** `rpf data tables <words>`. */
async function dataTables(ctx: Ctx, words: string[], o: { scope?: string; extends?: string; limit?: string }) {
    const q = (words || []).join(' ').trim();
    if (!q) throw usage('Which tables? rpf data tables <words in the name or label>');
    const c = connect(ctx);
    const r: any = await findTables(c.client, {
        query: q,
        scope: o.scope,
        extends: o.extends,
        limit: limitOf(o.limit, 25),
    });
    if (!ctx.out.o.json) {
        const k = ctx.out.c;
        for (const t of r.tables || [])
            ctx.out.line(
                `${pad(String(t.name), 40)}${pad(flat(t.label, 36), 38)}${k.dim([...(t.extends || [])].join(' → ') || '')}${t.scope ? k.dim('  ' + t.scope) : ''}`
            );
        if (!(r.tables || []).length) ctx.out.line(k.dim('no readable tables match'));
        else if (r.more) ctx.out.line(k.dim('more match: narrow the words or raise --limit'));
        printNotes(ctx, r);
    }
    ctx.out.result('data tables', { ...c.envelope, ...r });
}

/** `rpf data table <name>`. */
async function dataTable(ctx: Ctx, table: string, o: { include?: string }) {
    const c = connect(ctx);
    const r: any = await describeTable(c.client, { table, include: listOf(o.include) });
    if (!ctx.out.o.json) {
        const k = ctx.out.c;
        ctx.out.line(
            `${k.bold(r.table)}  ${r.label || ''}${r.extends && r.extends.length ? k.dim('  extends ' + r.extends.join(' → ')) : ''}${r.displayField ? k.dim('  display ' + r.displayField) : ''}`
        );
        for (const f of r.fields || []) {
            const extra = [
                f.reference ? `→ ${f.reference}${f.refQual ? ` (${f.refQual} qualifier)` : ''}` : '',
                f.choiceLabels
                    ? f.choiceLabels
                          .slice(0, 6)
                          .map((x: any) => `${x.value}=${x.label}`)
                          .join(', ') + (f.choiceLabels.length > 6 ? ', …' : '')
                    : Array.isArray(f.choices)
                      ? f.choices.slice(0, 6).join(', ')
                      : '',
                f.sensitive ? 'sensitive' : '',
                f.mandatory ? 'mandatory' : '',
            ]
                .filter(Boolean)
                .join('  ');
            ctx.out.line(
                `${pad(String(f.name), 34)}${pad(String(f.type || ''), 18)}${k.dim(flat(f.label, 30))}  ${extra}`
            );
        }
    }
    ctx.out.result('data table', { ...c.envelope, ...r });
}

/** `rpf data query|sample <table> [query]`. */
async function dataQueryCommand(
    ctx: Ctx,
    table: string,
    query: string | undefined,
    o: { fields?: string; orderBy?: string; limit?: string; displayValue?: string; offset?: string },
    sample: boolean
) {
    const offset = o.offset === undefined ? undefined : parseInt(o.offset, 10);
    if (offset !== undefined && (!Number.isFinite(offset) || offset < 0))
        throw usage(`--offset ${o.offset}: a number from 0`);
    const c = connect(ctx);
    const r: any = await dataQuery(
        c.client,
        {
            table,
            query,
            fields: listOf(o.fields),
            orderBy: o.orderBy,
            limit: limitOf(o.limit, sample ? 5 : 20),
            offset,
            displayValue: displayOf(o.displayValue),
        },
        sample
    );
    if (!ctx.out.o.json) {
        const k = ctx.out.c;
        ctx.out.line(
            `${r.countApproximate ? '~' : ''}${k.bold(String(r.count))}${r.countCapped ? '+' : ''} record(s)${r.appliedQuery !== undefined ? k.dim(`  applied: ${r.appliedQuery || '(everything)'}`) : ''}${r.validated === false ? k.yellow('  (not validated)') : ''}${r.source ? k.dim(`  via ${r.source}`) : ''}`
        );
        if (r.fieldPresence) ctx.out.line(k.dim(`field presence: ${JSON.stringify(r.fieldPresence)}`));
        else if (Array.isArray(r.rows)) printRows(ctx, r.rows, r.fields || Object.keys(r.rows[0] || {}));
        if (r.countNote) ctx.out.line(k.dim(String(r.countNote)));
        if (r.nextOffset !== undefined && !sample) ctx.out.line(k.dim(`more: --offset ${r.nextOffset}`));
        printNotes(ctx, r);
    }
    ctx.out.result(sample ? 'data sample' : 'data query', { ...c.envelope, ...r });
}

/** `rpf data relations <table>`. */
async function dataRelationsCommand(ctx: Ctx, table: string, o: { limit?: string }) {
    const c = connect(ctx);
    const r: any = await dataRelations(c.client, { table, limit: limitOf(o.limit, 50) });
    if (!ctx.out.o.json) {
        const k = ctx.out.c;
        ctx.out.line(k.bold('referenced by'));
        for (const x of r.references || [])
            ctx.out.line(`  ${x.table}.${x.field}${x.via ? k.dim(` (via ${x.via})`) : ''}  ${k.dim(x.label || '')}`);
        if ((r.m2m || []).length) {
            ctx.out.line(k.bold('many-to-many'));
            for (const x of r.m2m) ctx.out.line(`  ${flat(x, 100)}`);
        }
        ctx.out.line(k.bold('related lists'));
        for (const x of r.relatedLists || []) ctx.out.line(`  ${x.relatedList}${x.name ? k.dim('  ' + x.name) : ''}`);
        const more = Object.keys(r.more || {}).filter((m) => r.more[m]);
        if (more.length) ctx.out.line(k.dim(`more in: ${more.join(', ')} (raise --limit)`));
    }
    ctx.out.result('data relations', { ...c.envelope, ...r });
}

/** `rpf data stats <table> [query]`. */
async function dataStatsCommand(ctx: Ctx, table: string, query: string | undefined, o: { groupBy?: string }) {
    const c = connect(ctx);
    const r: any = await dataStats(c.client, { table, query, groupBy: o.groupBy });
    if (!ctx.out.o.json) {
        ctx.out.line(`${ctx.out.c.bold(String(r.count))} record(s)`);
        for (const g of r.groups || [])
            ctx.out.line(
                `  ${pad(String(g.count), 8)}${g.label !== undefined ? `${g.label} ${ctx.out.c.dim(g.value)}` : g.value}`
            );
        printNotes(ctx, r);
    }
    ctx.out.result('data stats', { ...c.envelope, ...r });
}

/** `rpf data graphql <query | @file | ->`. */
async function dataGraphqlCommand(ctx: Ctx, source: string, o: { variables?: string }) {
    const query =
        source === '-'
            ? readFileSync(0, 'utf8')
            : source.startsWith('@')
              ? readFileSync(resolve(source.slice(1)), 'utf8')
              : source;
    let variables: Record<string, unknown> | undefined;
    if (o.variables)
        try {
            variables = JSON.parse(o.variables);
        } catch {
            throw usage('--variables: a JSON object');
        }
    const c = connect(ctx);
    const r: any = await dataGraphql(c.client, { query, variables });
    if (!ctx.out.o.json) {
        process.stdout.write(JSON.stringify(r.data ?? r.shape ?? null, null, 2) + '\n');
        for (const e of r.errors || []) ctx.out.line(ctx.out.c.yellow('error: ' + e));
        printNotes(ctx, r);
    }
    ctx.out.result('data graphql', { ...c.envelope, ...r });
}

/* ---------------- catalog, patterns, usage ---------------- */

/** `rpf catalog [words]`: the ranked catalog, or its counts without words. */
async function catalogCommand(
    ctx: Ctx,
    words: string[],
    o: { kind?: string; area?: string; limit?: string; refresh?: boolean }
) {
    const q = (words || []).join(' ').trim();
    const c = connect(ctx);
    const dir = currentWorkspace(ctx);
    if (!q) {
        const cat = await loadCatalog(c.client, { dir, refresh: !!o.refresh });
        const byKind: Record<string, number> = {};
        const byArea: Record<string, number> = {};
        for (const e of cat.entries) {
            byKind[e.kind] = (byKind[e.kind] || 0) + 1;
            if (e.area) byArea[e.area] = (byArea[e.area] || 0) + 1;
        }
        if (!ctx.out.o.json) {
            const k = ctx.out.c;
            ctx.out.line(
                `${k.bold(String(cat.entries.length))} entries (${cat.source}, React Portal ${cat.reactPortal || '?'})`
            );
            ctx.out.line(
                `kinds: ${Object.entries(byKind)
                    .map(([a, n]) => `${a} ${n}`)
                    .join(', ')}`
            );
            if (Object.keys(byArea).length)
                ctx.out.line(
                    `areas: ${Object.entries(byArea)
                        .sort((a, b) => b[1] - a[1])
                        .map(([a, n]) => `${a} ${n}`)
                        .join(', ')}`
                );
            if (cat.note) ctx.out.line(k.dim(cat.note));
            ctx.out.line(k.dim('Search: rpf catalog <words> (e.g. rpf catalog modal)'));
        }
        ctx.out.result('catalog', {
            ...c.envelope,
            source: cat.source,
            reactPortal: cat.reactPortal,
            hash: cat.hash,
            kinds: byKind,
            areas: byArea,
        });
        return;
    }
    const r = await searchCatalogLive(c.client, {
        query: q,
        kind: o.kind,
        area: o.area,
        limit: limitOf(o.limit, 30),
        refresh: !!o.refresh,
        dir,
    });
    if (!ctx.out.o.json) {
        const k = ctx.out.c;
        for (const h of r.results) {
            ctx.out.line(
                `${k.bold(pad(h.id, 34))}${pad(h.kind, 10)}${h.area ? k.dim(pad(h.area, 16)) : pad('', 16)}${h.usedOn ? k.dim(`placed ${h.usedOn}×`) : ''}`
            );
            if (h.summary) ctx.out.line(k.dim('    ' + flat(h.summary, 150)));
            ctx.out.line(k.dim(`    ${h.use}`));
        }
        if (r.note) ctx.out.line(k.dim(r.note));
        if (r.results.length) ctx.out.line(k.dim('Details: rpf api <id> · rpf components get <id> · rpf usage <id>'));
    }
    ctx.out.result('catalog', { ...c.envelope, ...r });
}

/** `rpf patterns [intent]`: the ranked patterns, or every pattern without an intent. */
async function patternsCommand(ctx: Ctx, words: string[], o: { area?: string; limit?: string; refresh?: boolean }) {
    const intent = (words || []).join(' ').trim();
    const c = connect(ctx);
    const dir = currentWorkspace(ctx);
    if (!intent) {
        const info = await instanceInfo(c.client);
        const remote = await loadInstancePatterns(c.client, { dir, info, refresh: !!o.refresh });
        const all = [...workspacePatterns(dir), ...remote.patterns].filter((p) => !o.area || p.area === o.area);
        if (!ctx.out.o.json) {
            const k = ctx.out.c;
            for (const p of all)
                ctx.out.line(
                    `${k.bold(pad(p.id, 28))}${pad(p.title, 36)}${k.dim(pad(p.area, 10))}${k.dim(p.examples[0] ? `${p.examples[0].portal}:${p.examples[0].page}` : '')}${p.source === 'workspace' ? k.dim('  (workspace)') : ''}`
                );
            if (!all.length)
                ctx.out.line(
                    k.dim(
                        info.features.includes('patterns')
                            ? 'no patterns'
                            : 'This instance has no patterns collection (React Portal before 1.74); patterns/*.md in a workspace still count.'
                    )
                );
            else
                ctx.out.line(
                    k.dim('Find one: rpf patterns <what you build> · open its example: rpf patterns show <id>')
                );
        }
        ctx.out.result('patterns', {
            ...c.envelope,
            patterns: all.map((p) => ({
                id: p.id,
                title: p.title,
                area: p.area,
                examples: p.examples,
                source: p.source,
            })),
        });
        return;
    }
    const r = await findPatterns(c.client, {
        intent,
        area: o.area,
        limit: limitOf(o.limit, 8),
        dir,
        refresh: !!o.refresh,
    });
    if (!ctx.out.o.json) {
        const k = ctx.out.c;
        for (const p of r.patterns) {
            ctx.out.line(`${k.bold(p.id)}  ${p.title}${k.dim(`  (${p.area})`)}`);
            ctx.out.line(k.dim(`    why: ${p.why.join('; ')}`));
            ctx.out.line(`    primitives: ${p.primitives.join(', ')}`);
            if (p.examples.length)
                ctx.out.line(`    examples: ${p.examples.map((e) => `${e.portal}:${e.page}`).join(', ')}`);
            for (const x of p.pitfalls) ctx.out.line(k.yellow(`    pitfall: ${flat(x, 160)}`));
        }
        if (r.note) ctx.out.line(k.dim(r.note));
        if (r.patterns.length) ctx.out.line(k.dim(`Open the best example: rpf patterns show ${r.patterns[0]!.id}`));
    }
    ctx.out.result('patterns', { ...c.envelope, ...r });
}

/** `rpf patterns show <pattern | portal:page>`: the example page live. */
async function patternShow(ctx: Ctx, target: string, o: { page?: string }) {
    const c = connect(ctx);
    const dir = currentWorkspace(ctx);
    const byPage = target.includes(':');
    const r: any = await showExample(c.client, byPage ? { page: target, dir } : { pattern: target, page: o.page, dir });
    if (!ctx.out.o.json) {
        const k = ctx.out.c;
        if (r.pattern) ctx.out.line(`${k.bold(r.pattern.id)}  ${r.pattern.title}`);
        ctx.out.line(
            `${k.bold(`${r.example.portal}:${r.example.page}`)}  ${r.page.title || ''}${k.dim(`  layout ${r.page.layout || '?'} ${JSON.stringify(r.page.layoutOptions || {})}`)}`
        );
        for (const p of r.placements)
            ctx.out.line(
                `  ${pad(p.region, 10)}${pad(String(p.order), 6)}${k.bold(p.component)}  ${k.dim(flat(p.options, 200))}`
            );
        for (const [id, info] of Object.entries<any>(r.components || {}))
            if (info.summary) ctx.out.line(k.dim(`  ${id}: ${flat(info.summary, 140)}`));
        if (r.otherExamples)
            ctx.out.line(
                k.dim(`other examples: ${r.otherExamples.map((e: any) => `${e.portal}:${e.page}`).join(', ')}`)
            );
    }
    ctx.out.result('patterns show', { ...c.envelope, ...r });
}

/** `rpf usage <component>`. */
async function usageCommand(ctx: Ctx, component: string, o: { portal?: string; limit?: string }) {
    const c = connect(ctx);
    const r: any = await whereUsed(c.client, {
        component,
        portal: o.portal,
        limit: limitOf(o.limit, 50),
        dir: currentWorkspace(ctx),
    });
    if (!ctx.out.o.json) {
        const k = ctx.out.c;
        for (const p of r.placements || [])
            ctx.out.line(
                p.line
                    ? `${p.portal || '?'}:${p.page ?? '(portal-wide)'}  ${k.dim(`portal.mjs:${p.line}  ${p.text}`)}`
                    : `${k.bold(`${p.portal}:${p.page || p.panel || p.variant || '(portal-wide)'}`)}  ${p.owner || ''} ${p.region || ''} ${k.dim(flat(p.options, 160))}`
            );
        ctx.out.line(
            k.dim(`${r.total ?? (r.placements || []).length} placement(s)${r.more ? ' (more: raise --limit)' : ''}`)
        );
        if (r.note) ctx.out.line(k.dim(r.note));
    }
    ctx.out.result('usage', { ...c.envelope, ...r });
}

/* ---------------- registration ---------------- */

/**
 * Registers `rpf data`, `rpf catalog`, `rpf patterns` and `rpf usage`.
 * @param program the CLI program
 * @param run the command runner
 */
export function registerDiscover(program: Command, run: Run): void {
    const data = program
        .command('data')
        .description(
            'ServiceNow data as you, read-only: find tables, describe one, run a validated encoded query, sample records, relations, counts, GraphQL queries'
        );
    const tables = data
        .command('tables')
        .argument('<words...>', 'words in the table name or label')
        .description('Tables you can read whose name or label matches')
        .option('--scope <scope>', 'only tables of this application scope')
        .option('--extends <table>', 'only tables that extend this one')
        .option('--limit <n>', 'at most n (1–25, default 10)');
    tables.action(run((ctx) => dataTables(ctx, tables.processedArgs[0] || [], tables.opts())));
    const table = data
        .command('table')
        .argument('<table>', 'the table name, e.g. incident')
        .description('Fields, types, references and choices (with labels) of a table')
        .option('--include <list>', 'only these extras: choices, hierarchy, display (comma-separated)');
    table.action(run((ctx) => dataTable(ctx, table.processedArgs[0], table.opts())));
    for (const sample of [false, true]) {
        const q = data
            .command(sample ? 'sample' : 'query')
            .argument('<table>', 'the table')
            .argument('[query]', 'an encoded query, e.g. "active=true^priority<=2"')
            .description(
                sample
                    ? 'A few records (≤ 5, display values) as you see them'
                    : 'Run an encoded query as you through the Table API (like now-sdk query): the count, rows (≤ 20) and every term checked (a condition on a field that does not exist is dropped silently by the platform)'
            )
            .option('--fields <list>', 'comma-separated field paths (dot-walks allowed)')
            .option('--limit <n>', sample ? 'at most n rows (1–5)' : 'at most n rows (1–20, default 10)')
            .option('--display-value <v>', 'true, false or all');
        if (!sample)
            q.option('--order-by <field>', 'field or -field (descending)').option(
                '--offset <n>',
                'skip the first n rows (a result’s nextOffset)'
            );
        q.action(run((ctx) => dataQueryCommand(ctx, q.processedArgs[0], q.processedArgs[1], q.opts(), sample)));
    }
    const rel = data
        .command('relations')
        .argument('<table>', 'the table')
        .description('Inbound references, many-to-many tables and related lists of a table')
        .option('--limit <n>', 'at most n per list (1–50, default 25)');
    rel.action(run((ctx) => dataRelationsCommand(ctx, rel.processedArgs[0], rel.opts())));
    const stats = data
        .command('stats')
        .argument('<table>', 'the table')
        .argument('[query]', 'an encoded query')
        .description('Counts as you: the total, or per value of --group-by')
        .option('--group-by <field>', 'count per value of this field');
    stats.action(run((ctx) => dataStatsCommand(ctx, stats.processedArgs[0], stats.processedArgs[1], stats.opts())));
    const gql = data
        .command('graphql')
        .argument('<query>', 'the GraphQL query, @file to read it from a file, or - for stdin')
        .description('Run a GraphQL query against the platform as you (mutations and subscriptions are refused)')
        .option('--variables <json>', 'the query variables as JSON');
    gql.action(run((ctx) => dataGraphqlCommand(ctx, gql.processedArgs[0], gql.opts())));

    const cat = program
        .command('catalog')
        .argument('[words...]', 'what you need, in words (e.g. "modal", "grid of records"); none: the counts')
        .description(
            'Search everything you can reuse (the host kit and every component) by meaning, with synonyms (read-only)'
        )
        .option('--kind <kind>', 'host-kit, widget, primitive, block, layout or utility')
        .option('--area <area>', 'e.g. lists, forms, dialogs')
        .option('--limit <n>', 'at most n results (1–30, default 10)')
        .option('--refresh', 'refetch the catalog instead of using the cache');
    // The program's hidden global --kind (a one-off sign-in kind) may catch the value (as in `rpf components`).
    cat.action(
        run((ctx) => {
            let kind: string | undefined = cat.opts().kind;
            const kinds = ['host-kit', 'widget', 'primitive', 'block', 'layout', 'utility'];
            if (!kind && kinds.includes(String(ctx.opts.kind))) {
                kind = ctx.opts.kind;
                ctx.opts.kind = undefined;
            }
            if (kind && !kinds.includes(kind)) throw usage(`--kind ${kind}: one of ${kinds.join(', ')}`);
            return catalogCommand(ctx, cat.processedArgs[0] || [], { ...cat.opts(), kind });
        })
    );

    const pats = program
        .command('patterns')
        .description(
            "How the portals build a page or a piece: find a pattern for what you build, or open a pattern's example page live (read-only)"
        );
    const pfind = pats
        .command('find', { isDefault: true })
        .argument('[intent...]', 'what you build, e.g. "my hr cases" (none: every pattern)')
        .description('Find patterns for what you build (the default: rpf patterns <intent>)')
        .option(
            '--area <area>',
            'lists, records, shell, layout, home, catalog, knowledge, work, insight, people, docs, data'
        )
        .option('--limit <n>', 'at most n (1–8, default 5)')
        .option('--refresh', 'reload the patterns instead of using the cache');
    pfind.action(run((ctx) => patternsCommand(ctx, pfind.processedArgs[0] || [], pfind.opts())));
    const pshow = pats
        .command('show')
        .argument('<target>', 'a pattern id (its example page), or a page as portal:route')
        .description("A pattern's example page live: layout, regions, placements with their components and options")
        .option('--page <route>', "with a pattern id: the pattern's example on this page");
    pshow.action(run((ctx) => patternShow(ctx, pshow.processedArgs[0], pshow.opts())));

    const use = program
        .command('usage')
        .argument('<component>', 'unique id (e.g. app/list-view), key or sys_id')
        .description("Where a component is placed, with each placement's options (read-only)")
        .option('--portal <slug>', 'only this portal')
        .option('--limit <n>', 'at most n (1–50, default 25)');
    use.action(run((ctx) => usageCommand(ctx, use.processedArgs[0], use.opts())));
}
