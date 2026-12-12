import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import * as p from '@clack/prompts';
import { ForgeClient } from '@quixomatic/rpf-core/client.ts';
import { checkForgeApi } from '@quixomatic/rpf-core/compat.ts';
import { COMPONENT_ID_RE } from '@quixomatic/rpf-core/create/component-id.ts';
import { prettierrcText } from '@quixomatic/rpf-core/create/init.ts';
import { configureWorkspace } from '@quixomatic/rpf-core/workspace/layout.ts';
import { pull as enginePull } from '@quixomatic/rpf-core/workspace/pull.ts';
import { readProfiles } from '@quixomatic/rpf-core/profiles/profiles.ts';
import { CliError, EXIT, usage } from '#src/out.ts';
import { resolveFor, type Ctx } from '#src/context.ts';
import { answered } from './auth.ts';
import { prettierConfigFor } from './workspace.ts';
import { nearestProject, syncSkills } from './skills.ts';
import { KINDS, writeNewComponent, type Kind } from './new.ts';
import { rel, renderPull } from '#src/render.ts';
import { findApp, isGlobalKind, suggestNamespace } from '@quixomatic/rpf-core/apps.ts';
import { appLine, authoringApps, namedSet, pickApp, pickNamespace, setChoices } from './app-pick.ts';

/**
 * `rpforge init --component`: a component-only workspace (.plans/component-workspaces.md §3). Asks the owning
 * application (never React Portal; a scoped app, a global application or plain Global), the component namespace for
 * the two Global kinds, and the update set pushes write into (pick one or create one; never a Default set of a
 * Global kind), then
 * pulls existing components of that app (--pull) and / or scaffolds a new one (--new), into a folder with the usual
 * extras. Writes nothing to the instance except a new update set when asked for one (planned first; --dry-run stops
 * after the plan).
 */

/** The Forge feature a component workspace needs on the instance (GET /status features). */
export const COMPONENT_FEATURE = 'component-workspaces';
/** Global Helpers versions: switching (pushes into an app + set) and creating update sets. */
const HELPERS_SWITCH = '1.3.0';
const HELPERS_UPDATE_SETS = '1.7.0';

export interface ComponentInitOptions {
    app?: string;
    /** The workspace's component namespace (required for global applications and plain Global). */
    namespace?: string;
    updateSet?: string;
    newUpdateSet?: string | boolean;
    pull?: string;
    new?: string;
    kind?: string;
    name?: string;
    out?: string;
    prettierrc?: boolean;
    gitignore?: boolean;
    git?: boolean;
    readme?: boolean;
    skills?: boolean;
    /** false (--no-tsconfig): no tsconfig.json (the editor types under .forge/types are still written). */
    tsconfig?: boolean;
}

/** Compares dotted versions (missing parts are 0). */
function cmpVersion(a: string, b: string): number {
    const x = a.split('.').map((n) => parseInt(n, 10) || 0);
    const y = b.split('.').map((n) => parseInt(n, 10) || 0);
    for (let i = 0; i < Math.max(x.length, y.length); i++)
        if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
    return 0;
}

/** A comma-separated id list, validated (<namespace>/<key>). */
export function componentIds(v: string | undefined, flag: string): string[] {
    const out: string[] = [];
    for (const s of String(v || '').split(',')) {
        const id = s.trim().replace(/^@/, '');
        if (!id) continue;
        if (!COMPONENT_ID_RE.test(id)) throw usage(`${flag} ${id}: give <namespace>/<key>`);
        if (!out.includes(id)) out.push(id);
    }
    return out;
}

/** The default folder name of a component workspace: the app scope without its vendor prefix, plus -components. */
export function defaultComponentFolder(scope: string): string {
    const base =
        scope
            .replace(/^x_[a-z0-9]+_/, '')
            .replace(/[^a-z0-9-]+/g, '-')
            .replace(/^-+|-+$/g, '') || 'app';
    return `${base}-components`;
}

/** A spinner on a terminal, a progress line otherwise. */
async function step<T>(ctx: Ctx, label: string, fn: () => Promise<T>): Promise<T> {
    if (!ctx.interactive || ctx.out.o.json || ctx.out.o.quiet) {
        if (!ctx.out.o.quiet) ctx.out.info(label + '…');
        return fn();
    }
    const s = p.spinner();
    s.start(label);
    try {
        const r = await fn();
        s.stop(label);
        return r;
    } catch (e) {
        s.stop(label + ' (failed)');
        throw e;
    }
}

