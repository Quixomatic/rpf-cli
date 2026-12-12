import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import * as p from '@clack/prompts';
import type { Command } from 'commander';
import { ForgeClient } from '@quixomatic/rpf-core/client.ts';
import { checkForgeApi } from '@quixomatic/rpf-core/compat.ts';
import { colorModule, contrastSummary, tokensFromColor, type ThemeTokens } from '@quixomatic/rpf-core/color/theme.ts';
import { configureWorkspace } from '@quixomatic/rpf-core/workspace/layout.ts';
import { pull as enginePull } from '@quixomatic/rpf-core/workspace/pull.ts';
import { readProfiles, type Resolved } from '@quixomatic/rpf-core/profiles/profiles.ts';
import {
    ANSWERS_SCHEMA,
    LAYOUT_OPTIONS,
    SLUG,
    answersProblems,
    createRequest,
    defaultUpdateSetName,
    invalidAnswers,
    mergeAnswers,
    missingAnswers,
    prettierrcText,
    slugFromName,
    type InitAnswers,
    type MenuEdit,
    type SourceKind,
} from '@quixomatic/rpf-core/create/init.ts';
import { CliError, EXIT, usage } from '#src/out.ts';
import { resolveFor, type Ctx } from '#src/context.ts';
import { answered } from './auth.ts';
import { confirmCreatePlan, dryRunCreatePortal } from '@quixomatic/rpf-core/create/plan-create.ts';
import { prettierConfigFor } from './workspace.ts';
import { nearestProject, syncSkills } from './skills.ts';
import { initComponent } from './init-component.ts';
import { cliText, rel, renderPull } from '#src/render.ts';
import { dependencyLine, isGlobalKind, plannedDependency, portalAppRef } from '@quixomatic/rpf-core/apps.ts';
import { appLine, authoringApps, namedSet, pickApp, pickNamespace, setChoices } from './app-pick.ts';

/**
 * `rpforge init`: the onboarding wizard. Asks the questions of Studio's New portal wizard plus the owning application
 * and update set, shows the instance's dry-run plan, creates the draft (never published) and pulls it into a local
 * workspace folder. Every question has a flag; --answers <file> supplies them all; --no-interactive / --json never
 * prompt (a missing answer is exit 2 naming the flag); --yes accepts the plan; --dry-run stops after it.
 *
 * Steps: 0 profile, 1 preflight (GET /status), 2 application, 3 update set (pick or create), 4 name / slug /
 * description (live slug check), 5 start from (template, copy, empty), 6 layout and options, 7 theme (keep, a theme
 * or preset, an editable copy, or a brand color turned into tokens locally), 8 brand, 9 navigation, 10 access,
 * 11 local folder, 12 extras, 13 the dry run, 14 create + pull + extras.
 *
 * Nothing is written anywhere before step 14. The create switches the user's session to the app and set for its
 * own request only (the instance restores the picker before answering).
 */

type Run = (fn: (ctx: Ctx) => Promise<void> | void) => (...a: any[]) => Promise<void>;

/** The Global Helpers API versions init needs: switching (create in an app + set), and creating update sets. */
const HELPERS_SWITCH = '1.3.0';
const HELPERS_UPDATE_SETS = '1.7.0';
const CONTENT_WIDTHS = ['full', '7xl', '6xl', '5xl', '4xl', '3xl'];

export interface InitOptions {
    answers?: string;
    saveAnswers?: string;
    answersSchema?: boolean;
    app?: string;
    namespace?: string;
    updateSet?: string;
    newUpdateSet?: string | boolean;
    name?: string;
    slug?: string;
    description?: string;
    from?: string;
    source?: string;
    pages?: string;
    variants?: boolean;
    viewRules?: boolean;
    criteria?: boolean;
    layout?: string;
    frame?: string;
    texture?: string;
    padding?: string;
    subheader?: string;
    contentWidth?: string;
    theme?: string;
    themeCopy?: boolean;
    themeName?: string;
    brandColor?: string;
    tint?: string;
    contrast?: string;
    radius?: string;
    brandIcon?: string;
    logo?: string;
    footer?: string;
    home?: string;
    dropMenu?: string;
    dropItem?: string[];
    renameItem?: string[];
    panels?: string;
    roles?: string;
    availableFor?: string;
    notAvailableFor?: string;
    out?: string;
    prettierrc?: boolean;
    gitignore?: boolean;
    git?: boolean;
    readme?: boolean;
    skills?: boolean;
    tsconfig?: boolean;
    pull?: boolean;
    requestId?: string;
}

/* ---------------- Flags → answers ---------------- */

function list(v: string | undefined): string[] | undefined {
    if (v === undefined) return undefined;
    return v
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean);
}

function cmpVersion(a: string, b: string): number {
    const pa = String(a || '')
        .split('.')
        .map((x) => parseInt(x, 10) || 0);
    const pb = String(b || '')
        .split('.')
        .map((x) => parseInt(x, 10) || 0);
    for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
    return 0;
}

/** "menu:label" (or "menu:label=New label") → [menu, label, newLabel]. */
function menuRef(v: string, flag: string, rename: boolean): [string, string, string] {
    const m = rename ? /^([a-z0-9_-]+):(.+?)=(.+)$/i.exec(v) : /^([a-z0-9_-]+):(.+)$/i.exec(v);
    if (!m) throw usage(`${flag} ${v}: use ${rename ? 'menu:item label=New label' : 'menu:item label'}`);
    return [m[1], m[2].trim(), rename ? m[3].trim() : ''];
}

