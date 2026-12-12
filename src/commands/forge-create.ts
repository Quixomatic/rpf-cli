import { writeNewComponent, type Kind } from './new.ts';
import { COMPONENT_FEATURE } from './init-component.ts';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { ForgeClient } from '@quixomatic/rpf-core/client.ts';
import { checkForgeApi } from '@quixomatic/rpf-core/compat.ts';
import { configProblem } from '@quixomatic/rpf-core/config.ts';
import { contrastSummary, tokensFromColor, type ThemeTokens } from '@quixomatic/rpf-core/color/theme.ts';
import { configureWorkspace } from '@quixomatic/rpf-core/workspace/layout.ts';
import { pull as enginePull } from '@quixomatic/rpf-core/workspace/pull.ts';
import { readProfiles, resolveConfig } from '@quixomatic/rpf-core/profiles/profiles.ts';
import {
    answersProblems,
    createRequest,
    invalidAnswers,
    prettierrcText,
    slugFromName,
    type InitAnswers,
} from '@quixomatic/rpf-core/create/init.ts';
import { confirmCreatePlan, dryRunCreatePortal } from '@quixomatic/rpf-core/create/plan-create.ts';
import {
    ambiguousMessage,
    appLabel,
    findApp,
    isGlobalKind,
    namespaceProblemFor,
    plannedDependency,
    setRefusal,
    withKind,
    type AppLike,
} from '@quixomatic/rpf-core/apps.ts';
import { prettierConfigFor } from './workspace.ts';
import { nearestProject, syncSkills } from './skills.ts';
import { VERSION } from '#src/version.ts';

/**
 * Forge's new-project wizard (design §3.2) on the same steps and functions as `rpf init` (init.ts) and `rpf pull`:
 * preflight, the instance lists, the slug check, the brand-color theme, the dry-run plan, then create + pull +
 * extras. Non-interactive: the wizard in the browser asks the questions, this module only answers and runs them.
 * Injected into the Forge server as `ForgeCore.create` (forge-app/src/server/core.ts CreateApi).
 *
 * Nothing writes to the instance before `create`, which runs only the plan the user approved (its planHash, with a
 * requestId for idempotent retries).
 */

/** The Global Helpers versions init needs: switching (create in an app + set), and creating update sets. */
const HELPERS_SWITCH = '1.3.0';
const HELPERS_UPDATE_SETS = '1.7.0';

/** The local extras the wizard offers (init's "Also write"). */
export interface Extras {
    prettierrc: boolean;
    gitignore: boolean;
    readme: boolean;
    skills: boolean;
    git: boolean;
}

/** A refusal the wizard shows at the Instance step with its fix (init's exit codes, as codes). */
function refusal(code: string, message: string): Error {
    return Object.assign(new Error(message), { code });
}

/** Numeric semver compare of x.y.z strings (-1, 0, 1). */
function cmpVersion(a: string, b: string): number {
    const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
    const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
    for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) < (pb[i] || 0) ? -1 : 1;
    return 0;
}

/**
 * A Forge API client for a named profile.
 * @throws with `code: 'no_profile'` when the profile is missing or incomplete
 */
function clientFor(profile: string): { client: ForgeClient; instance: string } {
    const r = resolveConfig(
        { profile: profile || undefined, profiles: readProfiles() },
        { clientVersion: `rpforge/${VERSION}` }
    );
    const problem = configProblem(r.config);
    if (problem) throw refusal('no_profile', problem);
    return { client: new ForgeClient(r.config), instance: r.config.instance };
}

/** Whether a folder is missing or empty (init pulls only into those). */
function isEmptyDir(dir: string): boolean {
    return !existsSync(dir) || readdirSync(dir).length === 0;
}

/** Whether a folder sits inside a git repository (then `git init` is not offered). */
function insideGitRepo(dir: string): boolean {
    let d = resolve(dir);
    for (;;) {
        if (existsSync(join(d, '.git'))) return true;
        const up = dirname(d);
        if (up === d) return false;
        d = up;
    }
}

