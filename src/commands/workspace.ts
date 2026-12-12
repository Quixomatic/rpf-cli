import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import * as p from '@clack/prompts';
import type { Command } from 'commander';
import { ForgeClient } from '@quixomatic/rpf-core/client.ts';
import { configureWorkspace, MANIFEST } from '@quixomatic/rpf-core/workspace/layout.ts';
import { instanceKey, isComponentManifest, readManifest } from '@quixomatic/rpf-core/workspace/manifest.ts';
import { COMPONENT_ID_RE } from '@quixomatic/rpf-core/create/component-id.ts';
import { workspaceNamespace } from '@quixomatic/rpf-core/create/scaffold.ts';
import { pull as enginePull } from '@quixomatic/rpf-core/workspace/pull.ts';
import { status as engineStatus } from '@quixomatic/rpf-core/workspace/status.ts';
import { behind as engineBehind } from '@quixomatic/rpf-core/workspace/behind.ts';
import { diff as engineDiff, type Against } from '@quixomatic/rpf-core/workspace/diff.ts';
import { resolveEntries, type ResolveAction } from '@quixomatic/rpf-core/workspace/resolve.ts';
import { check as engineCheck } from '@quixomatic/rpf-core/workspace/check.ts';
import { push as enginePush } from '@quixomatic/rpf-core/workspace/push.ts';
import { rename as engineRename } from '@quixomatic/rpf-core/workspace/rename.ts';
import { workspaceTypes as engineTypes } from '@quixomatic/rpf-core/workspace/types.ts';
import {
    AmbiguousProfile,
    findWorkspace,
    readProfiles,
    type Resolved,
} from '@quixomatic/rpf-core/profiles/profiles.ts';
import { CliError, EXIT, usage } from '#src/out.ts';
import { resolveFor, type Ctx } from '#src/context.ts';
import { answered } from './auth.ts';
import {
    cliText,
    rel,
    renderCheck,
    renderDiff,
    renderPlan,
    renderBehind,
    renderGitPull,
    renderPull,
    renderPullPlan,
    renderStale,
    renderRename,
    renderResolve,
    renderStatus,
    renderTypes,
} from '#src/render.ts';

/**
 * The workspace commands (pull, status, diff, resolve, check, push, rename, types): thin front ends over forge-core's
 * workspace engine, the same functions the Forge MCP's workspace_* tools call, with the same arguments. `--json`
 * prints the engine's result object unchanged inside the CLI envelope ({ ok, command, profile, instance, … }).
 *
 * Where: the workspace is the folder with forge.workspace.json at or above --dir (else the current folder). A new
 * pull goes into <base>/<slug>, base being --dir, else the profile's saved folder, else the saved default, else
 * ./apps when it exists, else the current folder (--out picks the exact folder). The profile, unless given, is the
 * one whose instance the workspace tracks.
 *
 * Exit codes: 1 for a refusal, a failed push, a check that isn't ok, a status with conflicts, a resolve that left
 * conflicts; 2 for missing input (with the flag that supplies it).
 */

type Run = (fn: (ctx: Ctx) => Promise<void> | void) => (...a: any[]) => Promise<void>;

const RESOLVE_ACTIONS = ['take-instance', 'take-local', 'merge'] as const;
const AGAINST = ['auto', 'base', 'instance', 'local-instance'] as const;

/* ---------------- Where the workspace is ---------------- */

function startDir(ctx: Ctx): string {
    return ctx.opts.dir ? resolve(ctx.opts.dir) : process.cwd();
}

/** The workspace at or above --dir / the current folder ('' = none). */
export function currentWorkspace(ctx: Ctx): string {
    return findWorkspace(startDir(ctx));
}

function requireWorkspace(ctx: Ctx): string {
    const ws = currentWorkspace(ctx);
    if (!ws)
        throw usage(
            `No workspace here: no ${MANIFEST} in ${rel(startDir(ctx))} or above. cd into one, pass --dir <folder>, or start one with rpforge pull <portal>`
        );
    return ws;
}

const PRETTIER_FILES = [
    '.prettierrc',
    '.prettierrc.json',
    '.prettierrc.json5',
    '.prettierrc.yaml',
    '.prettierrc.yml',
    '.prettierrc.toml',
    '.prettierrc.js',
    '.prettierrc.cjs',
    '.prettierrc.mjs',
    'prettier.config.js',
    'prettier.config.cjs',
    'prettier.config.mjs',
];