/** The answers the flags give (only flags actually passed). */
export function flagAnswers(o: InitOptions, given: (name: string) => boolean): InitAnswers {
    const a: InitAnswers = {};
    if (o.app) a.app = o.app;
    if (o.namespace) a.namespace = o.namespace;
    if (o.newUpdateSet !== undefined && o.newUpdateSet !== false)
        a.updateSet = { create: typeof o.newUpdateSet === 'string' ? o.newUpdateSet : '' };
    else if (o.updateSet) a.updateSet = o.updateSet;
    if (o.name) a.name = o.name;
    if (o.slug) a.slug = o.slug;
    if (o.description !== undefined) a.description = o.description;
    const source: NonNullable<InitAnswers['source']> = {};
    if (o.from) {
        if (!['template', 'portal', 'empty'].includes(o.from))
            throw usage(`--from ${o.from}: one of template, portal, empty`);
        source.kind = o.from as SourceKind;
    }
    if (o.source) {
        source.portal = o.source;
        if (!source.kind) source.kind = 'portal';
    }
    if (o.pages !== undefined) source.pages = o.pages === 'all' || o.pages === 'none' ? o.pages : list(o.pages);
    if (given('variants')) source.variants = !!o.variants;
    if (given('viewRules')) source.viewRules = !!o.viewRules;
    if (given('criteria')) source.criteria = !!o.criteria;
    if (Object.keys(source).length) a.source = source;
    if (o.layout) a.layout = o.layout;
    const lo: Record<string, string> = {};
    if (o.frame) lo.frame = o.frame;
    if (o.texture) lo.texture = o.texture;
    if (o.padding) lo.contentPadding = o.padding;
    if (o.subheader) lo.subheader = o.subheader;
    if (Object.keys(lo).length) a.layoutOptions = lo;
    if (o.contentWidth) {
        if (!CONTENT_WIDTHS.includes(o.contentWidth))
            throw usage(`--content-width ${o.contentWidth}: one of ${CONTENT_WIDTHS.join(', ')}`);
        a.contentWidth = o.contentWidth;
    }
    const theme: NonNullable<InitAnswers['theme']> = {};
    if (o.theme) theme.key = o.theme;
    if (o.themeCopy) theme.copy = true;
    if (o.themeName) theme.name = o.themeName;
    if (o.brandColor) theme.color = o.brandColor;
    if (o.tint) {
        if (o.tint !== 'neutral' && o.tint !== 'tinted') throw usage(`--tint ${o.tint}: neutral or tinted`);
        theme.tint = o.tint;
    }
    if (o.contrast) {
        if (o.contrast !== 'AA' && o.contrast !== 'AAA') throw usage(`--contrast ${o.contrast}: AA or AAA`);
        theme.contrast = o.contrast;
    }
    if (o.radius) theme.radius = o.radius;
    if (Object.keys(theme).length) a.theme = theme;
    const brand: NonNullable<InitAnswers['brand']> = {};
    if (o.brandIcon) brand.icon = o.brandIcon;
    if (o.logo !== undefined) brand.logo = o.logo;
    if (o.footer !== undefined) brand.footer = o.footer;
    if (Object.keys(brand).length) a.brand = brand;
    const nav: NonNullable<InitAnswers['navigation']> = {};
    if (o.home) nav.home = o.home;
    const menus: Record<string, false | MenuEdit> = {};
    for (const k of list(o.dropMenu) || []) menus[k] = false;
    for (const v of o.dropItem || []) {
        const [m, label] = menuRef(v, '--drop-item', false);
        const e = menus[m];
        if (e === false) continue;
        const edit: MenuEdit = e || {};
        edit.drop = (edit.drop || []).concat([label]);
        menus[m] = edit;
    }
    for (const v of o.renameItem || []) {
        const [m, label, to] = menuRef(v, '--rename-item', true);
        const e = menus[m];
        if (e === false) continue;
        const edit: MenuEdit = e || {};
        edit.rename = { ...(edit.rename || {}), [label]: to };
        menus[m] = edit;
    }
    if (Object.keys(menus).length) nav.menus = menus;
    if (o.panels !== undefined) nav.panels = list(o.panels);
    if (Object.keys(nav).length) a.navigation = nav;
    const access: NonNullable<InitAnswers['access']> = {};
    if (o.roles !== undefined) access.roles = list(o.roles);
    if (o.availableFor !== undefined) access.can = list(o.availableFor);
    if (o.notAvailableFor !== undefined) access.cannot = list(o.notAvailableFor);
    if (Object.keys(access).length) a.access = access;
    if (o.out) a.folder = o.out;
    const extras: NonNullable<InitAnswers['extras']> = {};
    if (given('prettierrc')) extras.prettierrc = !!o.prettierrc;
    if (given('gitignore')) extras.gitignore = !!o.gitignore;
    if (given('git')) extras.git = !!o.git;
    if (given('readme')) extras.readme = !!o.readme;
    if (given('skills')) extras.skills = !!o.skills;
    if (given('tsconfig')) extras.tsconfig = !!o.tsconfig;
    if (Object.keys(extras).length) a.extras = extras;
    return a;
}

/* ---------------- Small helpers ---------------- */

async function step<T>(ctx: Ctx, label: string, fn: () => Promise<T>): Promise<T> {
    if (!ctx.interactive) {
        ctx.out.info(label + '…');
        return fn();
    }
    const s = p.spinner();
    s.start(label);
    try {
        const v = await fn();
        s.stop(label);
        return v;
    } catch (e) {
        s.error(label + ': failed');
        throw e;
    }
}

/** Truecolor blocks for a theme's main colors (plain text when color is off). */
async function swatch(ctx: Ctx, tokens: any): Promise<string> {
    if (!ctx.out.c.isColorSupported) return '';
    const t = tokens && (tokens.light || tokens);
    if (!t || typeof t !== 'object') return '';
    let fmt: ((v: string, f: string) => string) | null = null;
    try {
        fmt = ((await colorModule()) as any).formatColor;
    } catch {
        return '';
    }
    const out: string[] = [];
    for (const k of ['primary', 'secondary', 'accent', 'background', 'foreground']) {
        const v = t[k];
        if (typeof v !== 'string') continue;
        try {
            const hex = String(fmt!(v, 'hex'));
            const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(hex);
            if (m) out.push(`\x1b[48;2;${parseInt(m[1], 16)};${parseInt(m[2], 16)};${parseInt(m[3], 16)}m  \x1b[0m`);
        } catch {
            // Unparseable token: skipped.
        }
    }
    return out.join('');
}

function isEmptyDir(dir: string): boolean {
    return !existsSync(dir) || readdirSync(dir).length === 0;
}

function insideGitRepo(dir: string): boolean {
    let d = resolve(dir);
    for (;;) {
        if (existsSync(join(d, '.git'))) return true;
        const up = dirname(d);
        if (up === d) return false;
        d = up;
    }
}

/** Where a new workspace goes: --out, --dir/<slug>, the profile's or saved default folder, ./apps/<slug>, ./<slug>. */
function defaultFolder(ctx: Ctx, r: Resolved, slug: string): { dir: string; why: string } {
    if (ctx.opts.dir) return { dir: join(resolve(ctx.opts.dir), slug), why: '--dir' };
    const pf = readProfiles();
    const own = r.profile && pf.profiles[r.profile] ? pf.profiles[r.profile].dir : '';
    if (own) return { dir: join(resolve(own), slug), why: `profile ${r.profile}` };
    if (pf.defaults.dir) return { dir: join(resolve(pf.defaults.dir), slug), why: 'the saved default folder' };
    if (existsSync(join(process.cwd(), 'apps'))) return { dir: join(process.cwd(), 'apps', slug), why: './apps' };
    return { dir: join(process.cwd(), slug), why: 'the current folder' };
}

function groupCounts(creates: { table: string }[]): [string, number][] {
    const counts: Record<string, number> = {};
    for (const c of creates || []) {
        const t = String(c.table || '').replace(/^x_312987_portal_/, '');
        counts[t] = (counts[t] || 0) + 1;
    }
    return Object.entries(counts);
}

interface Lists {
    apps: any[];
    sets: any[];
    portals: any[];
}

/* ---------------- The wizard ---------------- */