/** init's per-table counts of a plan's creates (`x_312987_portal_` dropped). */
function groupCounts(creates: { table: string }[]): [string, number][] {
    const counts: Record<string, number> = {};
    for (const c of creates || []) {
        const t = String(c.table || '').replace(/^x_312987_portal_/, '');
        counts[t] = (counts[t] || 0) + 1;
    }
    return Object.entries(counts);
}

/**
 * Pulls a portal into an empty folder with the workspace style set up as init does it, then writes the extras
 * (a .prettierrc.json written before the pull would make the pull adopt the folder).
 * @returns the pull result and the files written
 */
async function pullInto(
    client: ForgeClient,
    o: {
        portal?: string;
        /** A component workspace: the app and its components instead of a portal. */
        app?: string;
        components?: string[];
        folder: string;
        updateSet: string;
        extras: Extras;
        readme?: string;
        retry?: boolean;
        /** The workspace's component namespace (forge.workspace.json; global applications and plain Global). */
        namespace?: string;
    },
    step: (s: string) => void
): Promise<{ pull: Record<string, unknown>; files: string[] }> {
    mkdirSync(o.folder, { recursive: true });
    configureWorkspace({
        repo: '',
        apps: dirname(o.folder),
        prettierConfigFrom: o.extras.prettierrc ? '' : prettierConfigFor(o.folder),
        tsc: '',
        hostTypes: '',
        typesFrom: '',
    });
    step(`Pulling ${o.portal || (o.components || []).join(', ') || 'the component workspace'} into ${o.folder}`);
    // A retry after a pull that stopped part way adopts what it left (auto); a first pull wants an empty folder.
    const pulled = await enginePull(client, {
        ...(o.portal ? { portal: o.portal } : { app: o.app, components: o.components || [] }),
        out: o.folder,
        updateSet: o.updateSet,
        mode: o.retry ? 'auto' : 'fresh',
        namespace: o.namespace || undefined,
    });
    const files: string[] = [];
    if (o.extras.prettierrc) {
        writeFileSync(join(o.folder, '.prettierrc.json'), prettierrcText());
        files.push('.prettierrc.json');
    }
    if (o.extras.gitignore) {
        writeFileSync(join(o.folder, '.gitignore'), '.forge/\nnode_modules/\n.plans/\nreferences/\n');
        files.push('.gitignore');
    }
    if (o.extras.readme && o.readme) {
        writeFileSync(join(o.folder, 'README.md'), o.readme);
        files.push('README.md');
    }
    if (o.extras.git) {
        step('git init');
        const g = spawnSync('git', ['init', '-q'], { cwd: o.folder, encoding: 'utf8', windowsHide: true });
        if (g.status === 0) files.push('.git/');
        else step(`git init failed: ${String(g.stderr || g.error || '').trim()}`);
    }
    if (o.extras.skills) {
        step('Installing the agent skills');
        try {
            const r = syncSkills(join(nearestProject(o.folder), '.claude', 'skills'), { mode: 'install' });
            files.push(`${r.root} (${r.skills.map((s) => s.name).join(', ')})`);
        } catch (e) {
            step(`skills install failed: ${(e as Error).message || e}`);
        }
    }
    return { pull: pulled, files };
}

/** README.md for a new workspace (init's text). */
function readmeText(name: string, slug: string, scope: string, setName: string, instance: string): string {
    return (
        `# ${name}\n\nA React Portal workspace for the portal \`${slug}\` (${scope ? `application ${scope}, ` : ''}update set "${setName}") on ${instance}.\n\n` +
        '```bash\nrpforge status    # what changed, here and on the instance\nrpforge check     # format, lint, compile, the push dry run\nrpforge push      # dry run, then the confirmed push\n```\n\n' +
        'The portal is a draft: publish it in Studio (Portals) when it is ready.\n'
    );
}

