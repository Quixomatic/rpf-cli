import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import type { Command } from 'commander';
import { guidesDir } from '@quixomatic/rpf-core/guides.ts';
import { CliError, EXIT, usage } from '#src/out.ts';
import type { Ctx } from '#src/context.ts';
import { rel } from '#src/render.ts';
import { VERSION } from '#src/version.ts';

/**
 * The built-in agent skills (.plans/rp-cli.md §5): Claude Code skills shipped inside the package (skills/<name>/
 * SKILL.md plus reference pages), copied into a project's .claude/skills/ (or ~/.claude/skills/ with --global).
 *
 * A lock file next to them (.claude/skills/.rpforge-skills.json) records, per skill, the rpforge version that wrote
 * it and each file's sha256 as written. `update` replaces a file only when it still has the hash it was written
 * with; a file the user edited is left alone and reported (--force overwrites it after saving it as <file>.orig).
 * Files and skills the package no longer ships are reported, never deleted.
 */

type Run = (fn: (ctx: Ctx) => Promise<void> | void) => (...a: any[]) => Promise<void>;

export const LOCK_FILE = '.rpforge-skills.json';

export interface SkillLock {
    tool: 'rpforge';
    cliVersion: string;
    skills: Record<string, { version: string; files: Record<string, string> }>;
}

export interface BundledSkill {
    name: string;
    description: string;
    dir: string;
    /** Relative path (forward slashes) → sha256 of the bytes. */
    files: Record<string, string>;
}

export type SkillState = 'not-installed' | 'up-to-date' | 'outdated' | 'edited';

const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

/* ---------------- Where things are ---------------- */

/**
 * The built-in skills: the package's skills/ folder (the built CLI; its build copies them from forge-core's guides,
 * the same files the Forge MCP serves as resources), or forge-core's guides/ when running from source.
 * RPFORGE_SKILLS_DIR overrides.
 */
export function bundledSkillsDir(): string {
    if (process.env.RPFORGE_SKILLS_DIR) return resolve(process.env.RPFORGE_SKILLS_DIR);
    const d = guidesDir();
    if (d && existsSync(join(d, 'react-portal', 'SKILL.md'))) return d;
    throw new CliError(
        EXIT.failed,
        'skills_missing',
        'The built-in skills are missing from this install: reinstall rpforge'
    );
}

/** Claude Code's user folder (CLAUDE_CONFIG_DIR, else ~/.claude). */
export function claudeHome(): string {
    return process.env.CLAUDE_CONFIG_DIR ? resolve(process.env.CLAUDE_CONFIG_DIR) : join(homedir(), '.claude');
}

/**
 * The project a skills install goes into: --dir, else the nearest folder at or above the current one that has
 * .git or .claude (never the home folder itself, whose .claude is the global one), else the current folder.
 */
export function projectRoot(dir?: string): string {
    return dir ? resolve(dir) : nearestProject(process.cwd());
}

/** The nearest folder at or above `start` with .git or .claude (never the home folder), else `start`. */
export function nearestProject(start: string): string {
    const from = resolve(start);
    const home = resolve(homedir());
    let d = from;
    for (;;) {
        if (d !== home && (existsSync(join(d, '.git')) || existsSync(join(d, '.claude')))) return d;
        const up = dirname(d);
        if (up === d) return from;
        d = up;
    }
}

export function skillsRoot(o: { global?: boolean; dir?: string }): string {
    return o.global ? join(claudeHome(), 'skills') : join(projectRoot(o.dir), '.claude', 'skills');
}

function listFiles(dir: string): string[] {
    const out: string[] = [];
    const walk = (d: string) => {
        for (const name of readdirSync(d).sort()) {
            const full = join(d, name);
            if (statSync(full).isDirectory()) walk(full);
            else out.push(relative(dir, full).split(sep).join('/'));
        }
    };
    walk(dir);
    return out;
}