/** A file path whose nearest Prettier config applies ('' = none found: React Portal's style, built in). */
export function prettierConfigFor(dir: string): string {
    let d = resolve(dir);
    for (;;) {
        if (PRETTIER_FILES.some((f) => existsSync(join(d, f)))) return join(dir, 'portal.mjs');
        const pkg = join(d, 'package.json');
        if (existsSync(pkg)) {
            try {
                if (JSON.parse(readFileSync(pkg, 'utf8')).prettier) return join(dir, 'portal.mjs');
            } catch {
                // Not JSON: not a Prettier config either.
            }
        }
        const up = dirname(d);
        if (up === d) return '';
        d = up;
    }
}

/** Point the engine at this run's folders: new workspaces in `base`, Prettier from `styleFrom`'s nearest config. */
export function configure(base: string, styleFrom: string): void {
    configureWorkspace({
        repo: '',
        apps: base,
        prettierConfigFrom: prettierConfigFor(styleFrom),
        tsc: '',
        hostTypes: '',
        typesFrom: '',
    });
}

/* ---------------- Profile and client ---------------- */

interface Conn {
    r: Resolved;
    client: ForgeClient;
    key: string;
}

async function connect(ctx: Ctx): Promise<Conn> {
    let r: Resolved;
    try {
        r = resolveFor(ctx);
    } catch (e) {
        if (!(e instanceof AmbiguousProfile) || !ctx.interactive) throw e;
        const name = answered(
            await p.select({
                message: 'The workspace matches several profiles. Which one?',
                options: e.candidates.map((c) => ({ value: c, label: c })),
            })
        );
        r = resolveFor(ctx, name);
    }
    return { r, client: new ForgeClient(r.config), key: instanceKey(r.config.instance) };
}

/** The workspace must track the profile's instance (status, diff, resolve, check, push). */
function requireTracked(ws: string, c: Conn): void {
    const m = readManifest(ws);
    const keys = Object.keys((m && m.instances) || {});
    if (!keys.includes(c.key))
        throw usage(
            `${rel(ws)} tracks ${keys.join(', ') || 'no instance'}, not ${c.key}${c.r.profile ? ` (profile ${c.r.profile})` : ''}: pass --profile for ${keys.join(' or ') || 'its instance'}, or rpforge pull into another folder`
        );
}

function envelope(c: Conn | null, result: Record<string, unknown>): Record<string, unknown> {
    return c ? { profile: c.r.profile || null, instance: c.r.config.instance, ...result } : result;
}

/** A spinner on a terminal, a progress line on stderr otherwise. */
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

function list(v: string | undefined): string[] | undefined {
    if (!v) return undefined;
    const out = v
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean);
    return out.length ? out : undefined;
}

/** Engine results that refuse or fail (the same test as the repo's workspace CLI). */
function failed(r: any): boolean {
    return !r || !!r.error || !!r.refused || !!r.failed;
}

function finish(ctx: Ctx, command: string, c: Conn | null, result: any, bad: boolean): void {
    ctx.out.result(command, envelope(c, result), !bad);
    if (bad) process.exitCode = EXIT.failed;
}

/* ---------------- pull ---------------- */

export interface PullOptions {
    /** Component workspaces: uniqueIds to add and pull (comma-separated). */
    component?: string;
    /** Component workspaces: the application of a new one. */
    app?: string;
    name?: string;
    out?: string;
    updateSet?: string;
    mode?: 'auto' | 'fresh' | 'adopt';
    keepRemoved?: boolean;
    ignore?: string;
    images?: string;
    /** An existing workspace: show what the re-pull would take and the conflicts it would leave; write nothing. */
    check?: boolean;
    /** An existing workspace: fast-forward its git branch from the upstream (git pull --ff-only), not the instance. */
    git?: boolean;
    /** false (--no-types): don't refresh the editor types after the pull. */
    types?: boolean;
    /** false (--no-deps): refresh the editor types without the .forge/deps copies. */
    deps?: boolean;
}

/** Where a new workspace goes: --dir, the profile's saved folder, the saved default, ./apps, the current folder. */
function newWorkspaceBase(ctx: Ctx, c: Conn): { base: string; why: string } {
    if (ctx.opts.dir) return { base: resolve(ctx.opts.dir), why: '--dir' };
    const pf = readProfiles();
    const own = c.r.profile && pf.profiles[c.r.profile] ? pf.profiles[c.r.profile].dir : '';
    if (own) return { base: resolve(own), why: `profile ${c.r.profile}` };
    if (pf.defaults.dir) return { base: resolve(pf.defaults.dir), why: 'the saved default folder' };
    if (existsSync(join(process.cwd(), 'apps'))) return { base: join(process.cwd(), 'apps'), why: './apps' };
    return { base: process.cwd(), why: 'the current folder' };
}