/** Theme tokens for a brand color (made locally), with the contrast pairs below target. */
async function brandTokens(
    th: NonNullable<InitAnswers['theme']>
): Promise<{ tokens?: ThemeTokens; contrast: string[] }> {
    if (!th.color) return { contrast: [] };
    const tokens = await tokensFromColor({ color: th.color, tint: th.tint, contrast: th.contrast, radius: th.radius });
    return { tokens, contrast: await contrastSummary(tokens) };
}

/**
 * Resolves the update set answer: an existing in-progress set (by id or name), or a new one to create. A Default set
 * of a global application or plain Global is refused (those writes need a named set of the app).
 * @param client the profile's client
 * @param app the owning application row (its id and kind)
 * @param want the answer: a set's name or sys_id, or { create: name }
 * @returns the app's sets, the chosen set's id ('' for a new one), its name and whether it is new
 */
async function resolveSet(client: ForgeClient, app: AppLike, want: InitAnswers['updateSet']) {
    const sets: any[] = ((await client.get('/update-sets', { app: app.id })) as any).sets || [];
    if (typeof want === 'string') {
        const hits = sets.filter((s) => s.id === want || s.name === want);
        if (hits.length !== 1)
            throw refusal(
                'bad_answers',
                `Update set "${want}": ${hits.length ? 'several' : 'no'} in-progress sets match`
            );
        const refused = setRefusal(hits[0], app);
        if (refused) throw refusal('bad_answers', refused);
        return { sets, ref: hits[0].id as string, name: hits[0].name as string, isNew: false };
    }
    const name = String(want?.create || '').trim();
    if (!name) throw refusal('bad_answers', 'Pick an update set or name a new one');
    if (sets.some((s) => s.name === name))
        throw refusal('bad_answers', `An in-progress update set "${name}" already exists: pick it instead`);
    return { sets, ref: '', name, isNew: true };
}

/**
 * The authoring application an answer names (sys_id, `global`, or a scope name only one app holds), with kind and
 * label. A shared scope name is refused with `ambiguous_app`, listing the candidates.
 * @param client the profile's client
 * @param ref the answer's app
 * @param instance the instance URL (for the message)
 * @returns the app row and every authoring row
 */
async function answerApp(client: ForgeClient, ref: string, instance: string) {
    const apps = ((((await client.get('/apps', { list: 'authoring' })) as any).apps || []) as any[]).map((x) =>
        withKind(x)
    );
    const found = findApp(apps, String(ref || ''));
    if (found.ambiguous)
        throw Object.assign(refusal('ambiguous_app', ambiguousMessage(ref, found.ambiguous)), {
            candidates: found.ambiguous,
        });
    if (!found.app) throw refusal('bad_answers', `${ref} is not an application you can author in on ${instance}`);
    return { app: found.app, apps };
}

/**
 * The workspace namespace an answer gives, checked: required for global applications and plain Global (no unique
 * scope name), optional for the others.
 * @param app the owning application row
 * @param apps every authoring row
 * @param namespace the answer
 * @returns the namespace, or ''
 */
function answerNamespace(app: AppLike, apps: AppLike[], namespace: string | undefined): string {
    const ns = String(namespace || '').trim();
    if (!ns) {
        if (isGlobalKind(app))
            throw refusal(
                'bad_answers',
                `${appLabel(app)} has no unique scope name: pick a component namespace for the workspace`
            );
        return '';
    }
    const problem = namespaceProblemFor(ns, app, apps);
    if (problem) throw refusal('bad_answers', `Namespace "${ns}": ${problem}`);
    return ns;
}

/**
 * The injected create API (forge-app/src/server/core.ts CreateApi).
 */