/** The YAML frontmatter's name and description (single-line values; quotes stripped). */
export function frontmatter(md: string): Record<string, string> {
    const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(md);
    const out: Record<string, string> = {};
    if (!m) return out;
    for (const line of m[1].split(/\r?\n/)) {
        const kv = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
        if (kv) out[kv[1]] = kv[2].trim().replace(/^(['"])([\s\S]*)\1$/, '$2');
    }
    return out;
}

export function bundledSkills(): BundledSkill[] {
    const root = bundledSkillsDir();
    const out: BundledSkill[] = [];
    for (const name of readdirSync(root).sort()) {
        const dir = join(root, name);
        if (!statSync(dir).isDirectory() || !existsSync(join(dir, 'SKILL.md'))) continue;
        const files: Record<string, string> = {};
        for (const f of listFiles(dir)) files[f] = sha256(readFileSync(join(dir, f)));
        out.push({
            name,
            dir,
            files,
            description: frontmatter(readFileSync(join(dir, 'SKILL.md'), 'utf8')).description || '',
        });
    }
    return out;
}

export function readLock(root: string): SkillLock | null {
    const p = join(root, LOCK_FILE);
    if (!existsSync(p)) return null;
    try {
        const j = JSON.parse(readFileSync(p, 'utf8'));
        if (j && typeof j === 'object' && j.skills && typeof j.skills === 'object') return j as SkillLock;
    } catch {
        // A broken lock: treated as none (every existing file then counts as the user's).
    }
    return null;
}

function writeLock(root: string, lock: SkillLock): void {
    mkdirSync(root, { recursive: true });
    const sorted: SkillLock['skills'] = {};
    for (const k of Object.keys(lock.skills).sort()) sorted[k] = lock.skills[k];
    writeFileSync(join(root, LOCK_FILE), JSON.stringify({ ...lock, skills: sorted }, null, 4) + '\n');
}

function hashOf(file: string): string | null {
    return existsSync(file) ? sha256(readFileSync(file)) : null;
}

/* ---------------- State ---------------- */

export interface InstalledState {
    name: string;
    state: SkillState;
    version: string | null;
    /** Files changed since rpforge wrote them. */
    edited: string[];
    /** Files that differ from this rpforge's copy but are as an older rpforge wrote them. */
    outdated: string[];
}

export function installedState(root: string, skill: BundledSkill, lock: SkillLock | null): InstalledState {
    const entry = lock && lock.skills[skill.name];
    const dir = join(root, skill.name);
    if (!entry && !existsSync(join(dir, 'SKILL.md')))
        return { name: skill.name, state: 'not-installed', version: null, edited: [], outdated: [] };
    const edited: string[] = [];
    const outdated: string[] = [];
    for (const [f, b] of Object.entries(skill.files)) {
        const i = hashOf(join(dir, f));
        if (i === b) continue;
        const l = entry ? entry.files[f] : undefined;
        if (i === null || (l && i === l)) outdated.push(f);
        else edited.push(f);
    }
    return {
        name: skill.name,
        state: edited.length ? 'edited' : outdated.length ? 'outdated' : 'up-to-date',
        version: entry ? entry.version : null,
        edited,
        outdated,
    };
}

/* ---------------- Install / update ---------------- */

export interface SkillReport {
    name: string;
    action: 'installed' | 'updated' | 'unchanged' | 'kept-edits';
    version: string;
    created: string[];
    updated: string[];
    unchanged: string[];
    /** Edited by the user and left alone (rerun with --force to overwrite; yours is saved as .orig). */
    edited: string[];
    /** Edited by the user and overwritten (--force): the user's copy is in <file>.orig. */
    overwritten: string[];
    /** Recorded in the lock but no longer shipped: left in place, no longer tracked. */
    obsolete: string[];
}

export interface SyncResult {
    root: string;
    lockFile: string;
    dryRun: boolean;
    skills: SkillReport[];
    /** Skills in the lock that this rpforge no longer ships: left in place. */
    noLongerShipped: string[];
}

export function syncSkills(
    root: string,
    o: { mode: 'install' | 'update'; only?: string[]; force?: boolean; dryRun?: boolean }
): SyncResult {
    const bundled = bundledSkills();
    const byName = new Map(bundled.map((s) => [s.name, s]));
    for (const n of o.only || [])
        if (!byName.has(n)) throw usage(`--only ${n}: no such skill (${bundled.map((s) => s.name).join(', ')})`);
    const prior = readLock(root);
    const lock: SkillLock = { tool: 'rpforge', cliVersion: VERSION, skills: { ...((prior && prior.skills) || {}) } };
    let names: string[];
    if (o.mode === 'update') {
        const installed = Object.keys(lock.skills).filter((n) => byName.has(n));
        if (!installed.length)
            throw usage(
                `No rpforge skills are installed in ${rel(root)}: rpforge skills install${root.startsWith(claudeHome()) ? ' --global' : ''}`
            );
        names = o.only && o.only.length ? installed.filter((n) => o.only!.includes(n)) : installed;
    } else names = o.only && o.only.length ? o.only : bundled.map((s) => s.name);

    const reports: SkillReport[] = [];
    for (const name of names) {
        const skill = byName.get(name)!;
        const entry = prior && prior.skills[name];
        const dir = join(root, name);
        const fresh = !entry && !existsSync(dir);
        const r: SkillReport = {
            name,
            action: 'unchanged',
            version: VERSION,
            created: [],
            updated: [],
            unchanged: [],
            edited: [],
            overwritten: [],
            obsolete: [],
        };
        const files: Record<string, string> = {};
        for (const [f, b] of Object.entries(skill.files)) {
            const target = join(dir, f);
            const i = hashOf(target);
            const l = entry ? entry.files[f] : undefined;
            const write = () => {
                if (o.dryRun) return;
                mkdirSync(dirname(target), { recursive: true });
                copyFileSync(join(skill.dir, f), target);
            };
            if (i === b) {
                r.unchanged.push(f);
                files[f] = b;
            } else if (i === null) {
                write();
                r.created.push(f);
                files[f] = b;
            } else if (l && i === l) {
                write();
                r.updated.push(f);
                files[f] = b;
            } else if (o.force) {
                if (!o.dryRun) copyFileSync(target, target + '.orig');
                write();
                r.overwritten.push(f);
                files[f] = b;
            } else {
                r.edited.push(f);
                if (l) files[f] = l;
            }
        }
        for (const f of Object.keys((entry && entry.files) || {})) if (!(f in skill.files)) r.obsolete.push(f);
        if (r.edited.length) {
            r.action = 'kept-edits';
            r.version = (entry && entry.version) || VERSION;
        } else if (fresh) r.action = 'installed';
        else if (r.created.length || r.updated.length || r.overwritten.length) r.action = 'updated';
        lock.skills[name] = { version: r.version, files };
        reports.push(r);
    }
    const noLongerShipped = Object.keys(lock.skills).filter((n) => !byName.has(n));
    if (!o.dryRun) writeLock(root, lock);
    return { root, lockFile: join(root, LOCK_FILE), dryRun: !!o.dryRun, skills: reports, noLongerShipped };
}

/* ---------------- Commands ---------------- */

function onlyList(v: string | undefined): string[] | undefined {
    if (!v) return undefined;
    const out = v
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean);
    return out.length ? out : undefined;
}

function renderSync(ctx: Ctx, r: SyncResult): void {
    const k = ctx.out.c;
    const pre = r.dryRun ? k.dim('(dry run) ') : '';
    for (const s of r.skills) {
        const n = s.created.length + s.updated.length + s.overwritten.length;
        const what =
            s.action === 'installed'
                ? k.green(`installed ${s.name}`)
                : s.action === 'updated'
                  ? k.green(`updated ${s.name}`)
                  : s.action === 'kept-edits'
                    ? k.yellow(`${s.name}: your edits kept`)
                    : k.dim(`${s.name} up to date`);
        ctx.out.line(`${pre}${what}${n ? k.dim(` (${n} file${n === 1 ? '' : 's'} written)`) : ''}`);
        for (const f of s.edited)
            ctx.out.line(
                k.yellow(`  ~ ${f}`) +
                    k.dim('  edited since rpforge wrote it: left alone (--force overwrites, saving yours as .orig)')
            );
        for (const f of s.overwritten) ctx.out.line(k.yellow(`  ! ${f}`) + k.dim(`  overwritten; yours is ${f}.orig`));
        for (const f of s.obsolete) ctx.out.line(k.dim(`  - ${f}  no longer shipped: left in place`));
    }
    for (const n of r.noLongerShipped) ctx.out.line(k.dim(`${n}: no longer shipped by rpforge: left in place`));
    ctx.out.line(k.dim(`in ${rel(r.root)}`));
}

export async function skillsInstall(
    ctx: Ctx,
    mode: 'install' | 'update',
    o: { global?: boolean; force?: boolean; only?: string }
): Promise<void> {
    const root = skillsRoot({ global: o.global, dir: ctx.opts.dir });
    const r = syncSkills(root, { mode, only: onlyList(o.only), force: o.force, dryRun: ctx.opts.dryRun });
    if (!ctx.out.o.json) renderSync(ctx, r);
    ctx.out.result(`skills ${mode}`, { version: VERSION, ...r });
}

export async function skillsList(ctx: Ctx): Promise<void> {
    const bundled = bundledSkills();
    const places = [
        { where: 'project', root: skillsRoot({ dir: ctx.opts.dir }) },
        { where: 'global', root: skillsRoot({ global: true }) },
    ];
    const result = places.map((p) => {
        const lock = readLock(p.root);
        return { where: p.where, root: p.root, skills: bundled.map((s) => installedState(p.root, s, lock)) };
    });
    if (!ctx.out.o.json) {
        const k = ctx.out.c;
        ctx.out.line(`rpforge ${VERSION} ships ${bundled.length} skill${bundled.length === 1 ? '' : 's'}:`);
        for (const s of bundled) {
            const n = Object.keys(s.files).length;
            ctx.out.line(`  ${k.bold(s.name)}  ${k.dim(n + (n === 1 ? ' file' : ' files'))}`);
            if (s.description)
                ctx.out.line(
                    k.dim('    ' + (s.description.length > 160 ? s.description.slice(0, 159) + '…' : s.description))
                );
        }
        for (const p of result) {
            ctx.out.line(`\n${p.where} (${rel(p.root)}):`);
            for (const s of p.skills) {
                const tag =
                    s.state === 'up-to-date'
                        ? k.green('up to date')
                        : s.state === 'outdated'
                          ? k.yellow(
                                'update available (rpforge skills update' +
                                    (p.where === 'global' ? ' --global' : '') +
                                    ')'
                            )
                          : s.state === 'edited'
                            ? k.yellow(`edited: ${s.edited.join(', ')}`)
                            : k.dim('not installed');
                ctx.out.line(`  ${s.name}  ${tag}${s.version ? k.dim('  from rpforge ' + s.version) : ''}`);
            }
        }
    }
    ctx.out.result('skills list', {
        version: VERSION,
        bundled: bundled.map((s) => ({ name: s.name, description: s.description, files: Object.keys(s.files) })),
        installed: result,
    });
}

/** For doctor: one line about the installed skills ('' when none are installed anywhere). */
export function skillsHealth(dir?: string): { level: 'ok' | 'warn' | 'info'; message: string; fix?: string } | null {
    let bundled: BundledSkill[];
    try {
        bundled = bundledSkills();
    } catch (e) {
        return { level: 'warn', message: (e as Error).message, fix: 'reinstall rpforge' };
    }
    const found: string[] = [];
    let outdated = false;
    let global = false;
    for (const g of [false, true]) {
        const root = skillsRoot({ global: g, dir });
        const lock = readLock(root);
        if (!lock) continue;
        for (const s of bundled) {
            const st = installedState(root, s, lock);
            if (st.state === 'not-installed') continue;
            found.push(`${s.name} (${g ? 'global' : 'project'}: ${st.state})`);
            if (st.state === 'outdated') {
                outdated = true;
                global = global || g;
            }
        }
    }
    if (!found.length) return null;
    return outdated
        ? {
              level: 'warn',
              message: `skills older than rpforge ${VERSION}: ${found.join(', ')}`,
              fix: `rpforge skills update${global ? ' --global' : ''}`,
          }
        : { level: 'ok', message: `skills: ${found.join(', ')}` };
}

export function registerSkills(program: Command, run: Run): void {
    const group = program
        .command('skills')
        .description('The built-in Claude Code skills (React Portal authoring, themes): install, update, list');
    const install = group
        .command('install')
        .description(
            "Copy the skills into the project's .claude/skills/ (or ~/.claude/skills/ with --global); files you edited are kept unless --force"
        )
        .option('--global', 'install into ~/.claude/skills/ (CLAUDE_CONFIG_DIR) instead of the project')
        .option('--force', 'overwrite files you edited (yours are saved as <file>.orig)')
        .option('--only <names>', 'comma-separated skill names (default: all)');
    install.action(run((ctx) => skillsInstall(ctx, 'install', install.opts())));
    const update = group
        .command('update')
        .description(
            'Bring installed skills up to this rpforge; a file you edited is reported and left alone unless --force'
        )
        .option('--global', 'the skills in ~/.claude/skills/')
        .option('--force', 'overwrite files you edited (yours are saved as <file>.orig)')
        .option('--only <names>', 'comma-separated skill names (default: every installed one)');
    update.action(run((ctx) => skillsInstall(ctx, 'update', update.opts())));
    group
        .command('list')
        .description('The skills this rpforge ships, and their state in the project and in ~/.claude/skills/')
        .action(run((ctx) => skillsList(ctx)));
}