export async function pull(ctx: Ctx, portalArg: string | undefined, o: PullOptions): Promise<void> {
    if (o.mode && !['auto', 'fresh', 'adopt'].includes(o.mode))
        throw usage(`--mode ${o.mode}: one of auto, fresh, adopt`);
    const ws = currentWorkspace(ctx);
    const wsManifest = ws ? readManifest(ws) : null;
    if (o.git) return pullGit(ctx, ws);
    if (o.component || o.app || (!portalArg && isComponentManifest(wsManifest))) return pullComponents(ctx, ws, o);
    const c = await connect(ctx);
    let portal = portalArg || '';
    let out = o.out ? resolve(o.out) : '';
    let base = '';
    if (!out && ws) {
        const m = readManifest(ws);
        const inst = m && m.instances[c.key];
        if (!portal || (inst && (portal === inst.portal.slug || portal === inst.portal.id))) {
            if (!inst)
                throw usage(
                    `${rel(ws)} tracks ${Object.keys((m && m.instances) || {}).join(', ') || 'no instance'}, not ${c.key}: name the portal (rpforge pull <portal>) to pull it into a new folder, or pass --profile`
                );
            out = ws;
            portal = portal || inst.portal.slug;
        }
    }
    if (!portal) {
        if (!ctx.interactive)
            throw usage('pull needs a portal outside a workspace: rpforge pull <portal slug or sys_id>');
        portal = answered(
            await p.text({
                message: 'Which portal? (slug or sys_id)',
                validate: (v) => (String(v || '').trim() ? undefined : 'Required'),
            })
        ).trim();
    }
    if (!out) {
        const b = newWorkspaceBase(ctx, c);
        base = b.base;
        ctx.out.info(`new workspaces go into ${rel(base)} (${b.why})`);
    }
    configure(base || dirname(out), out || base);
    if (o.check) {
        if (!out || !readManifest(out))
            throw usage('--check needs an existing workspace: run it inside one (or --dir), not for a first pull');
        const plan: any = await step(ctx, `Checking ${rel(out)} against ${c.key}`, () =>
            enginePull(c.client, { portal, out, keepRemoved: !!o.keepRemoved, check: true })
        );
        if (!ctx.out.o.json) renderPullPlan(ctx.out, plan);
        finish(ctx, 'pull', c, plan, failed(plan));
        return;
    }
    const args = {
        portal,
        name: o.name,
        out: out || undefined,
        updateSet: o.updateSet,
        mode: o.mode,
        keepRemoved: !!o.keepRemoved,
        ignore: list(o.ignore),
        images: list(o.images),
        types: o.types !== false,
        deps: o.deps !== false,
    };
    let result: any;
    for (;;) {
        try {
            result = await step(ctx, `Pulling ${portal} from ${c.key}`, () => enginePull(c.client, args));
            break;
        } catch (e) {
            const err = e as any;
            if (err && err.code === 'update_set_required') {
                const sets: { id: string; name: string }[] = (err.details && err.details.updateSets) || [];
                if (ctx.interactive && sets.length && !args.updateSet) {
                    args.updateSet = answered(
                        await p.select({
                            message: `Which update set of ${err.details.app} should pushes write into?`,
                            options: sets.map((s) => ({ value: s.name, label: s.name })),
                        })
                    );
                    continue;
                }
                throw new CliError(EXIT.usage, 'update_set_required', cliText(err.message), err.details);
            }
            throw e;
        }
    }
    if (!ctx.out.o.json) renderPull(ctx.out, result);
    finish(ctx, 'pull', c, result, failed(result));
}

/**
 * `rpforge pull --git` (.plans/forge-repull.md §git): fast-forwards the workspace's git branch from its upstream, the
 * other way a workspace falls behind (teammates' commits). No instance call; refused when the branch diverged.
 * @param ctx the command context
 * @param ws the current workspace folder ('' = none)
 */
async function pullGit(ctx: Ctx, ws: string): Promise<void> {
    if (!ws) throw usage('--git needs a workspace: run it inside one (or --dir)');
    const result: any = await step(ctx, `Pulling git into ${rel(ws)}`, async () =>
        enginePull(null as unknown as ForgeClient, { out: ws, git: true })
    );
    if (!ctx.out.o.json) renderGitPull(ctx.out, result);
    finish(ctx, 'pull', null, result, failed(result));
}

