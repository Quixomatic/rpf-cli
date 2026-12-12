import { relative } from 'node:path';
import type { Out } from './out.ts';
import { dependencyLine, plannedDependency } from '@quixomatic/rpf-core/apps.ts';

/**
 * Human output for the workspace commands. Only the presentation is the CLI's own: every value printed comes from
 * the engine's result object, which `--json` prints unchanged (the same object the MCP's workspace tools return).
 */

/** A path relative to the current folder ('.' for the folder itself). */
export function rel(p: string): string {
    if (!p) return p;
    const r = relative(process.cwd(), p);
    return r === '' ? '.' : r.startsWith('..') && r.split(/[\\/]/).length > 3 ? p : r;
}

/** The engine's hints name the MCP tools; on the terminal they read as rpforge commands. */
export function cliText(s: string): string {
    return String(s)
        .replace(
            /workspace_rename \{ from: "([^"]+)", to: "([^"]+)" \}/g,
            (_m, a, b) => `rpforge rename ${quoteArg(a)} ${quoteArg(b)}`
        )
        .replace(/workspace_push \{ workspace, planHash: "([0-9a-f]+)"(, force: true)? \}/g, (_m, h, f) =>
            f ? `rpforge push --force --plan-hash ${h} --confirm <slug>` : `rpforge push --plan-hash ${h}`
        )
        .replace(/workspace_push \{ dryRun: true \}/g, 'rpforge push')
        .replace(/push with force: true/g, 'push --force')
        .replace(/\bPass updateSet:/g, 'Pass --update-set:')
        .replace(/pull with updateSet:/g, 'rpforge pull --update-set')
        .replace(/\bworkspace_(pull|status|diff|resolve|check|push|rename)\b/g, 'rpforge $1');
}