export function makeCreate() {
    return {
        /** GET /status and the authoring apps, with init's preflight refusals as codes. */
        preflight: async (profile: string) => {
            const { client, instance } = clientFor(profile);
            const status: any = await client.get('/status');
            if (!status.enabled)
                throw refusal(
                    'forge_mcp_disabled',
                    `Forge is off on ${instance} (${status.property || 'x_312987_portal.forge.mcp.enabled'} is not true)`
                );
            if (!status.capabilities || !status.capabilities.design)
                throw refusal(
                    'forbidden',
                    `${status.user} has no React Portal design access (designer or developer role) on ${instance}`
                );
            const compat = checkForgeApi(status);
            if (compat.state === 'unknown' || compat.state === 'too-old')
                throw refusal(
                    'incompatible',
                    compat.state === 'unknown'
                        ? `${instance} runs a React Portal without the Forge API handshake: a newer React Portal is needed`
                        : compat.message
                );
            const helpers = String(status.globalHelpers || '');
            if (!helpers || cmpVersion(helpers, HELPERS_SWITCH) < 0)
                throw refusal(
                    'helper_missing',
                    `React Portal Global Helpers ${HELPERS_SWITCH}+ is needed on ${instance} (found ${helpers || 'none'})`
                );
            // Kind and label on every row (derived for older instances): the wizard picks by id and shows badges.
            const apps = (((await client.get('/apps', { list: 'authoring' })) as any).apps || []).map((x: any) =>
                withKind(x)
            );
            if (!apps.length) throw refusal('no_apps', `${status.user} can't author in any application on ${instance}`);
            return {
                instance,
                user: status.user,
                reactPortal: status.version || status.reactPortal || '',
                capabilities: status.capabilities,
                warning: compat.state === 'too-new' ? compat.message : '',
                canCreateSets: cmpVersion(helpers, HELPERS_UPDATE_SETS) >= 0,
                // The Component start needs React Portal 1.73.0+ (GET /status features).
                componentWorkspaces: Array.isArray(status.features) && status.features.includes(COMPONENT_FEATURE),
                apps,
            };
        },
        updateSets: async (profile: string, appId: string) =>
            (((await clientFor(profile).client.get('/update-sets', { app: appId })) as any).sets || []) as any[],
        portals: async (profile: string) => (await clientFor(profile).client.get('/portals')) as any[],
        portal: async (profile: string, ref: string) =>
            (await clientFor(profile).client.get('/portal', { ref })) as any,
        themes: async (profile: string) =>
            ((await clientFor(profile).client.get('/themes')) as any[]).filter((t) => t.active),
        layouts: async (profile: string) =>
            (await clientFor(profile).client.get('/components', { kind: 'layout' })) as any[],
        slugAvailable: async (profile: string, slug: string) =>
            (await clientFor(profile).client.get('/portals/slug-available', { slug })) as any,
        /** A brand color's tokens and contrast report (local, no instance call). */
        brandTheme: async (th: NonNullable<InitAnswers['theme']>) => brandTokens(th),
        defaults: (folder: string) => ({ empty: isEmptyDir(folder), inRepo: insideGitRepo(dirname(folder)) }),
        slugFromName,
        /**
         * The dry run of a new portal (init step 13): the update set plan when it's new, the create_portal plan with
         * its hash, and the local steps. Writes nothing anywhere.
         */
        plan: async (profile: string, a: InitAnswers, o: { folder: string; extras: Extras }) => {
            const problems = [...answersProblems(a), ...invalidAnswers(a)];
            if (problems.length) throw refusal('bad_answers', problems.join('; '));
            if (!isEmptyDir(o.folder))
                throw refusal('folder_not_empty', `${o.folder} is not empty: pick an empty or new folder`);
            const { client, instance } = clientFor(profile);
            const { app, apps } = await answerApp(client, a.app || '', instance);
            const namespace = answerNamespace(app, apps, a.namespace);
            const set = await resolveSet(client, app, a.updateSet);
            const setPlan: any = set.isNew
                ? await client.post('/write/create_update_set', { app: app.id, name: set.name, dryRun: true })
                : null;
            const { tokens, contrast } = await brandTokens(a.theme || {});
            // A brand-new app has no in-progress set to preview against: dryRunCreatePortal plans without one.
            let planned;
            try {
                planned = await dryRunCreatePortal(client, {
                    app,
                    sets: set.sets,
                    setRef: set.ref,
                    newSetName: set.name,
                    apps,
                    body: createRequest(a, { tokens, updateSetRef: '', dryRun: true }) as Record<string, unknown>,
                });
            } catch (e) {
                if ((e as any).code === 'no_update_set') throw refusal('no_update_set', (e as Error).message);
                throw e;
            }
            const plan = planned.plan;
            const local = [`pull ${a.slug || slugFromName(a.name || '')} into ${o.folder}`];
            if (o.extras.prettierrc) local.push('write .prettierrc.json');
            if (o.extras.gitignore) local.push('write .gitignore');
            if (o.extras.readme) local.push('write README.md');
            if (o.extras.git) local.push('git init');
            if (o.extras.skills) local.push('install the agent skills (.claude/skills)');
            return {
                instance,
                app: {
                    id: app.id,
                    scope: app.scope,
                    name: app.name,
                    kind: app.kind,
                    label: app.label,
                    reactPortal: app.kind === 'react-portal',
                },
                namespace,
                updateSet: { id: set.ref, name: set.name, isNew: set.isNew },
                dependency: plannedDependency(plan),
                plan,
                counts: groupCounts(plan.creates || []),
                updateSetPlan: setPlan && setPlan.plan,
                contrast,
                local,
            };
        },
        /**
         * Runs an approved plan (init step 14): the new update set if any, create_portal with the planHash and a
         * requestId, then the pull and the extras. A failed pull after a good create is reported, never thrown, so
         * the wizard can offer "Retry pull" (the draft exists).
         */
        create: async (
            profile: string,
            a: InitAnswers,
            o: { folder: string; extras: Extras; planHash: string; requestId?: string },
            step: (s: string) => void
        ) => {
            const { client, instance } = clientFor(profile);
            const { app, apps } = await answerApp(client, a.app || '', instance);
            const namespace = answerNamespace(app, apps, a.namespace);
            const set = await resolveSet(client, app, a.updateSet);
            let setRef = set.ref;
            let createdSet: any = null;
            if (!setRef) {
                // A provisional plan (no set to preview against) is made again once the set exists: check before it.
                step(`Creating the update set "${set.name}"`);
                const made: any = await client.post('/write/create_update_set', {
                    app: app.id,
                    name: set.name,
                    dryRun: false,
                });
                createdSet = made.result && made.result.updateSet;
                if (!createdSet || !createdSet.id) throw refusal('update_set_failed', 'The update set was not created');
                setRef = createdSet.id;
            }
            const slug = a.slug || slugFromName(a.name || '');
            const { tokens } = await brandTokens(a.theme || {});
            let planHash = o.planHash;
            try {
                planHash = await confirmCreatePlan(client, {
                    planHash: o.planHash,
                    app,
                    setRef,
                    body: createRequest(a, { tokens, updateSetRef: setRef, dryRun: true }) as Record<string, unknown>,
                });
            } catch (e) {
                throw refusal(String((e as any).code || 'plan_changed'), (e as Error).message);
            }
            step(`Creating ${slug} on ${instance}`);
            const real: any = await client.post(
                '/write/create_portal',
                createRequest(a, {
                    tokens,
                    updateSetRef: setRef,
                    dryRun: false,
                    requestId: o.requestId || randomUUID(),
                    planHash,
                })
            );
            const created = real.result || {};
            const preview: any = await client.get('/preview', { portal: slug }).catch(() => null);
            let pulled: any = null;
            let files: string[] = [];
            let pullError = '';
            try {
                const r = await pullInto(
                    client,
                    {
                        portal: created.id || slug,
                        folder: o.folder,
                        updateSet: setRef,
                        extras: o.extras,
                        readme: readmeText(a.name || slug, slug, appLabel(app), set.name, instance),
                        namespace,
                    },
                    step
                );
                pulled = r.pull;
                files = r.files;
                mkdirSync(join(o.folder, '.forge'), { recursive: true });
                const saved: InitAnswers = JSON.parse(JSON.stringify(a));
                delete saved.folder;
                if (typeof saved.updateSet === 'object') saved.updateSet = set.name;
                writeFileSync(join(o.folder, '.forge', 'init-answers.json'), JSON.stringify(saved, null, 4) + '\n');
            } catch (e) {
                pullError = (e as Error).message || String(e);
            }
            return {
                slug,
                created,
                updateSet: createdSet || { id: setRef, name: set.name },
                studioUrl: preview ? preview.studioUrl : null,
                folder: o.folder,
                pull: pulled,
                files,
                pullError: pullError || undefined,
            };
        },
        /** The Component start's picker: the app's active components (Table API, as the signed-in user). */
        components: async (profile: string, appId: string) => {
            const { client } = clientFor(profile);
            const rows = await client.tableRead(
                'x_312987_portal_component',
                `sys_scope=${appId}^active=true^ORDERBYunique_id`,
                ['unique_id', 'name', 'kind'],
                500
            );
            return rows.map((r) => ({ uniqueId: r.unique_id, name: r.name, kind: r.kind }));
        },
        /** The Component start: a new update set when asked, the pull, an optional new component, the extras. */
        componentWorkspace: async (
            profile: string,
            o: {
                app: string;
                components: string[];
                newComponent?: { id: string; kind: string } | null;
                folder: string;
                updateSet: string | { create: string };
                extras: Extras;
                /** The workspace's component namespace (required for global applications and plain Global). */
                namespace?: string;
            },
            step: (s: string) => void
        ) => {
            if (!isEmptyDir(o.folder))
                throw refusal('folder_not_empty', `${o.folder} is not empty: pick an empty or new folder`);
            const { client, instance } = clientFor(profile);
            const { app, apps } = await answerApp(client, o.app, instance);
            const namespace = answerNamespace(app, apps, o.namespace);
            let setRef = typeof o.updateSet === 'string' ? o.updateSet : '';
            if (setRef) setRef = (await resolveSet(client, app, setRef)).ref;
            let createdSet: any = null;
            if (typeof o.updateSet === 'object') {
                step(`Creating the update set "${o.updateSet.create}"`);
                const made: any = await client.post('/write/create_update_set', {
                    app: app.id,
                    name: o.updateSet.create,
                    dryRun: false,
                });
                createdSet = made.result && made.result.updateSet;
                if (!createdSet || !createdSet.id) throw refusal('update_set_failed', 'The update set was not created');
                setRef = createdSet.id;
            }
            const r = await pullInto(
                client,
                {
                    app: app.id,
                    components: o.components,
                    folder: o.folder,
                    updateSet: setRef,
                    extras: o.extras,
                    namespace,
                    readme:
                        `# Components\n\nA React Portal component workspace on ${instance}. Pushes write into the update set recorded in forge.workspace.json.\n\n` +
                        '```bash\nrpf dev      # the component stage\nrpf status   # what changed, here and on the instance\nrpf push     # dry run, then the confirmed push\n```\n',
                },
                step
            );
            const files = r.files.slice();
            if (o.newComponent) {
                step(`Scaffolding ${o.newComponent.id}`);
                files.push(...(await writeNewComponent(o.folder, o.newComponent.id, o.newComponent.kind as Kind)));
            }
            return {
                kind: 'component',
                folder: o.folder,
                updateSet: createdSet || (r.pull as any).updateSet,
                pull: r.pull,
                files,
            };
        },
        /** Pulls an existing portal into an empty folder (the Pull start, and Retry pull after a create). */
        pull: async (
            profile: string,
            o: { portal: string; folder: string; updateSet: string; extras: Extras; retry?: boolean },
            step: (s: string) => void
        ) => {
            if (!o.retry && !isEmptyDir(o.folder))
                throw refusal('folder_not_empty', `${o.folder} is not empty: pick an empty or new folder`);
            const { client, instance } = clientFor(profile);
            const r = await pullInto(
                client,
                { ...o, readme: readmeText(o.portal, o.portal, '', o.updateSet, instance) },
                step
            );
            return { folder: o.folder, pull: r.pull, files: r.files };
        },
    };
}
