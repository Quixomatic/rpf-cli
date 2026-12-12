import { cpSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import * as p from '@clack/prompts';
import type { Command } from 'commander';
import { ForgeClient, ForgeError } from '@quixomatic/rpf-core/client.ts';
import { checkForgeApi } from '@quixomatic/rpf-core/compat.ts';
import { canonicalJson, sha256 } from '@quixomatic/rpf-core/workspace/normalize.ts';
import { configureWorkspace, FORGE_DIR, MANIFEST } from '@quixomatic/rpf-core/workspace/layout.ts';
import { instanceKey, readManifest, writeManifest } from '@quixomatic/rpf-core/workspace/manifest.ts';
import { push as enginePush } from '@quixomatic/rpf-core/workspace/push.ts';
import {
    compareVersions,
    markSeeded,
    packInventory,
    retargetPortal,
    retargetPreview,
    seedMark,
    trackEmpty,
    type PackInventory,
} from '@quixomatic/rpf-core/workspace/seed.ts';
import { SLUG, defaultUpdateSetName } from '@quixomatic/rpf-core/create/init.ts';
import { confirmCreatePlan, dryRunCreatePortal } from '@quixomatic/rpf-core/create/plan-create.ts';
import { CliError, EXIT, usage } from '#src/out.ts';
import { resolveFor, type Ctx } from '#src/context.ts';
import { answered } from './auth.ts';
import { prettierConfigFor } from './workspace.ts';
import { cliText, rel, renderPlan } from '#src/render.ts';
import {
    ambiguousMessage,
    appRefOf,
    dependencyLine,
    findApp,
    manifestApp,
    offerableSets,
    plannedDependency,
    portalAppRef,
    setRefusal,
} from '@quixomatic/rpf-core/apps.ts';
import { appLine, authoringApps } from './app-pick.ts';

/**
 * `rpforge seed <pack-dir>`: put an app pack (a workspace folder: portal.mjs, components/, themes/, assets/) onto an
 * instance that doesn't have its portal yet (.plans/rp-cli.md §4.5).
 *
 * 1. Reads the pack (portal.mjs: app, update set, slug, name; the components, theme and images it carries; the
 *    components it uses but doesn't carry).
 * 2. Preflight on the target: Forge on and compatible, the application exists and you can author in it, the update
 *    set is in progress there (or is created, default "<Portal name> (React Portal)"), React Portal at least the
 *    pack's version, every component the pack uses exists with a build, none of the pack's own components or themes
 *    exist yet, the slug is free (--slug / --name / --app re-target the pack; portal.mjs follows).
 * 3. The plan: the instance's create_portal dry run (an empty draft) and the push the pack becomes (every record and
 *    file new, the draft's portal, Home page and menus overwritten to match the files), shown together with one plan
 *    hash. Nothing is written before the confirmation (--yes; --plan-hash pins a plan someone saw).
 * 4. Confirmed: the update set (when new), the empty draft, the instance in the manifest with an empty base, then a
 *    force push (chunks, one reprocess), all captured in the target update set. Never publishes, never deletes.
 *
 * A re-run finishes a seed whose push stopped part way, and plans nothing once the portal matches the files.
 */

type Run = (fn: (ctx: Ctx) => Promise<void> | void) => (...a: any[]) => Promise<void>;

/** Global Helpers API versions: switching (writes in an app and set), image writes, creating update sets. */
const HELPERS_SWITCH = '1.3.0';
const HELPERS_IMAGES = '1.6.0';
const HELPERS_UPDATE_SETS = '1.7.0';

export interface SeedOptions {
    app?: string;
    updateSet?: string;
    newUpdateSet?: string | boolean;
    slug?: string;
    name?: string;
    out?: string;
    planHash?: string;
    requestId?: string;
}

interface Check {
    level: 'ok' | 'warn' | 'fail';
    message: string;
}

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

/** A component or theme read: the record, or null when the instance has none (404). */
async function readOrNull(client: ForgeClient, path: string, ref: string): Promise<any | null> {
    try {
        return await client.get(path, { ref });
    } catch (e) {
        if (e instanceof ForgeError && (e.status === 404 || e.code === 'not_found')) return null;
        throw e;
    }
}

/** Run fn over items, a few at a time. */
async function pool<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
    const out: R[] = new Array(items.length);
    let i = 0;
    const worker = async () => {
        while (i < items.length) {
            const k = i++;
            out[k] = await fn(items[k]);
        }
    };
    await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
    return out;
}