/**
 * `rpforge pull --component <ids> [--app <scope>]` and `rpforge pull` in a component workspace
 * (.plans/component-workspaces.md §3): adds the components to the tracked list and pulls them (three-way in an
 * existing workspace); outside one, `--app` makes a new component workspace (--name / --out / --dir).
 * @param ctx the command context
 * @param ws the current workspace folder ('' = none)
 * @param o the pull options
 */
async function pullComponents(ctx: Ctx, ws: string, o: PullOptions): Promise<void> {
    const c = await connect(ctx);
    const ids = list(o.component) || [];
    const bad = ids.filter((u) => !COMPONENT_ID_RE.test(u));
    if (bad.length) throw usage(`--component ${bad.join(', ')}: give <namespace>/<key>`);
    const m = ws ? readManifest(ws) : null;
    let out = o.out ? resolve(o.out) : '';
    let base = '';
    if (!out && ws && m) {
        if (!isComponentManifest(m))
            throw usage(
                `${rel(ws)} is a portal workspace: pull components into a component workspace (--out <folder> --app <scope>)`
            );
        out = ws;
    }
    if (!out) {
        if (!o.app) throw usage('A new component workspace needs --app <scope> (and --name or --out)');
        if (!o.name) throw usage('A new component workspace needs a folder: --name <folder> or --out <path>');
        const b = newWorkspaceBase(ctx, c);
        base = b.base;
        ctx.out.info(`new workspaces go into ${rel(base)} (${b.why})`);
    }
    configure(base || dirname(out), out || base);
    if (o.check) {
        if (!out || !readManifest(out)) throw usage('--check needs an existing workspace (not a first pull)');
        const plan: any = await step(ctx, `Checking ${rel(out)} against ${c.key}`, () =>
            enginePull(c.client, { out, keepRemoved: !!o.keepRemoved, check: true })
        );
        if (!ctx.out.o.json) renderPullPlan(ctx.out, plan);
        finish(ctx, 'pull', c, plan, failed(plan));
        return;
    }
    const args: any = {
        app: o.app,
        components: ids,
        name: o.name,
        out: out || undefined,
        updateSet: o.updateSet,
        mode: o.mode,
        keepRemoved: !!o.keepRemoved,
        types: o.types !== false,
        deps: o.deps !== false,
    };
    let result: any;
    for (;;) {
        try {
            result = await step(ctx, `Pulling ${ids.join(', ') || 'components'} from ${c.key}`, () =>
                enginePull(c.client, args)
            );
            break;
        } catch (e) {
            const err = e as any;
            if (err && err.code === 'update_set_required') {
                const sets: { id: string; name: string }[] = (err.details && err.details.updateSets) || [];
                if (ctx.interactive && sets.length && !args.updateSet) {
                    args.updateSet = answered(
                        await p.select({
                            message: `Which update set of ${err.details.app} should pushes write into?`,
                            options: sets.map((s) => ({ value: s.name, label: s.name })),
                        })
                    );
                    continue;
                }
                throw new CliError(EXIT.usage, 'update_set_required', cliText(err.message), err.details);
            }
            throw e;
        }
    }
    if (!ctx.out.o.json) renderPull(ctx.out, result);
    finish(ctx, 'pull', c, result, failed(result));
}

/* ---------------- status ---------------- */

export async function status(ctx: Ctx, o: { quick?: boolean } = {}): Promise<void> {
    const ws = requireWorkspace(ctx);
    const c = await connect(ctx);
    requireTracked(ws, c);
    configure(dirname(ws), ws);
    if (o.quick) {
        // One metadata read (no file content): behind / ahead and which incoming changes collide with local edits.
        const quick: any = await step(ctx, `Checking ${rel(ws)} against ${c.key}`, () =>
            engineBehind(c.client, { workspace: ws })
        );
        if (!ctx.out.o.json) renderBehind(ctx.out, quick);
        finish(ctx, 'status', c, quick, failed(quick));
        return;
    }
    const result: any = await step(ctx, `Comparing ${rel(ws)} with ${c.key}`, () =>
        engineStatus(c.client, { workspace: ws })
    );
    if (!ctx.out.o.json) renderStatus(ctx.out, result);
    finish(ctx, 'status', c, result, failed(result) || (result.counts && result.counts.conflicts > 0));
}

/* ---------------- diff ---------------- */