export async function init(ctx: Ctx, o: InitOptions, cmd: Command): Promise<void> {
    if (o.answersSchema) {
        process.stdout.write(JSON.stringify(ANSWERS_SCHEMA, null, 2) + '\n');
        return;
    }
    const human = !ctx.out.o.json;
    const k = ctx.out.c;
    const given = (name: string) => cmd.getOptionValueSource(name) === 'cli';

    let fileAnswers: InitAnswers | undefined;
    if (o.answers) {
        let raw: unknown;
        try {
            raw = JSON.parse(readFileSync(resolve(o.answers), 'utf8'));
        } catch (e) {
            throw usage(`--answers ${o.answers}: ${(e as Error).message}`);
        }
        const problems = answersProblems(raw);
        if (problems.length) throw usage(`--answers ${o.answers}: ${problems.join('; ')}`, { problems });
        fileAnswers = raw as InitAnswers;
    }
    let a = mergeAnswers(fileAnswers, flagAnswers(o, given));
    const bad = invalidAnswers(a);
    if (bad.length) throw usage(bad.join('; '), { problems: bad });
    if (!ctx.interactive) {
        const missing = missingAnswers(a);
        if (missing.length) throw usage(`missing: ${missing.join(', ')}; see rpforge init --help`, { missing });
    }
    if (ctx.interactive) p.intro(k.bold('React Portal') + k.dim('  rpforge init'));

    /* ---- 0. profile ---- */
    let profileName: string | undefined;
    if (ctx.interactive && !ctx.opts.profile && !ctx.opts.instance && !process.env.RPFORGE_PROFILE) {
        const pf = readProfiles();
        const names = Object.keys(pf.profiles);
        if (names.length > 1)
            profileName = answered(
                await p.select({
                    message: 'Which instance profile?',
                    options: names.map((n) => ({ value: n, label: n, hint: pf.profiles[n].instance })),
                    initialValue: pf.default || names[0],
                })
            ) as string;
    }
    const r = resolveFor(ctx, profileName);
    const client = new ForgeClient(r.config);
    const instance = r.config.instance;

    /* ---- 1. preflight ---- */
    const status: any = await step(ctx, `Checking ${instance}`, () => client.get('/status'));
    if (!status.enabled)
        throw new CliError(
            EXIT.incompatible,
            'forge_mcp_disabled',
            `Forge is disabled on ${instance} (${status.property || 'x_312987_portal.forge.mcp.enabled'} is not true)`
        );
    if (!status.capabilities || !status.capabilities.design)
        throw new CliError(
            EXIT.failed,
            'forbidden',
            `${status.user} has no React Portal design access (designer or developer role) on ${instance}`
        );
    const compat = checkForgeApi(status);
    if (compat.state === 'unknown' || compat.state === 'too-old')
        throw new CliError(
            EXIT.incompatible,
            'incompatible',
            compat.state === 'unknown'
                ? `${instance} runs a React Portal without the Forge API handshake: init needs a newer React Portal on the instance`
                : compat.message
        );
    if (compat.state === 'too-new') ctx.out.info(k.yellow('warn ') + compat.message);
    const helpers = String(status.globalHelpers || '');
    if (!helpers || cmpVersion(helpers, HELPERS_SWITCH) < 0)
        throw new CliError(
            EXIT.incompatible,
            'helper_missing',
            `init needs React Portal Global Helpers ${HELPERS_SWITCH}+ on ${instance} (found ${helpers || 'none'})`
        );
    const canCreateSets = cmpVersion(helpers, HELPERS_UPDATE_SETS) >= 0;

    /* ---- 2. application ---- */
    const lists: Lists = { apps: [], sets: [], portals: [] };
    lists.apps = authoringApps(
        ((await step(ctx, 'Reading your applications', () => client.get('/apps', { list: 'authoring' }))) as any).apps
    );
    if (!lists.apps.length)
        throw new CliError(EXIT.failed, 'no_apps', `${status.user} can't author in any application on ${instance}`);
    const app = await pickApp(client, lists.apps, a.app || '', {
        message: 'Which application owns the portal?',
        reactPortalHint: 'React Portal itself (its records belong to React Portal)',
    });
    // By id for a global application (its scope name `global` is shared), by scope name otherwise (portalAppRef).
    a.app = portalAppRef(app);
    a.namespace = (await pickNamespace(ctx, app, lists.apps, a.namespace)) || undefined;
    if (app.kind === 'react-portal')
        ctx.out.info(
            k.yellow('note ') +
                'React Portal itself owns the portal: its records belong to React Portal (reconcile your edits after upgrades)'
        );

    /* ---- 3. update set ---- */
    lists.sets = (
        (await step(ctx, `Reading ${app.label}'s update sets`, () =>
            client.get('/update-sets', { app: app.id })
        )) as any
    ).sets;
    let pendingNewSet = false;
    if (!a.updateSet) {
        // Both Global kinds: Default sets are never offered and nothing is pre-selected but the user's own set.
        const choice = setChoices(lists.sets, app);
        const pick = choice.initial || (isGlobalKind(app) ? '' : (choice.sets[0] || {}).id);
        const options = choice.sets.map((s) => ({
            value: s.id,
            label: s.name,
            hint: [s.isDefault ? 'default' : '', s.remembered ? 'yours' : '', s.createdBy].filter(Boolean).join(', '),
        }));
        if (canCreateSets) options.push({ value: '__new__', label: 'Create a new update set', hint: '' });
        if (!options.length)
            throw new CliError(
                EXIT.failed,
                'no_update_set',
                `${app.label} has no ${isGlobalKind(app) ? 'named ' : ''}in-progress update set (create one first)`
            );
        const v = answered(
            await p.select({
                message: 'Which update set captures the portal?',
                options,
                initialValue: pick || undefined,
            })
        ) as string;
        if (v === '__new__') pendingNewSet = true;
        else a.updateSet = v;
    }
    if (typeof a.updateSet === 'object' && a.updateSet) {
        if (!canCreateSets)
            throw new CliError(
                EXIT.incompatible,
                'helper_missing',
                `Creating an update set needs React Portal Global Helpers ${HELPERS_UPDATE_SETS}+ on ${instance} (found ${helpers})`
            );
    }

    /* ---- 4. name, slug, description ---- */
    if (!a.name)
        a.name = answered(
            await p.text({
                message: 'Portal name',
                placeholder: 'HR Portal',
                validate: (v) => (String(v || '').trim() && String(v).length <= 100 ? undefined : '1-100 characters'),
            })
        ).trim();
    let slug = a.slug || slugFromName(a.name!);
    for (;;) {
        if (ctx.interactive && !a.slug)
            slug = answered(
                await p.text({
                    message: 'Slug (the URL: /x/312987/portal/site/<slug>)',
                    initialValue: slug,
                    validate: (v) =>
                        SLUG.test(String(v || '')) ? undefined : '2-40: lowercase letters, digits, dashes',
                })
            );
        const check: any = await client.get('/portals/slug-available', { slug });
        if (check.available) break;
        const why = check.takenBy
            ? `taken by ${check.takenBy.name}${check.takenBy.active ? '' : ' (draft)'}`
            : check.reason || 'not available';
        if (!ctx.interactive || a.slug)
            throw new CliError(
                EXIT.failed,
                'slug_taken',
                `Slug "${slug}" is ${why}${check.suggestion ? `: try --slug ${check.suggestion}` : ''}`,
                check
            );
        p.log.warn(`"${slug}" is ${why}`);
        slug = check.suggestion || slug;
    }
    a.slug = slug;
    if (a.description === undefined && ctx.interactive)
        a.description = answered(await p.text({ message: 'Description (optional)', defaultValue: '' })).trim();
    if (pendingNewSet)
        a.updateSet = {
            create: answered(
                await p.text({
                    message: 'New update set name',
                    initialValue: defaultUpdateSetName(a.name!),
                    validate: (v) => (String(v || '').trim() && String(v).length <= 80 ? undefined : '1-80 characters'),
                })
            ).trim(),
        };
    if (typeof a.updateSet === 'object' && a.updateSet && !a.updateSet.create)
        a.updateSet = { create: defaultUpdateSetName(a.name!) };

    // The update set: an existing one (by name or id), or a new one checked for a clash.
    let setRef = '';
    let setName = '';
    if (typeof a.updateSet === 'string') {
        const hit = namedSet(lists.sets, app, a.updateSet);
        setRef = hit.id;
        setName = hit.name;
        a.updateSet = hit.name;
    } else if (a.updateSet) {
        setName = a.updateSet.create;
        if (lists.sets.some((s) => s.name === setName))
            throw usage(`${app.label} already has an in-progress update set "${setName}": pick it with --update-set`);
    }

    /* ---- 5. start from ---- */
    lists.portals = (await step(ctx, 'Reading portals', () => client.get('/portals'))) as any[];
    const templates = lists.portals
        .filter((x) => x.isTemplate)
        .sort((x, y) => (x.isDefaultTemplate ? -1 : y.isDefaultTemplate ? 1 : String(x.name).localeCompare(y.name)));
    const src = (a.source = a.source || {});
    if (!src.kind && ctx.interactive)
        src.kind = answered(
            await p.select({
                message: 'Start from',
                options: [
                    { value: 'template', label: 'A template', hint: 'everything, pages included' },
                    { value: 'portal', label: 'A copy of a portal', hint: 'layout, theme, chrome, panels, menus' },
                    { value: 'empty', label: 'Empty', hint: 'a layout, one empty Home page, empty menus' },
                ],
                initialValue: 'template',
            })
        ) as SourceKind;
    src.kind = src.kind || 'template';
    if (src.kind === 'template' && !src.portal && ctx.interactive && templates.length > 1)
        src.portal = answered(
            await p.select({
                message: 'Which template?',
                options: templates.map((t) => ({
                    value: t.slug,
                    label: t.name,
                    hint: `${t.slug}${t.isDefaultTemplate ? ', default' : ''}, ${t.pageCount} pages`,
                })),
                initialValue: templates[0].slug,
            })
        ) as string;
    if (src.kind === 'portal' && !src.portal)
        src.portal = answered(
            await p.autocomplete({
                message: 'Copy which portal?',
                options: lists.portals.map((x) => ({
                    value: x.slug,
                    label: `${x.name} (${x.slug})`,
                    hint: `${x.active ? 'published' : 'draft'}, ${x.pageCount} pages`,
                })),
                maxItems: 12,
            })
        ) as string;
    let source: any = null;
    if (src.kind !== 'empty') {
        const ref = src.portal || (templates.find((t) => t.isDefaultTemplate) || templates[0] || {}).slug;
        source = lists.portals.find((x) => x.slug === ref || x.id === ref);
        if (!source) throw usage(`--source ${ref}: no such portal on ${instance}`);
        if (src.kind === 'template' && !source.isTemplate)
            throw usage(`${source.slug} is not a template (use --from portal)`);
    }
    const design: any = source
        ? await step(ctx, `Reading ${source.slug}`, () => client.get('/portal', { ref: source.id }))
        : null;
    const sourcePages: any[] = design ? (design.pages || []).filter((pg: any) => pg.active) : [];
    if (src.kind === 'portal' && src.pages === undefined && ctx.interactive && sourcePages.length) {
        const withPages = answered(
            await p.confirm({
                message: `Copy ${source.slug}'s pages too? (${sourcePages.length})`,
                initialValue: false,
            })
        );
        if (withPages)
            src.pages = answered(
                await p.multiselect({
                    message: 'Which pages?',
                    options: sourcePages.map((pg) => ({
                        value: pg.route,
                        label: pg.title || pg.name,
                        hint: '/' + pg.route,
                    })),
                    initialValues: sourcePages.map((pg) => pg.route),
                    required: true,
                })
            ) as string[];
    }
    if (
        src.kind !== 'empty' &&
        ctx.interactive &&
        src.variants === undefined &&
        src.viewRules === undefined &&
        src.criteria === undefined
    ) {
        const keep = answered(
            await p.multiselect({
                message: 'Also copy',
                options: [
                    { value: 'variants', label: 'Page variants' },
                    { value: 'viewRules', label: 'View rules' },
                    { value: 'criteria', label: 'User criteria links' },
                ],
                initialValues: ['variants', 'viewRules', 'criteria'],
                required: false,
            })
        ) as string[];
        src.variants = keep.includes('variants');
        src.viewRules = keep.includes('viewRules');
        src.criteria = keep.includes('criteria');
    }

    /* ---- 6. layout and options ---- */
    const layouts: any[] = (await client.get('/components', { kind: 'layout' })) as any[];
    const sourceLayout = source ? layouts.find((l) => l.id === source.defaultLayout) : null;
    if (!a.layout && ctx.interactive && layouts.length > 1) {
        const v = answered(
            await p.select({
                message: 'Layout',
                options: layouts.map((l) => ({
                    value: l.uniqueId,
                    label: l.name,
                    hint: l.uniqueId + (sourceLayout && sourceLayout.id === l.id ? ", the source's" : ''),
                })),
                initialValue: sourceLayout ? sourceLayout.uniqueId : layouts[0].uniqueId,
            })
        ) as string;
        if (!sourceLayout || v !== sourceLayout.uniqueId) a.layout = v;
    }
    if (a.layout && !layouts.some((l) => l.uniqueId === a.layout || l.id === a.layout))
        throw usage(`--layout ${a.layout}: no such layout (${layouts.map((l) => l.uniqueId).join(', ')})`);
    if (ctx.interactive && !a.layoutOptions && !a.contentWidth) {
        const adjust = answered(
            await p.confirm({
                message: 'Adjust the layout options (frame, texture, padding, sub-header, width)?',
                initialValue: false,
            })
        );
        if (adjust) {
            const lref = a.layout || (sourceLayout && sourceLayout.uniqueId) || (layouts[0] && layouts[0].uniqueId);
            const info: any = lref ? await client.get('/component', { ref: lref }) : null;
            const props = (info && info.optionsSchema && info.optionsSchema.properties) || {};
            const current =
                (design && design.portal && design.portal.settings && design.portal.settings.layoutOptions) || {};
            const lo: Record<string, string> = {};
            for (const key of LAYOUT_OPTIONS) {
                const spec = props[key];
                if (!spec || !Array.isArray(spec.enum)) continue;
                const v = answered(
                    await p.select({
                        message: spec.title || key,
                        options: spec.enum.map((x: string) => ({ value: x, label: x })),
                        initialValue: current[key] || (info.defaultOptions || {})[key] || spec.enum[0],
                    })
                ) as string;
                if (v !== current[key]) lo[key] = v;
            }
            if (Object.keys(lo).length) a.layoutOptions = lo;
            const width = answered(
                await p.select({
                    message: 'Default content width',
                    options: [{ value: '', label: "keep the source's" }].concat(
                        CONTENT_WIDTHS.map((w) => ({ value: w, label: w }))
                    ),
                    initialValue: '',
                })
            ) as string;
            if (width) a.contentWidth = width;
        }
    }

    /* ---- 7. theme ---- */
    const th = (a.theme = a.theme || {});
    let themes: any[] = [];
    if (!th.key && !th.color && ctx.interactive) {
        const how = answered(
            await p.select({
                message: 'Theme',
                options: [
                    {
                        value: 'keep',
                        label: source
                            ? `Keep ${source.slug}'s theme${source.themeInfo ? ` (${source.themeInfo.name})` : ''}`
                            : 'Starter (the default)',
                    },
                    { value: 'pick', label: 'A theme or preset' },
                    {
                        value: 'color',
                        label: 'From a brand color',
                        hint: 'contrast-safe light and dark tokens, made here',
                    },
                ],
                initialValue: 'keep',
            })
        ) as string;
        if (how === 'pick') {
            themes = ((await client.get('/themes')) as any[]).filter((t) => t.active);
            const opts: { value: string; label: string; hint?: string }[] = [];
            for (const t of themes)
                opts.push({
                    value: t.key,
                    label: `${await swatch(ctx, t.tokens)} ${t.name}`.trim(),
                    hint: [t.key, t.presetGroup || t.source].filter(Boolean).join(', '),
                });
            th.key = answered(await p.autocomplete({ message: 'Which theme?', options: opts, maxItems: 12 })) as string;
        }
        if (how === 'color') {
            th.color = answered(
                await p.text({
                    message: 'Brand color (hex, rgb(), hsl() or oklch())',
                    placeholder: '#2563eb',
                    validate: (v) => (String(v || '').trim() ? undefined : 'Required'),
                })
            ).trim();
            th.tint = answered(
                await p.select({
                    message: 'Neutrals',
                    options: [
                        { value: 'neutral', label: 'Neutral grays' },
                        { value: 'tinted', label: 'Tinted with the brand color' },
                    ],
                    initialValue: 'neutral',
                })
            ) as 'neutral' | 'tinted';
            th.contrast = answered(
                await p.select({
                    message: 'Contrast target',
                    options: [
                        { value: 'AA', label: 'AA (4.5:1 text)' },
                        { value: 'AAA', label: 'AAA (7:1 text)' },
                    ],
                    initialValue: 'AA',
                })
            ) as 'AA' | 'AAA';
        }
        if ((how === 'keep' || how === 'pick') && th.copy === undefined)
            th.copy = answered(
                await p.confirm({ message: 'Make an editable copy of the theme for this portal?', initialValue: false })
            );
        if (!th.copy) delete th.copy;
    }
    let tokens: ThemeTokens | undefined;
    let contrast: string[] = [];
    if (th.color) {
        try {
            tokens = await tokensFromColor({
                color: th.color,
                tint: th.tint,
                contrast: th.contrast,
                radius: th.radius,
            });
        } catch (e) {
            throw usage(`--brand-color ${th.color}: ${(e as Error).message}`);
        }
        contrast = await contrastSummary(tokens);
        if (human)
            ctx.out.info(
                `theme from ${th.color}: ${await swatch(ctx, tokens)} primary ${tokens.light.primary}` +
                    (contrast.length ? k.yellow(`; ${contrast.length} pair(s) below target`) : k.green('; contrast ok'))
            );
    } else if (th.key) {
        if (!themes.length) themes = (await client.get('/themes')) as any[];
        const t = themes.find((x) => x.key === th.key || x.id === th.key);
        if (!t) throw usage(`--theme ${th.key}: no such theme on ${instance}`);
        if (!t.active) throw usage(`--theme ${th.key} is inactive`);
    }
    if (Object.keys(th).length === 0) delete a.theme;

    /* ---- 8. brand ---- */
    const br = (a.brand = a.brand || {});
    if (src.kind === 'empty' && (br.icon || br.logo || br.footer !== undefined))
        ctx.out.info(k.yellow('warn ') + 'an empty portal has no sidebar or footer: the brand options are ignored');
    if (src.kind !== 'empty' && ctx.interactive) {
        if (!br.icon) {
            const current = (source && source.brand && source.brand.icon) || 'box';
            br.icon = answered(
                await p.text({ message: 'Sidebar brand icon (a Lucide name)', initialValue: current })
            ).trim();
            if (br.icon === current) delete br.icon;
        }
        if (br.logo === undefined) {
            const v = answered(
                await p.text({
                    message: 'Logo URL (https:// or /, empty for none)',
                    defaultValue: '',
                    validate: (v) => (!v || /^(https:\/\/|\/)/.test(String(v)) ? undefined : 'https:// or /'),
                })
            ).trim();
            if (v) br.logo = v;
        }
        if (br.footer === undefined) {
            const v = answered(await p.text({ message: 'Footer text', initialValue: `© ${a.name}` })).trim();
            br.footer = v;
        }
    }
    if (br.icon) {
        const icons: any = await client.get('/icons', { q: br.icon, limit: 50 });
        if (!(icons.names || []).includes(br.icon))
            throw usage(
                `--brand-icon ${br.icon}: not a Lucide icon on ${instance}${icons.names && icons.names.length ? ` (close: ${icons.names.slice(0, 6).join(', ')})` : ''}`
            );
    }
    if (Object.keys(br).length === 0) delete a.brand;

    /* ---- 9. navigation ---- */
    const nav = (a.navigation = a.navigation || {});
    if (design && ctx.interactive) {
        const pages =
            src.pages === 'none'
                ? []
                : Array.isArray(src.pages)
                  ? sourcePages.filter((pg) => (src.pages as string[]).includes(pg.route))
                  : src.kind === 'template'
                    ? sourcePages
                    : [];
        if (!nav.home && pages.length > 1) {
            const home = sourcePages.find((pg) => pg.id === design.portal.homePage);
            const v = answered(
                await p.select({
                    message: 'Home page',
                    options: pages.map((pg) => ({ value: pg.route, label: pg.title || pg.name, hint: '/' + pg.route })),
                    initialValue: home && pages.includes(home) ? home.route : pages[0].route,
                })
            ) as string;
            if (!home || v !== home.route) nav.home = v;
        }
        const menus: any[] = (design.menus || []).filter((m: any) => m.active !== false);
        if (!nav.menus && menus.length) {
            const edits: Record<string, false | MenuEdit> = {};
            for (const m of menus) {
                const top = (m.items || []).filter((i: any) => !i.parentId && i.active !== false);
                const how = answered(
                    await p.select({
                        message: `Menu "${m.key}" (${top.length} top-level item${top.length === 1 ? '' : 's'})`,
                        options: [
                            { value: 'keep', label: 'Keep it' },
                            { value: 'edit', label: 'Keep it, drop or rename items' },
                            { value: 'drop', label: 'Leave it out' },
                        ],
                        initialValue: 'keep',
                    })
                ) as string;
                if (how === 'drop') edits[m.key] = false;
                if (how === 'edit' && top.length) {
                    const keep = answered(
                        await p.multiselect({
                            message: `Keep which items of "${m.key}"?`,
                            options: top.map((i: any) => ({ value: i.id, label: i.label, hint: i.type })),
                            initialValues: top.map((i: any) => i.id),
                            required: false,
                        })
                    ) as string[];
                    const edit: MenuEdit = {};
                    const drop = top.filter((i: any) => !keep.includes(i.id)).map((i: any) => i.label);
                    if (drop.length) edit.drop = drop;
                    const rename: Record<string, string> = {};
                    for (const i of top.filter((x: any) => keep.includes(x.id))) {
                        const v = answered(
                            await p.text({ message: `Label for "${i.label}"`, initialValue: i.label })
                        ).trim();
                        if (v && v !== i.label) rename[i.label] = v;
                    }
                    if (Object.keys(rename).length) edit.rename = rename;
                    if (Object.keys(edit).length) edits[m.key] = edit;
                }
            }
            if (Object.keys(edits).length) nav.menus = edits;
        }
        const panels: any[] = (design.panels || []).filter((pn: any) => pn.active !== false);
        if (!nav.panels && panels.length) {
            const keep = answered(
                await p.multiselect({
                    message: 'Side panels to keep',
                    options: panels.map((pn) => ({ value: pn.key, label: pn.title || pn.key, hint: pn.key })),
                    initialValues: panels.map((pn) => pn.key),
                    required: false,
                })
            ) as string[];
            if (keep.length !== panels.length) nav.panels = keep;
        }
    }
    if (Object.keys(nav).length === 0) delete a.navigation;

    /* ---- 10. access ---- */
    if (ctx.interactive && !a.access) {
        const roles = design && design.portal ? design.portal.roles || [] : [];
        const change = answered(
            await p.confirm({
                message: `Audience: ${roles.length ? `roles ${roles.join(', ')}` : 'every signed-in user'}${source ? ` (from ${source.slug})` : ''}, plus the source's portal user criteria. Change it?`,
                initialValue: false,
            })
        );
        if (change) {
            const access: NonNullable<InitAnswers['access']> = {};
            access.roles = list(
                answered(
                    await p.text({
                        message: 'Roles (comma-separated; empty = every signed-in user)',
                        initialValue: roles.join(', '),
                        defaultValue: '',
                    })
                )
            );
            const can = answered(
                await p.text({
                    message: 'Available for: user criteria names (comma-separated; empty = none)',
                    defaultValue: '',
                })
            );
            const cannot = answered(
                await p.text({
                    message: 'Not available for: user criteria names (comma-separated; empty = none)',
                    defaultValue: '',
                })
            );
            access.can = list(can);
            access.cannot = list(cannot);
            a.access = access;
        }
    }

    /* ---- 11. local folder ---- */
    const noPull = o.pull === false;
    let folder = '';
    if (!noPull) {
        const def = a.folder ? { dir: resolve(a.folder), why: '--out' } : defaultFolder(ctx, r, slug);
        folder = def.dir;
        if (ctx.interactive && !a.folder)
            folder = resolve(
                answered(
                    await p.text({
                        message: 'Local folder',
                        initialValue: rel(def.dir),
                        validate: (v) => (isEmptyDir(resolve(String(v || '.'))) ? undefined : 'Must be empty or new'),
                    })
                )
            );
        if (!isEmptyDir(folder))
            throw usage(`${rel(folder)} is not empty: init pulls into an empty or new folder (--out)`);
        a.folder = isAbsolute(a.folder || '') ? a.folder : rel(folder);
    }

    /* ---- 12. extras ---- */
    const ex = (a.extras = a.extras || {});
    const inRepo = folder ? insideGitRepo(dirname(folder)) : true;
    if (!noPull && ctx.interactive && Object.keys(ex).length === 0) {
        const opts = [
            { value: 'prettierrc', label: '.prettierrc.json', hint: "React Portal's code style" },
            { value: 'gitignore', label: '.gitignore', hint: '.forge/ (the local base copy)' },
            { value: 'readme', label: 'README.md', hint: 'the next commands' },
            { value: 'skills', label: 'Agent skills', hint: 'rpforge skills install (.claude/skills)' },
            { value: 'tsconfig', label: 'tsconfig.json', hint: 'editor types for VS Code (rpf types)' },
        ];
        if (!inRepo) opts.push({ value: 'git', label: 'git init', hint: 'not inside a repository' });
        const pick = answered(
            await p.multiselect({
                message: 'Also write',
                options: opts,
                initialValues: opts.map((x) => x.value),
                required: false,
            })
        ) as string[];
        ex.prettierrc = pick.includes('prettierrc');
        ex.gitignore = pick.includes('gitignore');
        ex.readme = pick.includes('readme');
        ex.skills = pick.includes('skills');
        ex.tsconfig = pick.includes('tsconfig');
        ex.git = pick.includes('git');
    }
    const extras = {
        prettierrc: ex.prettierrc !== false,
        gitignore: ex.gitignore !== false,
        readme: ex.readme !== false,
        skills: ex.skills !== false,
        tsconfig: ex.tsconfig !== false,
        git: ex.git !== undefined ? ex.git && !inRepo : !inRepo,
    };

    if (o.saveAnswers) {
        writeFileSync(resolve(o.saveAnswers), JSON.stringify(a, null, 4) + '\n');
        ctx.out.info(`answers saved to ${rel(resolve(o.saveAnswers))}`);
    }

    /* ---- 13. the dry run ---- */
    // A new update set doesn't exist yet: the dry run previews the switch with an existing in-progress set of the app,
    // or, for a brand-new app with none, plans without one (forge-core create/plan-create.ts).
    let setPlan: any = null;
    if (!setRef)
        setPlan = await step(ctx, 'Planning the update set', () =>
            client.post('/write/create_update_set', { app: app.id, name: setName, dryRun: true })
        );
    const body = createRequest(a, { tokens, updateSetRef: '', dryRun: true }) as Record<string, unknown>;
    const planned = await step(ctx, `Planning ${slug} on ${instance}`, () =>
        dryRunCreatePortal(client, {
            app,
            sets: lists.sets,
            setRef,
            newSetName: setName,
            apps: lists.apps,
            body,
        }).catch((e) => {
            if ((e as any).code === 'no_update_set')
                throw new CliError(EXIT.failed, 'no_update_set', (e as Error).message);
            throw e;
        })
    );
    const plan = planned.plan;
    const local: string[] = [];
    if (!noPull) {
        local.push(`pull ${slug} into ${rel(folder)}`);
        if (extras.prettierrc) local.push('write .prettierrc.json');
        if (extras.gitignore) local.push('write .gitignore');
        if (extras.readme) local.push('write README.md');
        if (extras.git) local.push('git init');
        if (extras.skills) local.push('install the agent skills (.claude/skills)');
        if (extras.tsconfig) local.push('write tsconfig.json and .forge/types (editor types)');
    } else local.push('no local folder (--no-pull)');
    if (human) {
        ctx.out.line('');
        ctx.out.line(k.bold(cliText(plan.summary || `Create ${slug}`)));
        ctx.out.line(
            `  ${k.dim('application')} ${appLine(app)}   ${k.dim('update set')} "${setName}"${setRef ? '' : k.yellow(' (new)')}`
        );
        if (a.namespace) ctx.out.line(`  ${k.dim('namespace')} ${a.namespace}`);
        const dep = plannedDependency(plan);
        if (dep) ctx.out.line(`  ${k.cyan('dependency')} ${cliText(dependencyLine(dep))}`);
        for (const w of plan.warnings || []) ctx.out.line(`  ${k.yellow('!')} ${cliText(w)}`);
        for (const [t, n] of groupCounts(plan.creates || [])) ctx.out.line(`  ${k.green('+')} ${t} ${n}`);
        for (const u of plan.updates || []) ctx.out.line(`  ${k.cyan('~')} ${u.display}`);
        for (const c of contrast) ctx.out.line(`  ${k.yellow('contrast')} ${c}`);
        for (const l of local) ctx.out.line(`  ${k.dim('local')} ${l}`);
        ctx.out.line(k.dim(`  plan ${plan.hash}`));
    }
    const envelope = { profile: r.profile || null, instance, answers: a };
    if (r.config.forceDryRun) {
        if (human) ctx.out.line(k.yellow('Dry run only (--dry-run / FORGE_DRY_RUN): nothing written.'));
        ctx.out.result('init', { ...envelope, dryRun: true, plan, updateSetPlan: setPlan && setPlan.plan, local });
        if (ctx.interactive) p.outro('Dry run done.');
        return;
    }

    /* ---- 14. create ---- */
    if (!ctx.interactive && !ctx.opts.yes) {
        if (human) ctx.out.line(`To create it: the same command with --yes (plan ${plan.hash}).`);
        ctx.out.result('init', {
            ...envelope,
            dryRun: true,
            plan,
            updateSetPlan: setPlan && setPlan.plan,
            local,
            next: 'add --yes to create',
        });
        return;
    }
    if (ctx.interactive && !ctx.opts.yes) {
        const go = answered(
            await p.confirm({ message: `Create the draft portal ${slug} on ${instance}?`, initialValue: true })
        );
        if (!go) {
            ctx.out.line('Nothing created.');
            ctx.out.result('init', { ...envelope, dryRun: true, plan, local, cancelled: true });
            return;
        }
    }
    let createdSet: any = null;
    if (!setRef) {
        const made: any = await step(ctx, `Creating the update set "${setName}"`, () =>
            client.post('/write/create_update_set', { app: app.id, name: setName, dryRun: false })
        );
        createdSet = made.result && made.result.updateSet;
        if (!createdSet || !createdSet.id)
            throw new CliError(EXIT.failed, 'update_set_failed', 'The update set was not created');
        setRef = createdSet.id;
    }
    const requestId = o.requestId || randomUUID();
    // A provisional plan (planned before the set existed) is planned again against the new set and compared first.
    const planHash = await confirmCreatePlan(client, {
        planHash: String(plan.hash || ''),
        app,
        setRef,
        body: createRequest(a, { tokens, updateSetRef: setRef, dryRun: true }) as Record<string, unknown>,
    }).catch((e) => {
        throw new CliError(EXIT.failed, String((e as any).code || 'plan_changed'), (e as Error).message);
    });
    const real: any = await step(ctx, `Creating ${slug}`, () =>
        client.post(
            '/write/create_portal',
            createRequest(a, { tokens, updateSetRef: setRef, dryRun: false, requestId, planHash })
        )
    );
    const created = real.result || {};
    const preview: any = await client.get('/preview', { portal: slug }).catch(() => null);

    // Pull into the folder, then the extras (a .prettierrc.json written first would make the pull adopt the folder).
    let pulled: any = null;
    let pullError = '';
    const files: string[] = [];
    if (!noPull) {
        mkdirSync(folder, { recursive: true });
        configureWorkspace({
            repo: '',
            apps: dirname(folder),
            // With our .prettierrc.json coming: React Portal's style (built in), so the files match it.
            prettierConfigFrom: extras.prettierrc ? '' : prettierConfigFor(folder),
            tsc: '',
            hostTypes: '',
            typesFrom: '',
        });
        try {
            pulled = await step(ctx, `Pulling ${slug} into ${rel(folder)}`, () =>
                enginePull(client, {
                    portal: created.id || slug,
                    out: folder,
                    updateSet: setRef,
                    mode: 'fresh',
                    namespace: a.namespace,
                    // The editor types come with the pull (rpf-core workspace/types.ts); this extra: tsconfig.json.
                    tsconfig: extras.tsconfig,
                })
            );
        } catch (e) {
            pullError = (e as Error).message || String(e);
        }
        if (!pullError) {
            if (pulled && pulled.types && pulled.types.tsconfig === 'written') files.push('tsconfig.json');
            if (extras.prettierrc) {
                writeFileSync(join(folder, '.prettierrc.json'), prettierrcText());
                files.push('.prettierrc.json');
            }
            if (extras.gitignore) {
                writeFileSync(join(folder, '.gitignore'), '.forge/\nnode_modules/\n.plans/\nreferences/\n');
                files.push('.gitignore');
            }
            if (extras.readme) {
                writeFileSync(
                    join(folder, 'README.md'),
                    `# ${a.name}\n\nA React Portal workspace for the portal \`${slug}\` (application ${appLine(app)}, update set "${setName}") on ${instance}.\n\n` +
                        '```bash\nrpforge status    # what changed, here and on the instance\nrpforge check     # format, lint, compile, the push dry run\nrpforge push      # dry run, then the confirmed push\n```\n\n' +
                        'The portal is a draft: publish it in Studio (Portals) when it is ready.\n'
                );
                files.push('README.md');
            }
            if (extras.git) {
                const g = spawnSync('git', ['init', '-q'], { cwd: folder, encoding: 'utf8', windowsHide: true });
                if (g.status === 0) files.push('.git/');
                else ctx.out.info(k.yellow('warn ') + 'git init failed: ' + String(g.stderr || g.error || '').trim());
            }
            if (extras.skills) {
                // The project the folder belongs to (its repository, else the folder itself).
                try {
                    const r = syncSkills(join(nearestProject(folder), '.claude', 'skills'), { mode: 'install' });
                    const n = r.skills.reduce((x, s) => x + s.created.length + s.updated.length, 0);
                    files.push(`${rel(r.root)} (${r.skills.map((s) => s.name).join(', ')}; ${n} file(s))`);
                } catch (e) {
                    ctx.out.info(k.yellow('warn ') + 'skills install failed: ' + ((e as Error).message || e));
                }
            }
            mkdirSync(join(folder, '.forge'), { recursive: true });
            const saved: InitAnswers = JSON.parse(JSON.stringify(a));
            delete saved.folder;
            if (typeof saved.updateSet === 'object') saved.updateSet = setName;
            writeFileSync(join(folder, '.forge', 'init-answers.json'), JSON.stringify(saved, null, 4) + '\n');
        }
    }

    const pullHint = `rpforge pull ${slug} --out ${rel(folder) || slug} --update-set "${setName}"`;
    const next = noPull
        ? []
        : pullError
          ? [pullHint]
          : [`cd ${rel(folder)}`, 'rpforge status', 'rpforge check', 'rpforge push'];
    if (human) {
        ctx.out.line('');
        ctx.out.line(
            k.green(`Created ${slug} ("${a.name}") as a draft`) + (created.replayed ? k.dim(' (replayed)') : '')
        );
        if (createdSet) ctx.out.line(`  update set "${createdSet.name}" created in ${app.label}`);
        if (preview && preview.studioUrl) ctx.out.line(`  Studio: ${preview.studioUrl}`);
        if (created.session) ctx.out.line(k.dim(`  session: ${created.session}`));
        if (pulled) {
            ctx.out.line(`  folder: ${rel(folder)}`);
            renderPull(ctx.out, pulled);
        }
        for (const f of files) ctx.out.line(k.dim(`  wrote ${f}`));
        if (pullError) {
            ctx.out.line(k.red(`  the pull failed: ${cliText(pullError)}`));
            ctx.out.line(`  The draft is fine. Pull it with: ${pullHint}`);
        } else if (next.length) ctx.out.line(`  next: ${next.join(' · ')}`);
        ctx.out.line(k.dim('  Publish it in Studio (Portals) when it is ready; rpforge never publishes.'));
    }
    ctx.out.result(
        'init',
        {
            ...envelope,
            dryRun: false,
            plan,
            updateSet: createdSet || { id: setRef, name: setName },
            created,
            studioUrl: preview ? preview.studioUrl : null,
            folder: noPull ? null : folder,
            pull: pulled,
            pullError: pullError || undefined,
            files,
            next,
        },
        !pullError
    );
    if (pullError) process.exitCode = EXIT.failed;
    if (ctx.interactive) p.outro(pullError ? 'The draft exists; the pull needs another try.' : 'Done.');
}