export async function initComponent(ctx: Ctx, o: ComponentInitOptions): Promise<void> {
    const human = !ctx.out.o.json;
    const k = ctx.out.c;
    let pullIds = componentIds(o.pull, '--pull');
    const newIds = componentIds(o.new, '--new');
    if (newIds.length > 1) throw usage('--new takes one component id (add more later with rpforge new component)');
    if (o.kind && !(KINDS as readonly string[]).includes(o.kind))
        throw usage(`--kind ${o.kind}: one of ${KINDS.join(', ')}`);
    if (o.updateSet && o.newUpdateSet) throw usage('--update-set and --new-update-set: give one');
    if (!ctx.interactive && !o.app) throw usage('missing: --app (the application the components belong to)');
    if (!ctx.interactive && !o.updateSet && !o.newUpdateSet)
        throw usage('missing: --update-set <name> or --new-update-set [name]');
    if (ctx.interactive) p.intro(k.bold('React Portal') + k.dim('  rpforge init --component'));

    /* ---- profile ---- */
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
    // --kind here is the new component's kind, not the global one-off sign-in kind that shares the flag.
    const r = resolveFor({ ...ctx, opts: { ...ctx.opts, kind: undefined } }, profileName);
    const client = new ForgeClient(r.config);
    const instance = r.config.instance;

    /* ---- preflight ---- */
    const status: any = await step(ctx, `Checking ${instance}`, () => client.get('/status'));
    if (!status.enabled)
        throw new CliError(EXIT.incompatible, 'forge_mcp_disabled', `Forge is disabled on ${instance}`);
    if (!status.capabilities || !status.capabilities.author)
        throw new CliError(EXIT.failed, 'forbidden', `${status.user} has no React Portal author access on ${instance}`);
    const compat = checkForgeApi(status);
    if (compat.state === 'too-old') throw new CliError(EXIT.incompatible, 'incompatible', compat.message);
    if (!Array.isArray(status.features) || !status.features.includes(COMPONENT_FEATURE))
        throw new CliError(
            EXIT.incompatible,
            'incompatible',
            `${instance}'s React Portal (${status.reactPortal || 'unknown'}) has no component workspaces yet: update React Portal there`
        );
    const helpers = String(status.globalHelpers || '');
    if (!helpers || cmpVersion(helpers, HELPERS_SWITCH) < 0)
        throw new CliError(
            EXIT.incompatible,
            'helper_missing',
            `Component pushes need React Portal Global Helpers ${HELPERS_SWITCH}+ on ${instance} (found ${helpers || 'none'})`
        );

    /* ---- application ---- */
    const listed: any[] =
        ((await step(ctx, 'Reading your applications', () => client.get('/apps', { list: 'authoring' }))) as any)
            .apps || [];
    // React Portal itself can't hold a component workspace.
    const apps = authoringApps(listed, false);
    if (!apps.length)
        throw new CliError(EXIT.failed, 'no_apps', `${status.user} can't author in any application on ${instance}`);
    if (o.app && findApp(authoringApps(listed), o.app).app?.kind === 'react-portal')
        throw usage(`--app ${o.app}: React Portal itself can't hold a component workspace`);
    const app = await pickApp(client, apps, o.app || '', {
        message: 'Which application do the components belong to?',
    });
    const namespace = await pickNamespace(ctx, app, authoringApps(listed), o.namespace);

    /* ---- update set ---- */
    const sets: any[] =
        (
            (await step(ctx, `Reading ${app.label}'s update sets`, () =>
                client.get('/update-sets', { app: app.id })
            )) as any
        ).sets || [];
    let setRef = '';
    let newSetName =
        typeof o.newUpdateSet === 'string' ? o.newUpdateSet : o.newUpdateSet ? `${app.name} components (rpf)` : '';
    if (o.updateSet) {
        setRef = namedSet(sets, app, o.updateSet).id;
    } else if (!newSetName) {
        const canCreate = cmpVersion(helpers, HELPERS_UPDATE_SETS) >= 0;
        // Both Global kinds: Default sets are never offered and nothing is pre-selected but the user's own set.
        const choice = setChoices(sets, app);
        const options = choice.sets.map((s) => ({
            value: s.id,
            label: s.name,
            hint: [s.isDefault ? 'default' : '', s.remembered ? 'yours' : ''].filter(Boolean).join(', '),
        }));
        if (canCreate) options.push({ value: '__new__', label: 'Create a new update set', hint: '' });
        if (!options.length)
            throw new CliError(
                EXIT.failed,
                'no_update_set',
                `${app.label} has no ${isGlobalKind(app) ? 'named ' : ''}in-progress update set (create one first)`
            );
        const v = answered(
            await p.select({
                message: 'Which update set captures the components?',
                options,
                initialValue: choice.initial,
            })
        ) as string;
        if (v === '__new__')
            newSetName = answered(
                await p.text({
                    message: 'Update set name',
                    initialValue: `${app.name} components (rpf)`,
                    validate: (x) => (String(x || '').trim() ? undefined : 'Required'),
                })
            ).trim();
        else setRef = v;
    }
    if (newSetName && cmpVersion(helpers, HELPERS_UPDATE_SETS) < 0)
        throw new CliError(
            EXIT.incompatible,
            'helper_missing',
            `Creating an update set needs Global Helpers ${HELPERS_UPDATE_SETS}+ (found ${helpers})`
        );

    /* ---- what to start with ---- */
    if (ctx.interactive && !pullIds.length && !newIds.length) {
        const start = answered(
            await p.select({
                message: 'Start with',
                options: [
                    { value: 'pull', label: 'Existing components of ' + app.label },
                    { value: 'new', label: 'A new component' },
                    { value: 'none', label: 'Nothing yet (rpforge new component / rpforge pull --component later)' },
                ],
            })
        ) as string;
        if (start === 'pull') {
            let existing: any[] = [];
            try {
                existing = await client.tableRead(
                    'x_312987_portal_component',
                    `sys_scope=${app.id}^active=true^ORDERBYunique_id`,
                    ['unique_id', 'name', 'kind'],
                    500
                );
            } catch {
                existing = [];
            }
            if (existing.length)
                pullIds = answered(
                    await p.multiselect({
                        message: 'Which components?',
                        options: existing.map((c: any) => ({
                            value: String(c.unique_id),
                            label: `${c.name} (${c.unique_id})`,
                            hint: c.kind,
                        })),
                        required: true,
                    })
                ) as string[];
            else
                pullIds = componentIds(
                    answered(
                        await p.text({
                            message: 'Component ids (comma-separated <namespace>/<key>)',
                            validate: (x) => (String(x || '').trim() ? undefined : 'Required'),
                        })
                    ),
                    'components'
                );
        } else if (start === 'new') {
            const id = answered(
                await p.text({
                    message: 'New component id (<namespace>/<key>)',
                    placeholder: `${namespace || suggestNamespace(app) || 'acme'}/my-widget`,
                    validate: (x) => (COMPONENT_ID_RE.test(String(x || '').trim()) ? undefined : '<namespace>/<key>'),
                })
            ).trim();
            newIds.push(id);
            if (!o.kind)
                o.kind = answered(
                    await p.select({
                        message: 'Kind',
                        options: KINDS.map((x) => ({ value: x, label: x })),
                        initialValue: 'widget',
                    })
                ) as string;
        }
    }

    /* ---- folder ---- */
    let folder = o.out ? resolve(o.out) : '';
    if (!folder) {
        const base = ctx.opts.dir
            ? resolve(ctx.opts.dir)
            : existsSync(join(process.cwd(), 'apps'))
              ? join(process.cwd(), 'apps')
              : process.cwd();
        let name = o.name || defaultComponentFolder(namespace || suggestNamespace(app) || app.scope);
        if (ctx.interactive && !o.name)
            name = answered(
                await p.text({
                    message: 'Folder',
                    initialValue: name,
                    validate: (x) =>
                        /^[a-z][a-z0-9-]*$/.test(String(x || '')) ? undefined : 'lowercase letters, digits and -',
                })
            );
        folder = join(base, name);
    }
    if (existsSync(folder) && readdirSync(folder).length)
        throw usage(`${rel(folder)} is not empty: pick a new folder (--out)`);

    /* ---- plan ---- */
    const plan: string[] = [];
    if (newSetName) plan.push(`create the update set "${newSetName}" in ${app.label}`);
    plan.push(
        `a component workspace for ${appLine(app)} in ${rel(folder) || folder}${namespace ? ` (namespace ${namespace})` : ''}`
    );
    if (pullIds.length) plan.push(`pull ${pullIds.join(', ')}`);
    if (newIds.length)
        plan.push(`scaffold ${newIds[0]} (${o.kind || 'widget'}), created on the instance by rpforge push`);
    if (ctx.opts.dryRun) {
        let setPlan: any = null;
        if (newSetName)
            setPlan = await client.post('/write/create_update_set', { app: app.id, name: newSetName, dryRun: true });
        if (human) for (const l of plan) ctx.out.line('  ' + l);
        ctx.out.result('init', {
            kind: 'component',
            dryRun: true,
            instance,
            app,
            plan,
            updateSetPlan: setPlan ? setPlan.plan || setPlan : undefined,
        });
        return;
    }
    if (newSetName) {
        const made: any = await step(ctx, `Creating the update set "${newSetName}"`, () =>
            client.post('/write/create_update_set', { app: app.id, name: newSetName, dryRun: false })
        );
        const created = made.result && made.result.updateSet;
        if (!created || !created.id)
            throw new CliError(EXIT.failed, 'update_set_failed', 'The update set was not created');
        setRef = created.id;
    }

    /* ---- pull + scaffold + extras ---- */
    mkdirSync(folder, { recursive: true });
    configureWorkspace({
        repo: '',
        apps: dirname(folder),
        prettierConfigFrom: o.prettierrc === false ? prettierConfigFor(folder) : '',
        tsc: '',
        hostTypes: '',
        typesFrom: '',
    });
    const pulled: any = await step(ctx, `Pulling into ${rel(folder) || folder}`, () =>
        enginePull(client, {
            app: app.id,
            components: pullIds,
            out: folder,
            updateSet: setRef,
            mode: 'fresh',
            namespace: namespace || undefined,
            tsconfig: o.tsconfig !== false,
        })
    );
    const files: string[] = [];
    if (pulled.types && pulled.types.tsconfig === 'written') files.push('tsconfig.json');
    if (newIds.length) {
        const made = await writeNewComponent(folder, newIds[0], (o.kind || 'widget') as Kind);
        files.push(...made);
    }
    if (o.prettierrc !== false) {
        writeFileSync(join(folder, '.prettierrc.json'), prettierrcText());
        files.push('.prettierrc.json');
    }
    if (o.gitignore !== false) {
        writeFileSync(join(folder, '.gitignore'), '.forge/\nnode_modules/\n.plans/\nreferences/\n');
        files.push('.gitignore');
    }
    if (o.readme !== false) {
        writeFileSync(
            join(folder, 'README.md'),
            `# ${app.name} components\n\nA React Portal component workspace (application ${appLine(app)}) on ${instance}. Pushes write into the update set recorded in forge.workspace.json.\n\n` +
                '```bash\nrpforge dev               # the component stage: options, params, theme, light / dark, widths\nrpforge new component     # another component\nrpforge pull --component  # bring existing components of the app in\nrpforge status            # what changed, here and on the instance\nrpforge check             # format, lint, compile, the push dry run\nrpforge push              # dry run, then the confirmed push\n```\n'
        );
        files.push('README.md');
    }
    if (o.git !== false) {
        const g = spawnSync('git', ['init', '-q'], { cwd: folder, encoding: 'utf8', windowsHide: true });
        if (g.status === 0) files.push('.git/');
        else ctx.out.info(k.yellow('warn ') + 'git init failed: ' + String(g.stderr || g.error || '').trim());
    }
    if (o.skills !== false) {
        try {
            const sk = syncSkills(join(nearestProject(folder), '.claude', 'skills'), { mode: 'install' });
            files.push(`${rel(sk.root)} (${sk.skills.map((s) => s.name).join(', ')})`);
        } catch (e) {
            ctx.out.info(k.yellow('warn ') + 'skills install failed: ' + ((e as Error).message || e));
        }
    }
    const next = [`cd ${rel(folder) || folder}`, 'rpforge dev', 'rpforge check', 'rpforge push'];
    if (human) {
        ctx.out.line('');
        ctx.out.line(
            k.green(`Component workspace for ${app.label} ready`) +
                k.dim(` (update set ${pulled.updateSet ? `"${pulled.updateSet.name}"` : setRef})`)
        );
        ctx.out.line(`  folder: ${rel(folder) || folder}`);
        renderPull(ctx.out, pulled);
        for (const f of files) ctx.out.line(k.dim(`  wrote ${f}`));
        ctx.out.line(`  next: ${next.join(' · ')}`);
    }
    ctx.out.result('init', {
        kind: 'component',
        dryRun: false,
        instance,
        app,
        folder,
        updateSet: pulled.updateSet,
        pull: pulled,
        files,
        next,
    });
    if (ctx.interactive) p.outro('Done.');
}