export async function diff(ctx: Ctx, keys: string[], o: { against?: string }): Promise<void> {
    if (o.against && !(AGAINST as readonly string[]).includes(o.against))
        throw usage(`--against ${o.against}: one of ${AGAINST.join(', ')}`);
    const ws = requireWorkspace(ctx);
    const c = await connect(ctx);
    requireTracked(ws, c);
    configure(dirname(ws), ws);
    let wanted = keys;
    if (!wanted.length) {
        // No keys: everything status reports as changed.
        const st: any = await step(ctx, `Comparing ${rel(ws)} with ${c.key}`, () =>
            engineStatus(c.client, { workspace: ws })
        );
        wanted = [...(st.conflicts || []), ...(st.local || []), ...(st.instance || [])].map((l: any) => l.key);
        if (!wanted.length) {
            const empty = { against: o.against || 'auto', entries: [], unknownKeys: [] };
            if (!ctx.out.o.json) ctx.out.line(ctx.out.c.dim('nothing changed'));
            finish(ctx, 'diff', c, empty, false);
            return;
        }
    }
    const result: any = await step(ctx, 'Diffing', () =>
        engineDiff(c.client, { workspace: ws, keys: wanted, against: o.against as Against | undefined })
    );
    if (!ctx.out.o.json) renderDiff(ctx.out, result);
    const nothing = keys.length > 0 && !result.entries.length && result.unknownKeys.length === keys.length;
    finish(ctx, 'diff', c, result, failed(result) || nothing);
}

/* ---------------- resolve ---------------- */

export async function resolveCmd(ctx: Ctx, action: string | undefined, keys: string[]): Promise<void> {
    const ws = requireWorkspace(ctx);
    if (action && !(RESOLVE_ACTIONS as readonly string[]).includes(action)) {
        // `rpforge resolve page:home` (no action): the first word is a key.
        keys = [action, ...keys];
        action = undefined;
    }
    if (!action && !ctx.interactive)
        throw usage(`resolve needs an action: rpforge resolve <${RESOLVE_ACTIONS.join('|')}> <key…>`);
    const c = await connect(ctx);
    requireTracked(ws, c);
    configure(dirname(ws), ws);
    if (!keys.length) {
        if (!ctx.interactive) throw usage('resolve needs the keys to settle (as rpforge status lists them)');
        const st: any = await step(ctx, `Comparing ${rel(ws)} with ${c.key}`, () =>
            engineStatus(c.client, { workspace: ws })
        );
        const open = [...(st.conflicts || []), ...(st.instance || []), ...(st.local || [])];
        if (!open.length) {
            ctx.out.line('Nothing to resolve: the workspace is clean.');
            finish(ctx, 'resolve', c, { resolved: [], status: { clean: true, counts: st.counts } }, false);
            return;
        }
        keys = answered(
            await p.multiselect({
                message: 'Which entries?',
                options: open.map((l: any) => ({
                    value: l.key,
                    label: l.key,
                    hint: (st.conflicts || []).includes(l)
                        ? 'conflict'
                        : (st.instance || []).includes(l)
                          ? 'instance'
                          : 'local',
                })),
                initialValues: (st.conflicts || []).map((l: any) => l.key),
                required: true,
            })
        ) as string[];
    }
    if (!action)
        action = answered(
            await p.select({
                message: 'Settle them how?',
                options: [
                    { value: 'merge', label: 'merge', hint: 'combine both sides (files via git merge-file)' },
                    { value: 'take-instance', label: 'take-instance', hint: 'the instance copy replaces yours' },
                    { value: 'take-local', label: 'take-local', hint: 'keep yours; the next push writes it' },
                ],
            })
        ) as string;
    const result: any = await step(ctx, `Resolving (${action})`, () =>
        resolveEntries(c.client, { workspace: ws, keys, action: action as ResolveAction })
    );
    if (!ctx.out.o.json) {
        if (result.error) ctx.out.line(ctx.out.c.red(cliText(result.error)));
        renderResolve(ctx.out, result);
    }
    finish(ctx, 'resolve', c, result, failed(result) || (result.conflicts && result.conflicts.length > 0));
}

/* ---------------- check ---------------- */

export async function checkCmd(
    ctx: Ctx,
    o: { force?: boolean; tsc?: boolean; updateSet?: boolean; removeFiles?: string }
): Promise<void> {
    const ws = requireWorkspace(ctx);
    const c = await connect(ctx);
    requireTracked(ws, c);
    configure(dirname(ws), ws);
    const result: any = await step(ctx, `Checking ${rel(ws)} against ${c.key}`, () =>
        engineCheck(c.client, {
            workspace: ws,
            force: !!o.force,
            tsc: !!o.tsc,
            updateSet: !!o.updateSet,
            removeFiles: list(o.removeFiles),
        })
    );
    if (!ctx.out.o.json) renderCheck(ctx.out, result);
    finish(ctx, 'check', c, result, failed(result) || result.ok === false);
}