/* ---------------- Registration ---------------- */

function collect(v: string, prev: string[]): string[] {
    return prev.concat([v]);
}

export function registerInit(program: Command, run: Run): void {
    const cmd = program
        .command('init')
        .description(
            'Create a draft portal on the instance (in an application and update set you pick) and pull it into a new local workspace. Asks each question; every answer has a flag; never publishes'
        )
        .option('--answers <file>', 'take the answers from a JSON file (rpforge init --answers-schema)')
        .option('--save-answers <file>', 'write the answers to a JSON file (before the create)')
        .option('--answers-schema', 'print the JSON schema of the answers file')
        .option(
            '--app <app>',
            'the owning application: its sys_id, "global" for plain Global, or a scope name only one app has (global applications all share the scope name "global": use the sys_id)'
        )
        .option(
            '--namespace <ns>',
            'the component namespace of the workspace (required for global applications and plain Global; default: the scope name)'
        )
        .option(
            '--update-set <name>',
            'an in-progress update set of that application (name or sys_id; global applications and plain Global need a named one, never a Default set)'
        )
        .option('--new-update-set [name]', 'create a new update set (default name "<Portal name> (React Portal)")')
        .option('--name <name>', 'the portal name')
        .option('--slug <slug>', 'the portal slug (default: from the name)')
        .option('--description <text>', 'the portal description')
        .option('--from <kind>', 'template (default), portal (a copy) or empty')
        .option('--source <portal>', 'the template or portal to start from (slug or sys_id)')
        .option('--pages <list>', "all, none, or the source's page routes to copy (comma-separated)")
        .option('--no-variants', "don't copy page variants")
        .option('--no-view-rules', "don't copy view rules")
        .option('--no-criteria', "don't copy user criteria links")
        .option('--layout <uid>', "the layout component (default: the source's)")
        .option('--frame <v>', 'layout option frame (inset, flat)')
        .option('--texture <v>', 'layout option texture (noise, plain)')
        .option('--padding <v>', 'layout option content padding (none, sm, md, lg)')
        .option('--subheader <v>', 'layout option sub-header (bar, banner, hidden)')
        .option('--content-width <w>', `default content width (${CONTENT_WIDTHS.join(', ')})`)
        .option('--theme <key>', "a theme or preset key (default: the source's)")
        .option('--theme-copy', 'make an editable copy of the theme for this portal')
        .option('--theme-name <name>', 'the new theme name (copy or brand color)')
        .option('--brand-color <color>', 'generate the theme from a brand color (made locally)')
        .option('--tint <v>', 'brand color neutrals: neutral or tinted')
        .option('--contrast <v>', 'brand color contrast target: AA or AAA')
        .option('--radius <v>', 'brand color theme radius (e.g. 0.5rem)')
        .option('--brand-icon <name>', 'the sidebar brand icon (Lucide name)')
        .option('--logo <url>', 'the sidebar logo (https:// or /)')
        .option('--footer <text>', 'the footer text')
        .option('--home <route>', "a copied page's route to be the home page")
        .option('--drop-menu <keys>', 'menus to leave out (comma-separated keys)')
        .option('--drop-item <menu:label>', 'a menu item to leave out (repeatable)', collect, [])
        .option('--rename-item <menu:label=New>', 'a menu item to rename (repeatable)', collect, [])
        .option('--panels <keys>', 'side panels to keep (comma-separated keys; default all)')
        .option('--roles <list>', 'audience roles (comma-separated; empty = every signed-in user)')
        .option('--available-for <names>', 'portal user criteria Available for (comma-separated names)')
        .option('--not-available-for <names>', 'portal user criteria Not available for (comma-separated names)')
        .option('--out <folder>', 'the exact workspace folder (default: <--dir or ./apps or .>/<slug>)')
        .option('--no-prettierrc', "don't write .prettierrc.json")
        .option('--no-gitignore', "don't write .gitignore")
        .option('--no-git', "don't git init")
        .option('--no-readme', "don't write README.md")
        .option('--no-skills', "don't install the agent skills into the project's .claude/skills")
        .option('--no-tsconfig', "don't write tsconfig.json (the editor types under .forge/types are still written)")
        .option('--no-pull', "create the draft only; don't pull it into a folder")
        .option('--request-id <id>', 'idempotency key: a retry with the same id replays instead of duplicating');
    cmd.option('--component', 'a component-only workspace (no portal): app, update set, then --pull and / or --new')
        .option('--pull <ids>', 'with --component: existing components of the app to pull (comma-separated <ns>/<key>)')
        .option('--new <id>', 'with --component: scaffold a new component (<ns>/<key>; --kind sets its kind)')
        .option('--kind <kind>', 'with --new: widget, primitive, block, layout or utility (default widget)');
    cmd.action(
        run((ctx) => {
            const o = cmd.opts() as any;
            if (!o.component) return init(ctx, o as InitOptions, cmd);
            // The program's hidden global --kind (a one-off sign-in kind) shares the name: read whichever caught it.
            return initComponent(ctx, {
                app: o.app,
                namespace: o.namespace,
                updateSet: o.updateSet,
                newUpdateSet: o.newUpdateSet,
                pull: o.pull,
                new: o.new,
                kind: o.kind || (cmd.optsWithGlobals() as { kind?: string }).kind,
                name: o.name,
                out: o.out,
                prettierrc: o.prettierrc,
                gitignore: o.gitignore,
                git: o.git,
                readme: o.readme,
                skills: o.skills,
                tsconfig: o.tsconfig,
            });
        })
    );
}