function isEmptyDir(dir: string): boolean {
    return !existsSync(dir) || readdirSync(dir).length === 0;
}

/** Point the workspace engine at this folder (new workspaces beside it, Prettier from its nearest config). */
function configure(ws: string): void {
    configureWorkspace({
        repo: '',
        apps: dirname(ws),
        prettierConfigFrom: prettierConfigFor(ws),
        tsc: '',
        hostTypes: '',
        typesFrom: '',
    });
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

function pushCounts(r: any): { creates: number; updates: number; deletes: number } {
    const out = { creates: 0, updates: 0, deletes: 0 };
    for (const ch of r.chunks || []) {
        out.creates += (ch.creates || []).length;
        out.updates += (ch.updates || []).length;
        out.deletes += (ch.deletes || []).length;
    }
    return out;
}

function failed(r: any): boolean {
    return !r || !!r.error || !!r.refused || !!r.failed;
}

/* ---------------- The command ---------------- */

export async function seed(ctx: Ctx, packArg: string, o: SeedOptions): Promise<void> {
    const human = !ctx.out.o.json;
    const k = ctx.out.c;
    const pack = resolve(packArg || '.');
    if (!existsSync(join(pack, 'portal.mjs')))
        throw usage(`${rel(pack)} has no portal.mjs: rpforge seed <pack folder> (an app pack or workspace)`);
    const out = o.out ? resolve(o.out) : '';
    if (out && resolve(out) === pack) throw usage('--out must be a different folder than the pack');
    if (out && !isEmptyDir(out))
        throw usage(`--out ${rel(out)} is not empty: the copy goes into an empty or new folder`);
    if (o.slug && !SLUG.test(o.slug))
        throw usage(`--slug ${o.slug}: 2-40 characters, lowercase letters, digits, dashes`);
    if (o.newUpdateSet && o.updateSet) throw usage('--update-set and --new-update-set: pick one');

    const r = resolveFor(ctx);
    const client = new ForgeClient(r.config);
    const instance = r.config.instance;
    const key = instanceKey(instance);
    const envelope = { profile: r.profile || null, instance, pack };

    const inv = await packInventory(pack);
    if (inv.tracked.includes(key) && !out) return resume(ctx, client, pack, key, envelope, o);
    if (inv.tracked.length && !out)
        throw usage(
            `${rel(pack)} already tracks ${inv.tracked.join(', ')}: seed a copy into a new folder with --out <folder> (a workspace keeps one local base)`
        );

    /* ---- preflight ---- */
    const checks: Check[] = [];
    const fail = (m: string) => checks.push({ level: 'fail', message: m });
    const warn = (m: string) => checks.push({ level: 'warn', message: m });
    const okc = (m: string) => checks.push({ level: 'ok', message: m });
    for (const pr of inv.problems) fail(pr);

    const status: any = await step(ctx, `Checking ${instance}`, () => client.get('/status'));
    if (!status.enabled)
        throw new CliError(
            EXIT.incompatible,
            'forge_mcp_disabled',
            `Forge is disabled on ${instance} (${status.property || 'x_312987_portal.forge.mcp.enabled'} is not true)`
        );
    const compat = checkForgeApi(status);
    if (compat.state === 'unknown' || compat.state === 'too-old')
        throw new CliError(
            EXIT.incompatible,
            'incompatible',
            compat.state === 'unknown'
                ? `${instance} runs a React Portal without the Forge API handshake: seed needs a newer React Portal on the instance`
                : compat.message
        );
    if (compat.state === 'too-new') warn(compat.message);
    const caps = status.capabilities || {};
    if (!caps.design || !caps.author)
        fail(`${status.user} needs React Portal author and design access on ${instance} (a developer role)`);
    const helpers = String(status.globalHelpers || '');
    if (!helpers || compareVersions(helpers, HELPERS_SWITCH) < 0)
        throw new CliError(
            EXIT.incompatible,
            'helper_missing',
            `seed needs React Portal Global Helpers ${HELPERS_SWITCH}+ on ${instance} (found ${helpers || 'none'})`
        );
    if (inv.images.length && compareVersions(helpers, HELPERS_IMAGES) < 0)
        fail(`the pack carries images: they need React Portal Global Helpers ${HELPERS_IMAGES}+ (found ${helpers})`);
    const rp = String(status.reactPortal || '');
    if (inv.reactPortal && (!rp || compareVersions(rp, inv.reactPortal) < 0))
        fail(`the pack was made with React Portal ${inv.reactPortal}; ${instance} runs ${rp || 'an unknown version'}`);
    else okc(`React Portal ${rp}${inv.reactPortal ? ` (the pack needs ${inv.reactPortal}+)` : ''}`);

    // The target: application, update set, slug and name.
    const slug = o.slug || inv.slug;
    const name = o.name || inv.name || slug;
    const appWanted = o.app || inv.app;
    if (!appWanted) throw usage('portal.mjs names no app: pass --app <sys_id or scope>');
    const apps = authoringApps(
        ((await step(ctx, 'Reading your applications', () => client.get('/apps', { list: 'authoring' }))) as any).apps
    );
    // By id, `global` (plain Global) or a scope name only one app holds: global applications share the scope `global`.
    const found = findApp(apps, appWanted);
    if (found.ambiguous) throw usage(ambiguousMessage(appWanted, found.ambiguous), { candidates: found.ambiguous });
    const app = found.app;
    if (!app)
        throw new CliError(
            EXIT.failed,
            'no_app',
            `Application ${appWanted} isn't one you can author in on ${instance}${apps.length ? ` (${apps.map((x) => `${x.label}: ${x.kind === 'scoped' ? x.scope : x.id}`).join(', ')})` : ''}: install it first, or pass --app`
        );
    if (app.kind === 'react-portal')
        throw usage(
            "React Portal's own application can't own a seeded portal: pick the app the pack belongs to (--app)"
        );
    const appOverridden = !!o.app && o.app !== inv.app && o.app !== app.id;

    const sets: any[] = (
        (await step(ctx, `Reading ${app.label}'s update sets`, () =>
            client.get('/update-sets', { app: app.id })
        )) as any
    ).sets;
    // Both Global kinds: Default sets are never written (a global application has none; Global Default is refused).
    const offered = offerableSets(sets, app.kind);
    let setRef = '';
    let setName = '';
    let createSet = false;
    const byName = (n: string) => sets.filter((s) => s.id === n || s.name === n);
    if (o.newUpdateSet) {
        setName = typeof o.newUpdateSet === 'string' ? o.newUpdateSet : defaultUpdateSetName(name);
        const hit = byName(setName);
        if (hit.length === 1) {
            setRef = hit[0].id;
            if (setRefusal(hit[0], app)) throw usage(`--new-update-set ${setName}: ${setRefusal(hit[0], app)}`);
            warn(`update set "${setName}" already exists in ${app.label}: the seed uses it`);
        } else createSet = true;
    } else {
        const want = o.updateSet || (appOverridden ? '' : inv.updateSet);
        const hit = want ? byName(want) : [];
        if (hit.length === 1 && setRefusal(hit[0], app))
            throw usage(`${o.updateSet ? '--update-set' : 'portal.mjs updateSet'} ${want}: ${setRefusal(hit[0], app)}`);
        if (hit.length === 1) {
            setRef = hit[0].id;
            setName = hit[0].name;
        } else if (hit.length > 1) throw usage(`Several in-progress update sets of ${app.label} are named "${want}"`);
        else if (o.updateSet)
            throw usage(
                `--update-set ${o.updateSet}: not an in-progress set of ${app.label} (${offered.map((s) => `"${s.name}"`).join(', ') || 'none'}); --new-update-set creates one`
            );
        else {
            const suggested = want || defaultUpdateSetName(name);
            if (!ctx.interactive)
                throw usage(
                    `${want ? `Update set "${want}" isn't` : 'No update set is'} in progress in ${app.label}: pass --new-update-set${want ? ` "${want}"` : ''} (creates "${suggested}") or --update-set <an existing set>`,
                    { updateSets: offered.map((s) => s.name) }
                );
            const v = answered(
                await p.select({
                    message: `Which update set of ${app.label} captures the portal?`,
                    options: [{ value: '__new__', label: `Create "${suggested}"`, hint: 'recommended' }].concat(
                        offered.map((s) => ({
                            value: s.id,
                            label: s.name,
                            hint: [s.isDefault ? 'default' : '', s.createdBy].filter(Boolean).join(', '),
                        }))
                    ),
                    initialValue: '__new__',
                })
            ) as string;
            if (v === '__new__') {
                createSet = true;
                setName = suggested;
            } else {
                setRef = v;
                setName = sets.find((s) => s.id === v).name;
            }
        }
    }
    if (createSet && compareVersions(helpers, HELPERS_UPDATE_SETS) < 0)
        throw new CliError(
            EXIT.incompatible,
            'helper_missing',
            `Creating an update set needs React Portal Global Helpers ${HELPERS_UPDATE_SETS}+ on ${instance} (found ${helpers}): pass --update-set <an existing set>`
        );

    const slugCheck: any = await client.get('/portals/slug-available', { slug });
    if (!slugCheck.available) {
        const why = slugCheck.takenBy
            ? `taken by ${slugCheck.takenBy.name}${slugCheck.takenBy.active ? '' : ' (draft)'}`
            : slugCheck.reason || 'not available';
        fail(`slug "${slug}" is ${why}${slugCheck.suggestion ? `: pass --slug ${slugCheck.suggestion}` : ''}`);
    } else okc(`slug ${slug} is free`);

    // Components and themes: the pack's own must be new; the ones it uses must exist with a build.
    const own = await step(ctx, 'Checking the pack’s components and themes', () =>
        Promise.all([
            pool(inv.components, 6, (c) => readOrNull(client, '/component', c.uid)),
            pool(inv.themes, 4, (t) => readOrNull(client, '/theme', t)),
            pool(inv.dependencies, 6, (u) => readOrNull(client, '/component', u)),
        ])
    );
    const takenComps = inv.components.filter((_c, i) => own[0][i]).map((c) => c.uid);
    if (takenComps.length)
        fail(
            `${plural(takenComps.length, 'component')} of the pack already exist on ${instance} (unique ids are instance-wide): ${takenComps.join(', ')}`
        );
    else if (inv.components.length) okc(`${plural(inv.components.length, 'component')} of the pack are new`);
    const takenThemes = inv.themes.filter((_t, i) => own[1][i]);
    if (takenThemes.length) fail(`theme key(s) already on ${instance}: ${takenThemes.join(', ')}`);
    const missing: string[] = [];
    const unbuilt: string[] = [];
    inv.dependencies.forEach((u, i) => {
        const d = own[2][i];
        if (!d) missing.push(u);
        else if (!d.build || d.build.state !== 'ready') unbuilt.push(`${u} (${d.build ? d.build.state : 'no build'})`);
    });
    if (missing.length) fail(`components the pack uses are missing on ${instance}: ${missing.join(', ')}`);
    if (unbuilt.length) fail(`components the pack uses have no ready build: ${unbuilt.join(', ')}`);
    if (!missing.length && !unbuilt.length && inv.dependencies.length)
        okc(`${plural(inv.dependencies.length, 'component')} the pack uses exist with a build`);

    /* ---- the plan ---- */
    let setPlan: any = null;
    let createPlan: any = {};
    const createBody: Record<string, unknown> = {
        app: app.id,
        name,
        slug,
        source: { kind: 'empty' },
    };
    const blocked = checks.some((c) => c.level === 'fail');
    if (!blocked) {
        if (createSet)
            setPlan = await step(ctx, 'Planning the update set', () =>
                client.post('/write/create_update_set', { app: app.id, name: setName, dryRun: true })
            );
        // A brand-new app has no in-progress set to preview against: plan without one (create/plan-create.ts).
        const planned = await step(ctx, `Planning the draft ${slug} on ${instance}`, () =>
            dryRunCreatePortal(client, {
                app,
                sets,
                setRef: createSet ? '' : setRef,
                newSetName: setName,
                apps,
                body: createBody,
            }).catch((e) => {
                if ((e as any).code === 'no_update_set')
                    throw new CliError(EXIT.failed, 'no_update_set', (e as Error).message);
                throw e;
            })
        );
        createPlan = planned.plan;
    }
    // portal.mjs names a global application by sys_id (its scope name `global` is shared), others by scope name.
    const target = { slug, name, app: portalAppRef(app), updateSet: setName };
    const edits = await retargetPreview(pack, target);
    const planHash = sha256(
        canonicalJson({
            create: createPlan.hash || '',
            fingerprint: inv.fingerprint,
            target: { app: app.id, set: setName, newSet: createSet, slug, name, out: out ? 'copy' : 'in place' },
        })
    ).slice(0, 16);
    const work = out || pack;
    const local: string[] = [];
    if (out) local.push(`copy the pack into ${rel(out)}`);
    if (edits.length) local.push(`portal.mjs: ${edits.join('; ')}`);
    local.push(`track ${key} in ${MANIFEST} with an empty base (${FORGE_DIR}/base)`);

    // The draft's keys as they will be (portal:<target slug>).
    const draftKeys = inv.draftKeys.map((x) => (x.startsWith('portal:') ? `portal:${slug}` : x));
    const pushPlan = {
        creates: {
            records: inv.createKeys.length,
            byKind: Object.fromEntries(
                Object.entries(inv.units).map(([kind, n]) => [
                    kind,
                    n - inv.draftKeys.filter((x) => x.startsWith(kind + ':')).length,
                ])
            ),
            components: inv.components.length,
            sourceFiles: inv.sourceFiles,
            themes: inv.themes,
            images: inv.images,
        },
        overwrites: draftKeys,
        leftAlone: inv.draftLeftovers,
        compiles: inv.components.length,
        reprocess: true,
    };

    if (human) {
        ctx.out.line('');
        ctx.out.line(k.bold(`Seed ${rel(pack)} onto ${instance}`));
        ctx.out.line(
            `  ${k.dim('portal')} ${slug} ("${name}")   ${k.dim('application')} ${appLine(app)}   ${k.dim('update set')} "${setName}"${createSet ? k.yellow(' (new)') : ''}`
        );
        for (const c of checks)
            ctx.out.line(
                `  ${c.level === 'ok' ? k.green('ok  ') : c.level === 'warn' ? k.yellow('warn') : k.red('fail')} ${cliText(c.message)}`
            );
        if (!blocked) {
            ctx.out.line(k.bold('\n1. The empty draft (create_portal, instance dry run)'));
            ctx.out.line('  ' + cliText(createPlan.summary || `Create ${slug}`));
            const dep = plannedDependency(createPlan);
            if (dep) ctx.out.line(`  ${k.cyan('dependency')} ${cliText(dependencyLine(dep))}`);
            for (const w of createPlan.warnings || []) ctx.out.line(`  ${k.yellow('!')} ${cliText(w)}`);
            const counts: Record<string, number> = {};
            for (const c of createPlan.creates || []) {
                const t = String(c.table || '').replace(/^x_312987_portal_/, '');
                counts[t] = (counts[t] || 0) + 1;
            }
            for (const [t, n] of Object.entries(counts)) ctx.out.line(`  ${k.green('+')} ${t} ${n}`);
            if (setPlan) ctx.out.line(`  ${k.green('+')} update set "${setName}" in ${app.label}`);
            ctx.out.line(k.bold('\n2. The pack, force-pushed onto the draft (against an empty base)'));
            const kinds = Object.entries(pushPlan.creates.byKind).filter(([, n]) => n > 0);
            ctx.out.line(
                `  ${k.green('+')} ${kinds.map(([kk, n]) => `${kk} ${n}`).join(', ')}` +
                    `${inv.components.length ? `, component ${inv.components.length} (${inv.sourceFiles} extra source files)` : ''}` +
                    `${inv.themes.length ? `, theme ${inv.themes.join(', ')}` : ''}` +
                    `${inv.images.length ? `, image ${inv.images.length}` : ''}`
            );
            ctx.out.line(`  ${k.cyan('~')} matched to the files: ${draftKeys.join(', ')}`);
            if (inv.draftLeftovers.length)
                ctx.out.line(`  ${k.dim('=')} left as the draft made them: ${inv.draftLeftovers.join(', ')}`);
            ctx.out.line(
                `  compiles ${plural(inv.components.length, 'component')}, then reprocesses the portal once; everything in "${setName}"`
            );
            for (const l of local) ctx.out.line(`  ${k.dim('local')} ${l}`);
            ctx.out.line(k.dim(`  plan ${planHash}`));
        }
    }
    const planned = {
        ...envelope,
        target: { ...target, appId: app.id, updateSetId: setRef || null, newUpdateSet: createSet },
        checks,
        plan: {
            hash: planHash,
            create: createPlan,
            updateSet: setPlan && setPlan.plan,
            push: pushPlan,
            dependencies: inv.dependencies,
            local,
        },
    };
    if (blocked) {
        if (human) ctx.out.line(k.red('\nNot seeded: fix the failed checks first.'));
        ctx.out.result('seed', { ...planned, dryRun: true, refused: true }, false);
        process.exitCode = EXIT.failed;
        return;
    }
    if (o.planHash && o.planHash !== planHash) {
        if (human) ctx.out.line(k.red(`\n--plan-hash ${o.planHash} is not this plan (${planHash}): review it again`));
        ctx.out.result('seed', { ...planned, dryRun: true, refused: true, reason: 'plan_changed' }, false);
        process.exitCode = EXIT.failed;
        return;
    }
    const hint = `rpforge seed ${rel(pack)}${o.slug ? ` --slug ${slug}` : ''}${o.name ? ` --name "${name}"` : ''}${o.app ? ` --app ${appRefOf(app)}` : ''}${createSet ? ` --new-update-set "${setName}"` : o.updateSet ? ` --update-set "${setName}"` : ''}${o.out ? ` --out ${rel(out)}` : ''} --yes --plan-hash ${planHash}`;
    if (r.config.forceDryRun) {
        if (human) ctx.out.line(k.yellow('\nDry run only (--dry-run / FORGE_DRY_RUN): nothing written.'));
        ctx.out.result('seed', { ...planned, dryRun: true, next: hint });
        return;
    }
    if (!ctx.interactive && !ctx.opts.yes) {
        if (human) ctx.out.line(`\nTo seed it: ${hint}`);
        ctx.out.result('seed', { ...planned, dryRun: true, next: hint });
        return;
    }
    if (ctx.interactive && !ctx.opts.yes) {
        const go = answered(
            await p.confirm({
                message: `Create the draft ${slug} and push the pack to ${key} (${app.label}, "${setName}")?`,
                initialValue: false,
            })
        );
        if (!go) {
            ctx.out.line('Nothing written.');
            ctx.out.result('seed', { ...planned, dryRun: true, cancelled: true, next: hint });
            return;
        }
    }

    /* ---- the writes ---- */
    let createdSet: any = null;
    if (createSet) {
        const made: any = await step(ctx, `Creating the update set "${setName}"`, () =>
            client.post('/write/create_update_set', { app: app.id, name: setName, dryRun: false })
        );
        createdSet = made.result && made.result.updateSet;
        if (!createdSet || !createdSet.id)
            throw new CliError(EXIT.failed, 'update_set_failed', 'The update set was not created');
        setRef = createdSet.id;
    }
    const requestId = o.requestId || randomUUID();
    // A provisional plan (made before the set existed) is planned again against the new set and compared first.
    const createHash = await confirmCreatePlan(client, {
        planHash: String(createPlan.hash || ''),
        app,
        setRef,
        body: createBody,
    }).catch((e) => {
        throw new CliError(EXIT.failed, String((e as any).code || 'plan_changed'), (e as Error).message);
    });
    const real: any = await step(ctx, `Creating the draft ${slug}`, () =>
        client.post('/write/create_portal', {
            ...createBody,
            updateSet: setRef,
            dryRun: false,
            requestId,
            planHash: createHash,
        })
    );
    const created = real.result || {};
    if (!created.id) throw new CliError(EXIT.failed, 'create_failed', 'The draft portal was not created', real);

    if (out) {
        mkdirSync(out, { recursive: true });
        cpSync(pack, out, {
            recursive: true,
            filter: (src) => {
                const r0 = relative(pack, src).split(sep);
                return !(r0[0] === FORGE_DIR || r0[0] === '.git' || r0[0] === 'node_modules' || r0[0] === MANIFEST);
            },
        });
        // The copy keeps the pack's ignore and images lists, not its instances.
        const m = readManifest(pack);
        if (m) await writeManifest(out, { ...m, instances: {} });
    }
    configure(work);
    const retargeted = await retargetPortal(work, target);
    await trackEmpty(
        work,
        {
            url: instance,
            app: manifestApp(app),
            updateSet: { name: setName, id: setRef },
            portal: { slug, id: created.id },
            reactPortal: rp,
            syncedAt: new Date().toISOString(),
            syncedBy: 'seed',
            user: String(status.user || ''),
        },
        key
    );
    const pushed = await pushPhase(ctx, client, work, key, true, true);
    const preview: any = await client.get('/preview', { portal: slug }).catch(() => null);
    const ok = !failed(pushed.real);
    if (human) {
        ctx.out.line('');
        ctx.out.line(ok ? k.green(`Seeded ${slug} ("${name}") as a draft on ${key}`) : k.red(`The push stopped`));
        if (createdSet) ctx.out.line(`  update set "${createdSet.name}" created in ${app.label}`);
        if (created.session) ctx.out.line(k.dim(`  session: ${created.session}`));
        for (const c of retargeted.changed) ctx.out.line(k.dim(`  portal.mjs ${c}`));
        if (preview && preview.studioUrl) ctx.out.line(`  Studio: ${preview.studioUrl}`);
        ctx.out.line(`  folder: ${rel(work)}`);
        if (!ok)
            ctx.out.line(`  The draft and the folder are fine: run the same rpforge seed again to finish the push.`);
        ctx.out.line(k.dim('  Publish it in Studio (Portals) when it is ready; rpforge never publishes.'));
    }
    ctx.out.result(
        'seed',
        {
            ...planned,
            dryRun: false,
            updateSet: createdSet || { id: setRef, name: setName },
            created,
            folder: work,
            portalMjs: retargeted.changed,
            push: pushed.real,
            pushPlan: pushed.dry,
            studioUrl: preview ? preview.studioUrl : null,
            next: ok ? [`cd ${rel(work)}`, 'rpforge status'] : [`rpforge seed ${rel(work)}`],
        },
        ok
    );
    if (!ok) process.exitCode = EXIT.failed;
}

/**
 * The push half: the engine's dry run (force for a seed against its empty base), then the real push of exactly that
 * plan. `confirmed`: the user already accepted the seed plan; otherwise this asks (or needs --yes).
 */
async function pushPhase(
    ctx: Ctx,
    client: ForgeClient,
    ws: string,
    key: string,
    force: boolean,
    confirmed: boolean,
    planHash?: string
): Promise<{ dry: any; real: any; stopped?: string }> {
    const human = !ctx.out.o.json;
    const k = ctx.out.c;
    configure(ws);
    let dry: any;
    try {
        dry = await step(ctx, `Planning the push of ${rel(ws)} to ${key}`, () =>
            enginePush(client, { workspace: ws, force, dryRun: true })
        );
    } catch (e) {
        // The draft and the folder stay as they are: a re-run plans the push again.
        const err = e as ForgeError;
        if (human) ctx.out.line(k.red('the push plan failed: ' + cliText(err.message || String(e))));
        return { dry: null, real: { refused: true, reason: err.message || String(e), code: err.code } };
    }
    if (dry.refused || (dry.problems && dry.problems.length)) {
        if (human) {
            if (dry.refused) ctx.out.line(k.red('refused: ' + cliText(dry.reason)));
            for (const pr of dry.problems || []) ctx.out.line(k.red('  ✗ ' + cliText(pr)));
        }
        return {
            dry,
            real: { refused: true, reason: dry.reason || 'the push plan has problems', problems: dry.problems },
        };
    }
    if (human) renderPlan(ctx.out, dry);
    if (dry.nothingToPush) return { dry, real: { nothingToPush: true, dryRun: false, status: dry.status } };
    const c = pushCounts(dry);
    if (c.deletes) return { dry, real: { refused: true, reason: 'a seed push never deletes, and this plan does' } };
    if (planHash && planHash !== dry.planHash)
        return { dry, real: { refused: true, reason: `--plan-hash ${planHash} is not this plan (${dry.planHash})` } };
    if (!confirmed) {
        if (ctx.opts.dryRun || process.env.FORGE_DRY_RUN) return { dry, real: null, stopped: 'dry-run' };
        if (!ctx.interactive && !ctx.opts.yes) return { dry, real: null, stopped: 'needs --yes' };
        if (ctx.interactive && !ctx.opts.yes) {
            const go = answered(
                await p.confirm({
                    message: `Push ${c.creates} create(s) and ${c.updates} update(s) to ${key}?`,
                    initialValue: false,
                })
            );
            if (!go) return { dry, real: null, stopped: 'cancelled' };
        }
    }
    let real: any;
    try {
        real = await step(
            ctx,
            `Pushing to ${key} (${plural(c.creates, 'create')}, ${plural(c.updates, 'update')})`,
            () => enginePush(client, { workspace: ws, force, dryRun: false, planHash: dry.planHash })
        );
    } catch (e) {
        const err = e as ForgeError;
        real = { failed: { chunk: 0, of: 0, code: err.code, message: err.message || String(e) } };
    }
    if (human) {
        if (real.failed)
            ctx.out.line(
                k.red(`failed in chunk ${real.failed.chunk} of ${real.failed.of}: ${cliText(real.failed.message)}`)
            );
        else if (real.refused) ctx.out.line(k.red('refused: ' + cliText(real.reason)));
        else {
            ctx.out.line(k.green(`pushed ${real.pushed} record(s)/file(s)`) + k.dim(` (plan ${real.planHash})`));
            if (real.status)
                ctx.out.line(
                    real.status.clean ? k.green('status: clean') : `status: ${JSON.stringify(real.status.counts)}`
                );
        }
    }
    if (!failed(real) && force) await markSeeded(ws, key);
    return { dry, real };
}

/** A pack that already tracks this instance: finish a stopped seed, or confirm there's nothing left. */
async function resume(
    ctx: Ctx,
    client: ForgeClient,
    ws: string,
    key: string,
    envelope: Record<string, unknown>,
    o: SeedOptions
): Promise<void> {
    const human = !ctx.out.o.json;
    const k = ctx.out.c;
    for (const f of ['slug', 'name', 'app', 'updateSet', 'newUpdateSet', 'out'] as const)
        if (o[f])
            throw usage(
                `${rel(ws)} already tracks ${key}: --${f.replace(/[A-Z]/g, (x) => '-' + x.toLowerCase())} doesn't apply (seed a copy with --out)`
            );
    const mark = seedMark(ws, key);
    const finishing = !!mark && !mark.done;
    if (human)
        ctx.out.line(
            finishing
                ? k.bold(`${rel(ws)}: the seed onto ${key} stopped part way; finishing the push`)
                : k.bold(`${rel(ws)} is already on ${key}`)
        );
    const r = await pushPhase(ctx, client, ws, key, finishing, false, o.planHash);
    const nothing = !!(r.real && r.real.nothingToPush);
    if (human) {
        if (nothing) ctx.out.line(k.green('Nothing to push: the portal matches the files.'));
        else if (r.stopped === 'needs --yes')
            ctx.out.line(`To push it: rpforge seed ${rel(ws)} --yes --plan-hash ${r.dry.planHash}`);
        else if (r.stopped === 'dry-run') ctx.out.line(k.yellow('Dry run only: nothing written.'));
        else if (!finishing && !r.stopped && !nothing && !failed(r.real)) ctx.out.line(k.green('Pushed.'));
    }
    const bad = !!r.real && failed(r.real);
    ctx.out.result(
        'seed',
        {
            ...envelope,
            resumed: true,
            finishing,
            nothingToPush: nothing,
            pushPlan: r.dry,
            push: r.real,
            stopped: r.stopped,
            next:
                r.stopped === 'needs --yes' ? `rpforge seed ${rel(ws)} --yes --plan-hash ${r.dry.planHash}` : undefined,
        },
        !bad
    );
    if (bad) process.exitCode = EXIT.failed;
}

/* ---------------- Registration ---------------- */

export function registerSeed(program: Command, run: Run): void {
    const cmd = program
        .command('seed')
        .argument('<pack>', 'the app pack folder (portal.mjs, components/, themes/, assets/)')
        .description(
            "Put an app pack onto an instance that doesn't have its portal yet: preflight, one plan (the empty draft plus the push), then the draft and a force push, all in the target update set. Never publishes, never deletes; a re-run finishes or plans nothing"
        )
        .option('--app <scope>', "the owning application (default: portal.mjs's app)")
        .option('--update-set <name>', 'an in-progress update set of that application (name or sys_id)')
        .option('--new-update-set [name]', 'create the update set (default "<Portal name> (React Portal)")')
        .option('--slug <slug>', "the portal slug on the target (default: portal.mjs's)")
        .option('--name <name>', "the portal name on the target (default: portal.mjs's)")
        .option(
            '--out <folder>',
            'seed a copy of the pack in this new folder (needed when the pack tracks another instance)'
        )
        .option('--plan-hash <hash>', 'seed only if the plan is still this one (from an earlier run)')
        .option('--request-id <id>', 'idempotency key for the create: a retry with the same id replays');
    cmd.action(run((ctx) => seed(ctx, cmd.processedArgs[0], cmd.opts() as SeedOptions)));
}