function quoteArg(s: string): string {
    return /^[A-Za-z0-9:/@._#-]+$/.test(s) ? s : JSON.stringify(s);
}

const CHANGE: Record<string, string> = { changed: 'M', new: '+', removed: '-', deleted: 'D' };

function lineText(ln: any): string {
    const sym = CHANGE[ln.change] || (ln.files ? 'M' : '·');
    let s = `${sym} ${ln.key}`;
    if (ln.files && Object.keys(ln.files).length) {
        const parts = Object.entries(ln.files).map(([f, c]) => `${f}${c === 'changed' ? '' : ' ' + c}`);
        s += `  (${parts.join(', ')})`;
    }
    if (ln.renamedTo) s += `  → renamed to ${ln.renamedTo}`;
    if (ln.renamedFrom) s += `  ← renamed from ${ln.renamedFrom}`;
    if (ln.updatedBy) s += `  by ${ln.updatedBy}${ln.updatedOn ? ' ' + ln.updatedOn : ''}`;
    if (ln.note) s += `  [${ln.note}]`;
    return s;
}

function section(out: Out, title: string, items: any[] | undefined, color: (s: string) => string): void {
    if (!items || !items.length) return;
    out.line(color(title));
    for (const it of items) out.line('  ' + (typeof it === 'string' ? cliText(it) : lineText(it)));
}

export function renderStatus(out: Out, r: any): void {
    const c = out.c;
    const portal = r.portal ? r.portal.slug : '';
    out.line(
        `${c.bold(portal)} on ${r.on}  ${c.dim(`(${r.app}, update set "${r.updateSet}", synced ${r.syncedAt || '?'})`)}`
    );
    const n = r.counts || {};
    if (typeof r.behind === 'number') out.line(syncText(out, r.behind, r.ahead));
    if (r.git) gitLine(out, r.git);
    out.line(
        r.clean
            ? c.green('clean') + c.dim(`  ${n.clean || 0} unchanged`)
            : `${n.local || 0} local, ${n.instance || 0} instance, ${c.red(String(n.conflicts || 0) + ' conflict(s)')}, ${n.converged || 0} converged`
    );
    section(out, 'Conflicts (both sides changed them: rpforge diff, then rpforge resolve)', r.conflicts, c.red);
    section(out, 'Local changes (rpforge push writes them)', r.local, c.green);
    section(out, 'Instance changes (rpforge pull takes them)', r.instance, c.cyan);
    section(out, 'Converged (the same change on both sides)', r.converged, c.dim);
    if (r.renames && r.renames.length) {
        out.line(c.cyan('Renamed on the instance'));
        for (const x of r.renames) out.line(`  ${x.from} → ${x.to}`);
    }
    if (r.localRenames && r.localRenames.length) {
        out.line(c.green('Local renames (pushed as updates of the same record)'));
        for (const x of r.localRenames) out.line(`  ${x.from} → ${x.to}`);
    }
    section(out, 'Conflict markers left in', r.markers, c.red);
    section(out, 'Untracked files', r.untracked, c.yellow);
    section(out, 'Hints', r.hints, c.yellow);
    section(out, 'Notes', r.notes, c.dim);
    const gitBehind = !!(r.git && r.git.behind && !r.git.branchAhead);
    if (!r.clean || gitBehind) {
        const next: string[] = [];
        // Git first: teammates' commits may already hold the instance changes (and their base).
        if (gitBehind) next.push('rpforge pull --git');
        if (n.conflicts) next.push('rpforge diff <key>', 'rpforge resolve <take-instance|take-local|merge> <key>');
        if (n.instance) next.push('rpforge pull');
        if (n.local && !n.conflicts) next.push('rpforge check', 'rpforge push');
        if (next.length) out.line(c.dim('next: ' + next.join('  ·  ')));
    }
}

/**
 * "behind the instance by N · ahead by M", the way git reports a branch against its upstream.
 * @param out the output
 * @param behindBy records the instance changed since the base
 * @param aheadBy records changed locally since the base
 */
export function syncText(out: Out, behindBy: number, aheadBy: number): string {
    const c = out.c;
    if (!behindBy && !aheadBy) return c.green('up to date with the instance');
    const parts: string[] = [];
    if (behindBy) parts.push(c.cyan(`behind the instance by ${behindBy}`) + c.dim(' (rpforge pull)'));
    if (aheadBy) parts.push(c.green(`ahead by ${aheadBy}`) + c.dim(' (rpforge push)'));
    return parts.join(' · ');
}

/**
 * The git upstream in one line ("git main ↔ origin/main: behind 2 · ahead 1"); nothing when there is no remote.
 * @param out the output
 * @param g the engine's git state (git-sync.ts)
 */
export function gitLine(out: Out, g: any): void {
    const c = out.c;
    if (!g || !g.upstream) return;
    const parts: string[] = [];
    if (g.behind) parts.push(c.cyan(`behind ${g.behind}`));
    if (g.ahead) parts.push(c.green(`ahead ${g.ahead}`));
    const state = parts.length ? parts.join(' · ') : c.green('up to date');
    const fetch = g.fetchError ? c.yellow(`  (fetch failed: ${g.fetchError})`) : '';
    out.line(`git ${g.branch} ↔ ${g.upstream}: ${state}${fetch}`);
    if (g.branchBehind && g.branchAhead) out.line(c.yellow('  ' + g.next));
}

/** A push's stale-base warnings: git behind its upstream, the instance changed since the base. */
export function renderStale(out: Out, r: any): void {
    const c = out.c;
    if (r.gitFirst) out.line(c.yellow('! ' + cliText(r.gitFirst)));
    if (r.pullFirst) out.line(c.yellow('! ' + cliText(r.pullFirst)));
}

/** `rpforge pull --git`: the fast-forward, or why git refused it. */
export function renderGitPull(out: Out, r: any): void {
    const c = out.c;
    if (r.refused) {
        out.line(c.red('not pulled: ' + r.reason));
        return;
    }
    if (!r.changed || !r.from) {
        out.line(c.green(`git: up to date with ${r.git && r.git.upstream ? r.git.upstream : 'the upstream'}`));
        return;
    }
    out.line(
        `${c.bold('Fast-forwarded')} ${r.git.branch} to ${r.git.upstream}: ${r.changed.length} file(s) in this workspace`
    );
    for (const f of r.changed.slice(0, 30)) out.line('  ' + f);
    if (r.baseReset)
        out.line(c.dim('forge.workspace.json came with it: the instance base is rebuilt from it at the next status'));
    out.line(c.dim('next: rpforge status --quick  ·  rpforge pull (the instance)  ·  rpforge push'));
}

/** `rpf status --quick`: the metadata check (behind / ahead, incoming changes, collisions). */
export function renderBehind(out: Out, r: any): void {
    const c = out.c;
    const name = r.portal && r.portal.slug ? r.portal.slug : r.app;
    out.line(`${c.bold(name)} on ${r.on}  ${c.dim(`(synced ${r.syncedAt || '?'})`)}`);
    out.line(syncText(out, r.behind, r.ahead));
    if (r.git) gitLine(out, r.git);
    if (r.changes && r.changes.length) {
        out.line(c.cyan('Changed on the instance since your base'));
        for (const x of r.changes) {
            const verb = x.change === 'changed' ? '' : x.change + ' ';
            const who = x.updatedBy ? c.dim(`  ${x.updatedBy} ${x.updatedOn || ''}`) : '';
            const clash = x.localEdit ? c.red('  also edited here: a conflict') : '';
            out.line(`  ${verb}${x.key}${who}${clash}`);
        }
    }
    for (const n of r.notes || []) out.line(c.dim('note: ' + cliText(n)));
    // Both behind: git first (a teammate's commits may already hold the instance changes), then the instance.
    const steps: string[] = [];
    if (r.git && r.git.behind && !r.git.branchAhead) steps.push('rpforge pull --git');
    if (r.behind) steps.push('rpforge pull --check', 'rpforge pull');
    if (steps.length) out.line(c.dim('next: ' + steps.join('  ·  ')));
}

/** `rpf pull --check`: what the re-pull would take, restore and leave as conflicts. */
export function renderPullPlan(out: Out, r: any): void {
    const c = out.c;
    if (r.upToDate) {
        out.line(c.green('Nothing to take: the workspace has the latest from the instance'));
        return;
    }
    out.line(`${c.bold('A pull would')} ${c.dim('(dry run; nothing written)')}`);
    section(out, 'Take from the instance (no local edits there)', r.take, c.cyan);
    section(out, 'Leave as conflicts (changed on both sides: rpforge diff, then rpforge resolve)', r.conflicts, c.red);
    section(out, 'Restore (removed locally)', r.restore, c.yellow);
    if (r.keptLocal && r.keptLocal.length) out.line(c.green(`Keep ${r.keptLocal.length} local change(s)`));
    for (const n of r.notes || []) out.line(c.dim('note: ' + cliText(n)));
    out.line(c.dim('next: rpforge pull'));
}

export function renderPull(out: Out, r: any): void {
    const c = out.c;
    if (r.mode === 'resync' || r.taken) {
        out.line(`${c.bold('Re-synced')} ${rel(r.dir || '')}`);
        const list = (title: string, xs: string[] | undefined) => {
            if (xs && xs.length) out.line(`${title}: ${xs.join(', ')}`);
        };
        list('taken from the instance', r.taken);
        list('restored', r.restored);
        list(c.red('conflicts (kept local; instance copy in .forge/conflicts/)'), r.conflicts);
        if (r.status) out.line(r.status.clean ? c.green('clean') : `status: ${countsText(r.status.counts)}`);
    } else {
        out.line(
            `${c.bold(r.mode === 'adopt' ? 'Adopted' : 'Pulled')} ${r.portal ? r.portal.slug : r.app ? r.app.scope + ' components' : ''} into ${rel(r.dir)}`
        );
        if (r.updateSet) out.line(c.dim(`pushes write into update set "${r.updateSet.name}"`));
        if (r.counts)
            out.line(
                Object.entries(r.counts)
                    .filter(([, v]) => v)
                    .map(([k, v]) => `${v} ${k}`)
                    .join(', ')
            );
        if (r.differences) {
            const d = r.differences;
            out.line(
                `differences from the instance: ${(d.onlyLocal || []).length} only local, ${(d.onlyInstance || []).length} only on the instance, ${(d.differ || []).length} differ`
            );
        }
    }
    for (const n of r.notes || []) out.line(c.dim('note: ' + cliText(n)));
    for (const k of r.unknownIgnores || []) out.line(c.yellow(`ignore key matches nothing: ${k}`));
    if (r.missingIncludes && r.missingIncludes.length)
        out.line(c.yellow(`missing includes: ${JSON.stringify(r.missingIncludes)}`));
    if (r.types) {
        if (r.types.error) out.line(c.yellow(`editor types not written: ${cliText(r.types.error)}`));
        else {
            out.line(c.dim(`editor types: ${typesLine(r.types)}`));
            for (const w of r.types.warnings || []) out.line(c.yellow('warn ') + cliText(w));
        }
    }
}

/**
 * One line about a types run: the root config and the dependency copies.
 * @param t the workspace_types result
 */
function typesLine(t: any): string {
    const root: Record<string, string> = {
        written: 'tsconfig.json written',
        linked: 'tsconfig.json linked',
        own: 'tsconfig.json is your own',
        skipped: 'tsconfig.json skipped',
        left: 'tsconfig.json left alone',
    };
    const d = t.deps || {};
    const deps = d.skipped
        ? `.forge/deps not refreshed (${d.skipped})`
        : `.forge/deps ${d.records || 0} record(s), ${d.files || 0} file(s)`;
    return `${root[t.tsconfig] || t.tsconfig} · ${deps}`;
}

/**
 * `rpf types`: what was written, or (--check) what is stale.
 * @param out the output
 * @param r the workspace_types result
 */
export function renderTypes(out: Out, r: any): void {
    const c = out.c;
    if ('upToDate' in r) {
        out.line(r.upToDate ? c.green('Editor types are up to date') : c.yellow('Editor types are stale'));
        out.line(`tsconfig.json: ${r.tsconfig}`);
        for (const f of r.stale || []) out.line(`  stale: ${f}`);
        const d = r.deps || {};
        if (d.never) out.line(`.forge/deps: never copied (${d.imports || 0} imported record(s))`);
        else {
            out.line(`.forge/deps: ${d.records} record(s), copied ${d.fetchedAt}`);
            if (d.notCopied) out.line(`  imported but not copied: ${d.notCopied.join(', ')}`);
        }
        for (const w of r.warnings || []) out.line(c.yellow('warn ') + cliText(w));
        if (!r.upToDate) out.line(c.dim('rpf types writes them'));
        return;
    }
    out.line(`${c.bold('Editor types')} for ${rel(r.dir || '')}: ${typesLine(r)}`);
    const files = (r.written || []).length;
    out.line(
        c.dim(files ? `wrote ${files} file(s): ${r.written.join(', ')}` : 'nothing to rewrite under .forge/types')
    );
    const d = r.deps || {};
    if (d.missing && d.missing.length) out.line(c.dim(`not on the instance (typed as any): ${d.missing.join(', ')}`));
    for (const f of d.failed || []) out.line(c.yellow(`could not read ${f.id}: ${cliText(f.error)}`));
    for (const w of r.warnings || []) out.line(c.yellow('warn ') + cliText(w));
    if (r.next) out.line(c.dim(`next: ${cliText(r.next)}`));
}

export function countsText(n: any): string {
    if (!n) return '';
    return `${n.local || 0} local, ${n.instance || 0} instance, ${n.conflicts || 0} conflict(s), ${n.converged || 0} converged`;
}

function val(v: unknown): string {
    const s = typeof v === 'string' ? JSON.stringify(v) : JSON.stringify(v);
    return s === undefined ? 'undefined' : s.length > 200 ? s.slice(0, 200) + '…' : s;
}

export function renderDiff(out: Out, r: any): void {
    const c = out.c;
    if (!r.entries || !r.entries.length) out.line(c.dim('no differences'));
    for (const e of r.entries || []) {
        out.line(c.bold(`${e.id}`) + c.dim(`  ${e.state}${e.change ? ' (' + e.change + ')' : ''}`));
        if (e.note) out.line(c.dim('  ' + e.note));
        for (const d of e.diffs || []) {
            const head = `${d.from} → ${d.to}`;
            if (d.unavailable) out.line(c.dim(`  ${head}: ${d.unavailable}`));
            else if (d.binary)
                out.line(`  ${head}: binary (${String(d[d.from]).slice(0, 12)} → ${String(d[d.to]).slice(0, 12)})`);
            else if (d.diff !== undefined) {
                for (const ln of String(d.diff).split('\n')) {
                    if (ln.startsWith('+') && !ln.startsWith('+++')) out.line(c.green(ln));
                    else if (ln.startsWith('-') && !ln.startsWith('---')) out.line(c.red(ln));
                    else if (ln.startsWith('@@')) out.line(c.cyan(ln));
                    else out.line(ln);
                }
            } else {
                out.line(c.dim(`  ${head}`));
                if (d.created !== undefined) out.line(c.green(`  + ${val(d.created)}`));
                if (d.removed !== undefined) out.line(c.red(`  - ${val(d.removed)}`));
                for (const f of d.fields || [])
                    out.line(`  ${f.path}: ${c.red(val(f[d.from]))} → ${c.green(val(f[d.to]))}`);
                if (d.moved) out.line(`  moved: ${d.moved[d.from]} → ${d.moved[d.to]}`);
            }
        }
        if (e.truncated) out.line(c.yellow('  (truncated: ask for this key alone)'));
    }
    if (r.unknownKeys && r.unknownKeys.length) out.line(c.yellow(`nothing matches: ${r.unknownKeys.join(', ')}`));
}

export function renderResolve(out: Out, r: any): void {
    const c = out.c;
    if (r.error) return;
    out.line(`${r.action}: ${r.resolved.length ? r.resolved.join(', ') : 'nothing resolved'}`);
    for (const m of r.merged || []) out.line(c.green(`  merged ${m.id}`));
    for (const x of r.conflicts || []) {
        out.line(c.red(`  conflict ${x.id}${x.note ? ': ' + x.note : ''}`));
        for (const f of x.fields || [])
            out.line(`    ${f.path}: base ${val(f.base)}, local ${val(f.local)}, instance ${val(f.instance)}`);
    }
    for (const s of r.skipped || []) out.line(c.yellow(`  skipped ${s.id}: ${cliText(s.reason)}`));
    if (r.unknownKeys && r.unknownKeys.length) out.line(c.yellow(`nothing matches: ${r.unknownKeys.join(', ')}`));
    if (r.status) out.line(r.status.clean ? c.green('clean') : `status: ${countsText(r.status.counts)}`);
}

export function renderRename(out: Out, r: any): void {
    const c = out.c;
    out.line(`${c.green('renamed')} ${r.renamed.from} → ${r.renamed.to}`);
    if (r.keysMoved) out.line(c.dim(`${r.keysMoved} key(s) moved`));
    for (const ref of r.references || [])
        out.line(c.dim(`  reference: ${typeof ref === 'string' ? ref : JSON.stringify(ref)}`));
    for (const f of r.changed || []) out.line(c.dim(`  changed: ${typeof f === 'string' ? f : JSON.stringify(f)}`));
    for (const s of [r.tracked, r.how, r.warning, r.next]) if (s) out.line(cliText(s));
}

/** One push plan (dry run, or check's push part): every chunk's creates / updates / deactivations / deletions. */
export function renderPlan(out: Out, r: any): void {
    const c = out.c;
    for (const ch of r.chunks || []) {
        if (ch.summary) out.line(c.bold(cliText(ch.summary)));
        for (const x of ch.creates || []) out.line(c.green(`  + ${x.display || x.table}`) + c.dim(`  ${x.table}`));
        for (const x of ch.updates || []) {
            out.line(c.yellow(`  ~ ${x.display || x.id}`) + c.dim(`  ${x.table}`));
            for (const [f, v] of Object.entries(x.changes || {}) as [string, any][])
                out.line(`      ${f}: ${c.red(val(v.from))} → ${c.green(val(v.to))}`);
        }
        for (const x of ch.deactivates || []) out.line(c.red(`  ⊘ deactivates ${x.display || x.id}`));
        for (const x of ch.deletes || []) out.line(c.red(`  x deletes source file ${x.path || x.display}`));
        for (const w of ch.warnings || []) out.line(c.yellow(`  ! ${w}`));
    }
    for (const o of r.overwrites || [])
        out.line(
            c.red(`  overwrites ${o.id}${o.updatedBy ? ` (changed by ${o.updatedBy} ${o.updatedOn || ''})` : ''}`)
        );
    for (const k of r.kept || []) out.line(c.dim(`  kept ${k.id}${k.note ? ': ' + k.note : ''}`));
    for (const s of r.instanceChangesLeftAlone || []) out.line(c.dim(`  left alone (instance change): ${s.id}`));
    for (const p of r.problems || []) out.line(c.red(`  problem: ${cliText(p)}`));
    if (r.pending) out.line(c.yellow(`  finishes an interrupted push: ${JSON.stringify(r.pending)}`));
    // The dependency on React Portal the instance plans for the owning app (scoped and global applications).
    const dep = plannedDependency(r);
    if (dep && dep.action !== 'none') out.line(c.cyan(`  dependency: ${cliText(dependencyLine(dep))}`));
}

/**
 * Prints a workspace_check report: ok, problems, warnings (they don't affect ok), local checks, compiles, the push
 * dry run and the update set coverage.
 * @param out the output
 * @param r the check result
 */
export function renderCheck(out: Out, r: any): void {
    const c = out.c;
    out.line(`${r.ok ? c.green('ok') : c.red('not ok')}  ${r.portal ? r.portal.slug : ''} ${c.dim(rel(r.dir || ''))}`);
    for (const p of r.problems || []) out.line(c.red(`  ✗ ${cliText(p)}`));
    for (const w of r.warnings || []) out.line(c.yellow(`  ! ${cliText(w)}`));
    const l = r.local || {};
    if (l.prettier)
        out.line(
            `prettier: ${l.prettier.checked} checked${l.prettier.unformatted.length ? ', not formatted: ' + l.prettier.unformatted.join(', ') : ''}`
        );
    for (const h of l.lint || []) out.line(c.yellow(`  ${h.file}:${h.line} ${h.rule}: ${h.message}`));
    if (l.tsc) out.line(`tsc: ${typeof l.tsc === 'string' ? l.tsc : JSON.stringify(l.tsc).slice(0, 400)}`);
    const inst = r.instance || {};
    const bad = (inst.compiles || []).filter((x: any) => !x.ok);
    out.line(`compiles: ${(inst.compiles || []).length} checked${bad.length ? c.red(`, ${bad.length} failing`) : ''}`);
    for (const b of bad)
        out.line(
            c.red(`  ${b.component || b.uid || b.key || ''}: ${JSON.stringify(b.errors || b.error || b).slice(0, 300)}`)
        );
    const push = inst.push || {};
    if (push.refused) out.line(c.red(`push: refused: ${cliText(push.reason)}`));
    else if (push.nothingToPush) out.line(`push: ${c.dim('nothing to push')}`);
    else {
        renderPlan(out, push);
        if (push.planHash)
            out.line(`planHash ${push.planHash}  ${c.dim('(rpforge push --plan-hash ' + push.planHash + ')')}`);
    }
    if (r.updateSet) {
        const u = r.updateSet;
        out.line(
            u.error
                ? c.red(`update set: ${u.error}`)
                : u.ok
                  ? c.green('update set: complete')
                  : c.red(`update set: ${u.counts && u.counts.gaps} gap(s)`)
        );
    }
    const s = r.status || {};
    if (s.hints) for (const h of s.hints) out.line(c.yellow(`hint: ${cliText(h)}`));
}