/* ---------------- types ---------------- */

export interface TypesOptions {
    /** false (--no-deps): local types only, no instance call. */
    deps?: boolean;
    /** true (--tsconfig) writes tsconfig.json even after an earlier skip; false (--no-tsconfig) skips it. */
    tsconfig?: boolean;
    /** Report what is stale; write nothing. */
    check?: boolean;
}

/**
 * `rpf types`: writes the workspace's editor types (tsconfig.json when missing, .forge/types/) and refreshes the
 * read-only copies of imported records in .forge/deps (rpf-core workspace/types.ts). `--no-deps` and `--check` need
 * no instance. `--check` exits 1 when something is stale.
 * @param ctx the command context
 * @param o the options
 */
export async function typesCmd(ctx: Ctx, o: TypesOptions): Promise<void> {
    const ws = requireWorkspace(ctx);
    let c: Conn | null = null;
    if (!o.check && o.deps !== false) {
        c = await connect(ctx);
        requireTracked(ws, c);
    }
    configure(dirname(ws), ws);
    const label = o.check ? `Checking the editor types of ${rel(ws)}` : `Writing the editor types of ${rel(ws)}`;
    const result: any = await step(ctx, label, () =>
        engineTypes(c ? c.client : null, {
            workspace: ws,
            deps: o.deps !== false,
            tsconfig: o.tsconfig,
            check: !!o.check,
        })
    );
    if (!ctx.out.o.json) renderTypes(ctx.out, result);
    finish(ctx, 'types', c, result, failed(result) || (!!o.check && result.upToDate === false));
}

/* ---------------- push ---------------- */

export interface PushOptions {
    force?: boolean;
    removeFiles?: string;
    reprocess?: boolean;
    planHash?: string;
    confirm?: string;
}

function planCount(r: any): number {
    let n = 0;
    for (const ch of r.chunks || [])
        n += (ch.creates || []).length + (ch.updates || []).length + (ch.deletes || []).length;
    return n;
}

/**
 * A force push overwrites other people's instance changes, so it needs the portal's slug typed back: --confirm
 * <slug> (with --yes when nobody is at a terminal), or the prompt.
 */
async function confirmForce(ctx: Ctx, slug: string, o: PushOptions): Promise<void> {
    if (o.confirm !== undefined && o.confirm !== slug)
        throw usage(`--confirm ${o.confirm} is not this workspace's portal (${slug})`);
    if (o.confirm === slug && (ctx.opts.yes || ctx.interactive)) return;
    if (!ctx.interactive)
        throw usage(
            `A force push overwrites instance changes: pass --yes --confirm ${slug} to run it without a prompt`
        );
    answered(
        await p.text({
            message: `Force push: instance changes on ${slug} are overwritten. Type the portal slug to go on`,
            validate: (v) => (String(v || '').trim() === slug ? undefined : `Type ${slug}`),
        })
    );
}

export async function pushCmd(ctx: Ctx, o: PushOptions): Promise<void> {
    const ws = requireWorkspace(ctx);
    const c = await connect(ctx);
    requireTracked(ws, c);
    configure(dirname(ws), ws);
    const inst = readManifest(ws)!.instances[c.key];
    // What a force push types back: the portal slug, or a component workspace's namespace (its app scope by default;
    // global applications share the scope name `global`, so theirs is the namespace recorded at init).
    const slug = inst.portal.slug || workspaceNamespace(ws) || inst.app.scope;
    const force = !!o.force;
    const common = { workspace: ws, force, removeFiles: list(o.removeFiles), reprocess: !!o.reprocess };
    const forced = c.r.config.forceDryRun;

    // Step 2 alone: a plan someone already saw (its hash), unless every write is a dry run.
    if (o.planHash && !forced) {
        if (force) await confirmForce(ctx, slug, o);
        const real: any = await step(ctx, `Pushing plan ${o.planHash} to ${c.key}`, () =>
            enginePush(c.client, { ...common, planHash: o.planHash, dryRun: false })
        );
        renderPushed(ctx, real);
        finish(ctx, 'push', c, real, failed(real));
        return;
    }

    // Step 1: the dry run (the instance's own plan and its hash).
    const dry: any = await step(ctx, `Planning the push of ${rel(ws)} to ${c.key}`, () =>
        enginePush(c.client, { ...common, dryRun: true })
    );
    const human = !ctx.out.o.json;
    // A stale base on either upstream (T3: "Branch is behind upstream. Pull/rebase before pushing."): said first.
    if (human) renderStale(ctx.out, dry);
    if (dry.refused) {
        if (human) ctx.out.line(ctx.out.c.red('refused: ' + cliText(dry.reason)));
        if (human && dry.conflicts) for (const x of dry.conflicts) ctx.out.line(`  ${x.key}`);
        finish(ctx, 'push', c, dry, true);
        return;
    }
    if (human) {
        renderPlan(ctx.out, dry);
        ctx.out.line(ctx.out.c.dim(`app ${dry.app}, update set "${dry.updateSet}"`));
    }
    if (dry.nothingToPush) {
        if (human) ctx.out.line('Nothing to push.');
        finish(ctx, 'push', c, dry, false);
        return;
    }
    const hint = `rpforge push${force ? ' --force' : ''} --plan-hash ${dry.planHash}${force ? ` --confirm ${slug}` : ''}`;
    if (forced) {
        if (human) ctx.out.line(ctx.out.c.yellow('Dry run only (--dry-run / FORGE_DRY_RUN): nothing written.'));
        finish(ctx, 'push', c, { forcedDryRun: true, ...dry, next: hint }, false);
        return;
    }
    if (!ctx.interactive && !ctx.opts.yes) {
        if (human) ctx.out.line(`planHash ${dry.planHash}. To write it: ${hint}`);
        finish(ctx, 'push', c, { ...dry, next: hint }, false);
        return;
    }
    if (force) await confirmForce(ctx, slug, o);
    if (ctx.interactive && !ctx.opts.yes) {
        const n = planCount(dry);
        const go = answered(
            await p.confirm({
                message: `Push ${n ? n + ' change(s)' : 'this plan'} to ${c.key} (${dry.app}, update set "${dry.updateSet}")?`,
                initialValue: false,
            })
        );
        if (!go) {
            ctx.out.line(`Not pushed. The plan stays saved: ${hint}`);
            finish(ctx, 'push', c, { ...dry, next: hint }, false);
            return;
        }
    }
    const real: any = await step(ctx, `Pushing to ${c.key}`, () =>
        enginePush(c.client, { ...common, planHash: dry.planHash, dryRun: false })
    );
    renderPushed(ctx, real);
    finish(ctx, 'push', c, { ...real, plan: dry }, failed(real));
}

function renderPushed(ctx: Ctx, r: any): void {
    if (ctx.out.o.json) return;
    const c = ctx.out.c;
    if (r.refused) ctx.out.line(c.red('refused: ' + cliText(r.reason)));
    else if (r.failed) {
        ctx.out.line(c.red(`failed in chunk ${r.failed.chunk} of ${r.failed.of}: ${r.failed.message}`));
        if (r.note) ctx.out.line(cliText(r.note));
    } else if (r.dryRun === false) {
        ctx.out.line(c.green(`pushed ${r.pushed} record(s)/file(s)`) + c.dim(` (plan ${r.planHash})`));
        if (r.status) ctx.out.line(r.status.clean ? c.green('clean') : `status: ${JSON.stringify(r.status.counts)}`);
    }
}

/* ---------------- rename ---------------- */

export async function renameCmd(ctx: Ctx, from: string, to: string): Promise<void> {
    const ws = requireWorkspace(ctx);
    configure(dirname(ws), ws);
    const result: any = await engineRename({ workspace: ws, from, to });
    if (!ctx.out.o.json) renderRename(ctx.out, result);
    finish(ctx, 'rename', null, result, failed(result));
}

/* ---------------- Registration ---------------- */

export function registerWorkspace(program: Command, run: Run): void {
    const pullCmd = program
        .command('pull')
        .argument('[portal]', 'portal slug or sys_id (default: the current workspace’s portal)')
        .description(
            'Bring a portal into a local workspace: a fresh pull into a new folder, adopt a folder with files, or (inside a workspace) a three-way re-pull of what changed on the instance since your base: instance changes taken, local edits kept, collisions left as conflicts for rpf resolve. Read-only on the instance'
        )
        .option('--component <ids>', 'component workspace: components to add and pull (comma-separated <ns>/<key>)')
        .option('--app <scope>', 'component workspace: the application of a new one')
        .option('--name <name>', 'folder name for a new workspace (default: the portal slug)')
        .option('--out <folder>', 'the exact folder for a new workspace (default: <base>/<slug>)')
        .option('--update-set <name>', 'the in-progress update set pushes write into (name or sys_id)')
        .option('--mode <mode>', 'auto (default), fresh or adopt')
        .option('--keep-removed', 're-sync: leave records and files removed locally removed')
        .option('--check', 're-sync dry run: what a pull would take and the conflicts it would leave; writes nothing')
        .option(
            '--git',
            "fast-forward the workspace's git branch from its upstream (teammates' commits); not the instance"
        )
        .option('--ignore <keys>', 'comma-separated keys the workspace never pulls (kept in the manifest)')
        .option('--images <names>', 'comma-separated image names to pull even when no file names them')
        .option('--no-types', "don't refresh the editor types (tsconfig.json, .forge/types, .forge/deps) afterwards")
        .option('--no-deps', 'refresh the editor types without the .forge/deps copies of imported records');
    pullCmd.action(run((ctx) => pull(ctx, pullCmd.processedArgs[0], pullCmd.opts())));

    const statusCmd = program
        .command('status')
        .description(
            'Three-way status: behind / ahead of the instance, local changes, instance changes (who and when), conflicts, converged, renames, untracked files'
        )
        .option('--quick', 'one metadata read: behind / ahead counts and collisions, no file content');
    statusCmd.action(run((ctx) => status(ctx, statusCmd.opts())));

    const diffCmd = program
        .command('diff')
        .argument('[keys...]', 'keys or paths as status lists them (default: everything changed)')
        .description('Unified diffs for files, field diffs for portal.mjs records')
        .option('--against <side>', 'auto (default), base, instance or local-instance');
    diffCmd.action(run((ctx) => diff(ctx, diffCmd.processedArgs[0] || [], diffCmd.opts())));

    const resolve = program
        .command('resolve')
        .argument('[action]', 'take-instance, take-local or merge')
        .argument('[keys...]', 'keys or paths as status lists them')
        .description('Settle entries (usually conflicts) locally; never writes to the instance');
    resolve.action(run((ctx) => resolveCmd(ctx, resolve.processedArgs[0], resolve.processedArgs[1] || [])));

    const check = program
        .command('check')
        .description(
            'Everything a push would run into, without writing: status, Prettier, lint, the instance compile, the push dry run'
        )
        .option('--force', 'check the force push plan')
        .option('--tsc', 'also run tsc --noEmit over the components (needs typescript)')
        .option('--update-set', "also check the update set's coverage (needs read access to sys_update_xml)")
        .option('--remove-files <paths>', 'comma-separated source files to delete on the instance too');
    check.action(run((ctx) => checkCmd(ctx, check.opts())));

    const types = program
        .command('types')
        .description(
            'Editor types for VS Code: tsconfig.json (when missing), .forge/types/ (the host and React declarations) and .forge/deps/ (read-only copies of the records your components import). Every pull does it too. Read-only on the instance'
        )
        .option('--no-deps', 'local types only: no instance call, .forge/deps left as it is')
        .option('--tsconfig', 'write tsconfig.json even if an earlier init skipped it (never over your own)')
        .option('--no-tsconfig', "don't write tsconfig.json (remembered for later pulls)")
        .option('--check', 'report what is stale and write nothing (exit 1 when not up to date)');
    types.action(run((ctx) => typesCmd(ctx, types.opts())));

    const push = program
        .command('push')
        .description(
            'Two steps: the dry run (the instance’s plan and its hash), then, confirmed, the push of exactly that plan. Never deletes records'
        )
        .option('--force', 'make the instance match the files, overwriting instance changes (needs --confirm <slug>)')
        .option('--confirm <slug>', 'the portal slug, typed back for --force')
        .option('--plan-hash <hash>', 'push exactly this dry run (from an earlier rpforge push or check)')
        .option('--remove-files <paths>', 'comma-separated source files removed locally to delete on the instance')
        .option('--reprocess', 'finish an interrupted push: compile what it left and reprocess');
    push.action(run((ctx) => pushCmd(ctx, push.opts())));

    const rename = program
        .command('rename')
        .argument('<from>', 'the current key, e.g. page:pipeline')
        .argument('<to>', 'the new key, e.g. page:deals')
        .description('Rename a record so a push updates it (same sys_id) instead of creating a new one. Local only');
    rename.action(run((ctx) => renameCmd(ctx, rename.processedArgs[0], rename.processedArgs[1])));
}
