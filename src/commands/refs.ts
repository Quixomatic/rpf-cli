import { resolve } from 'node:path';
import type { Command } from 'commander';
import { ForgeClient } from '@quixomatic/forge-core/client.ts';
import {
    REF_LICENSES,
    RefError,
    addFiles,
    getRef,
    licenseNote,
    linkFolder,
    listRefs,
    readRefFile,
    removeRef,
    updateRef,
    viewRef,
    type RefLicense,
} from '@quixomatic/forge-core/refs/refs.ts';
import { captureReference, type CaptureMode } from '@quixomatic/forge-core/refs/capture.ts';
import { CliError, EXIT, usage } from '../out.ts';
import { resolveFor, type Ctx } from '../context.ts';
import { currentWorkspace } from './workspace.ts';

/**
 * `rpf refs` (.plans/forge-portal-builder.md §7): the workspace's design references in `references/`, the same
 * functions as the MCP's ref_* tools and Forge's References tab.
 *
 *   rpf refs list [--json]
 *   rpf refs add <files…> [--title t] [--id id] [--into id] [--license study-only|own|permissive] [--notes text]
 *   rpf refs add --link <folder> [--title t] [--license …]
 *   rpf refs capture <url> [--widths 1440,390] [--modes light,dark] [--of-instance] [--id id] [--title t]
 *   rpf refs show <id> [file] [--from n] [--to n]
 *   rpf refs set <id> [--title t] [--license …] [--notes text]
 *   rpf refs remove <id>
 *
 * Captures the user starts here run without asking (the approval row is for the agent's external captures in Forge).
 */

type Run = (fn: (ctx: Ctx) => Promise<void> | void) => (...a: any[]) => Promise<void>;

/** The folder references live under: the workspace, else --dir, else the current folder. */
function refsHome(ctx: Ctx): string {
    return currentWorkspace(ctx) || resolve(ctx.opts.dir || process.cwd());
}

/**
 * Runs a reference operation, turning reference errors into CLI errors (exit 1, or 2 for bad input).
 * @param fn the operation
 */
async function guarded<T>(fn: () => T | Promise<T>): Promise<T> {
    try {
        return await fn();
    } catch (e) {
        if (e instanceof RefError) {
            const input = ['bad_path', 'bad_url', 'bad_widths', 'bad_modes', 'bad_license', 'no_files'].includes(
                e.code
            );
            throw new CliError(input ? EXIT.usage : EXIT.failed, e.code, e.message);
        }
        throw e;
    }
}

/** A --license value, checked. */
function license(v: string | undefined): RefLicense | undefined {
    if (v === undefined) return undefined;
    if (!REF_LICENSES.includes(v as RefLicense)) throw usage(`--license is one of ${REF_LICENSES.join(', ')}`);
    return v as RefLicense;
}

/** A comma list of numbers ("1440,390"). */
function numbers(v: string | undefined): number[] | undefined {
    if (!v) return undefined;
    const out = v.split(',').map((x) => Number(x.trim()));
    if (out.some((n) => !Number.isFinite(n))) throw usage(`Not a list of widths: ${v}`);
    return out;
}

/** `rpf refs list`. */
function list(ctx: Ctx) {
    const dir = refsHome(ctx);
    const refs = listRefs(dir);
    if (!ctx.out.o.json) {
        const k = ctx.out.c;
        if (!refs.length)
            ctx.out.line(k.dim(`No references in ${resolve(dir, 'references')} yet (rpf refs add / capture)`));
        for (const r of refs)
            ctx.out.line(
                `${k.bold(r.id)}  ${r.title}  ${k.dim(
                    [
                        r.kind,
                        r.license,
                        r.source.url || r.source.path || `${r.files.length} file${r.files.length === 1 ? '' : 's'}`,
                    ].join(' · ')
                )}`
            );
    }
    ctx.out.result('refs list', { dir, refs });
}

/** `rpf refs add`. */
async function add(ctx: Ctx, files: string[], o: Record<string, string | undefined>) {
    const dir = refsHome(ctx);
    const ref = await guarded(() =>
        o.link
            ? linkFolder(dir, {
                  path: resolve(o.link!),
                  title: o.title,
                  id: o.id,
                  license: license(o.license),
                  notes: o.notes,
              })
            : (() => {
                  if (!files.length) throw usage('Name the files to add, or --link <folder>');
                  return addFiles(dir, {
                      files: files.map((f) => ({ name: f.split(/[\\/]/).pop() || f, path: resolve(f) })),
                      title: o.title,
                      id: o.id,
                      into: o.into,
                      license: license(o.license),
                      notes: o.notes,
                  });
              })()
    );
    if (!ctx.out.o.json)
        ctx.out.line(`${ctx.out.c.green('added')} ${ref.id} ${ctx.out.c.dim(`(${ref.kind}, ${ref.license})`)}`);
    ctx.out.result('refs add', { ref });
}

/** `rpf refs capture <url>`. */
async function capture(ctx: Ctx, url: string, o: Record<string, any>) {
    const dir = refsHome(ctx);
    const modes = o.modes
        ? (String(o.modes)
              .split(',')
              .map((m) => m.trim()) as CaptureMode[])
        : undefined;
    let client: ForgeClient | null = null;
    // --of-instance, not --instance: that is the global option naming an instance URL.
    if (o.ofInstance) client = new ForgeClient(resolveFor(ctx).config);
    const ref = await guarded(() =>
        captureReference(
            dir,
            {
                url,
                widths: numbers(o.widths),
                modes,
                instance: !!o.ofInstance,
                id: o.id,
                title: o.title,
                license: license(o.license),
            },
            { client, log: (l) => !ctx.out.o.json && !ctx.out.o.quiet && ctx.out.line(ctx.out.c.dim(l)) }
        )
    );
    if (!ctx.out.o.json)
        ctx.out.line(
            `${ctx.out.c.green('captured')} ${ref.id} ${ctx.out.c.dim(`→ references/${ref.id}/ (${ref.files.join(', ')})`)}`
        );
    ctx.out.result('refs capture', { ref });
}

/** `rpf refs show <id> [file]`: the entry, a folder listing, a text page, or an image's path and description. */
async function show(ctx: Ctx, id: string, file: string | undefined, o: { from?: string; to?: string }) {
    const dir = refsHome(ctx);
    const ref = getRef(dir, id);
    if (!ref) throw new CliError(EXIT.failed, 'not_found', `No reference "${id}" (rpf refs list)`);
    if (file && /\.(png|jpe?g|gif|webp)$/i.test(file)) {
        const v = await guarded(() => viewRef(dir, id, file));
        const path = resolve(ref.source.path || resolve(dir, 'references', id), v.file);
        if (!ctx.out.o.json) {
            ctx.out.line(`${v.file}  ${ctx.out.c.dim(`${v.bytes} bytes · ${path}`)}`);
            if (v.description) ctx.out.line(v.description);
        }
        const { base64: _b, ...rest } = v;
        ctx.out.result('refs show', { ref, image: { ...rest, path } });
        return;
    }
    const read = await guarded(() =>
        readRefFile(dir, id, {
            path: file,
            from: o.from ? Number(o.from) : undefined,
            to: o.to ? Number(o.to) : undefined,
        })
    );
    if (!ctx.out.o.json) {
        const k = ctx.out.c;
        if (!file) {
            ctx.out.line(`${k.bold(ref.title)} ${k.dim(`${ref.id} · ${ref.kind} · ${ref.license}`)}`);
            if (ref.source.url) ctx.out.line(k.dim(ref.source.url));
            if (ref.source.path) ctx.out.line(k.dim(`linked folder: ${ref.source.path}`));
            if (ref.notes) ctx.out.line(ref.notes);
            if (ref.description) ctx.out.line(k.dim(`description: ${ref.description}`));
            ctx.out.line(k.dim(licenseNote(ref.license)));
        }
        if (read.kind === 'folder')
            for (const e of read.entries)
                ctx.out.line(`  ${e.path}${e.bytes !== undefined ? k.dim(`  ${e.bytes}`) : ''}`);
        else if (read.kind === 'text') {
            ctx.out.line(read.content);
            if (read.to < read.totalLines)
                ctx.out.line(k.dim(`… lines ${read.from}-${read.to} of ${read.totalLines} (--from ${read.to + 1})`));
        } else ctx.out.line(k.dim(`${read.path}: ${read.hint}`));
    }
    ctx.out.result('refs show', { ref, read });
}

/** `rpf refs set <id>`: title, license, notes. */
async function set(ctx: Ctx, id: string, o: Record<string, string | undefined>) {
    const ref = await guarded(() =>
        updateRef(refsHome(ctx), id, { title: o.title, license: license(o.license), notes: o.notes })
    );
    if (!ctx.out.o.json) ctx.out.line(`${ctx.out.c.green('updated')} ${ref.id} ${ctx.out.c.dim(`(${ref.license})`)}`);
    ctx.out.result('refs set', { ref });
}

/** `rpf refs remove <id>`: the folder and its entry (a linked folder's target is never touched). */
async function remove(ctx: Ctx, id: string) {
    const dir = refsHome(ctx);
    if (!getRef(dir, id)) throw new CliError(EXIT.failed, 'not_found', `No reference "${id}"`);
    await guarded(() => removeRef(dir, id));
    if (!ctx.out.o.json) ctx.out.line(`${ctx.out.c.green('removed')} ${id}`);
    ctx.out.result('refs remove', { id });
}

/**
 * Registers `rpf refs`.
 * @param program the command tree
 * @param run the command wrapper
 */
export function registerRefs(program: Command, run: Run): void {
    const refs = program
        .command('refs')
        .description('Design references in references/ (gitignored, never pushed): list, add, capture, show');
    refs.command('list')
        .description('The references: id, title, kind, license')
        .action(run((ctx) => list(ctx)));
    const addCmd = refs
        .command('add')
        .argument('[files...]', 'files to copy into a new reference (images make an image reference)')
        .description('Add files as a reference, or link a source folder (read-only, not copied) with --link')
        .option('--link <folder>', 'link a folder instead of copying files')
        .option('--title <title>', 'the title')
        .option('--id <id>', 'a wanted id (made unique)')
        .option('--into <id>', 'add the files to an existing reference')
        .option('--license <license>', `${REF_LICENSES.join(' | ')} (default study-only)`)
        .option('--notes <text>', 'what to match from it');
    addCmd.action(run((ctx) => add(ctx, addCmd.processedArgs[0] || [], addCmd.opts())));
    const cap = refs
        .command('capture')
        .argument('<url>', 'an http(s) URL; with --of-instance, a path on the instance such as /esc')
        .description(
            'Capture a page with the capture browser (its own headless profile, no cookies): a screenshot per width and mode, the DOM without scripts, computed styles of landmark elements'
        )
        .option('--widths <list>', 'CSS widths, comma separated (default 1440,390)')
        .option('--modes <list>', 'light, dark or light,dark (default light)')
        .option('--of-instance', "a page of the workspace's instance, with the profile's UI session (read-only)")
        .option('--id <id>', 'a wanted id; an existing capture with it is captured again')
        .option('--title <title>', 'the title')
        .option('--license <license>', `${REF_LICENSES.join(' | ')} (default study-only)`);
    cap.action(run((ctx) => capture(ctx, cap.processedArgs[0], cap.opts())));
    const showCmd = refs
        .command('show')
        .argument('<id>', 'the reference')
        .argument('[file]', 'a file inside it (text is printed, images give their path and description)')
        .description('One reference: its entry and files, a text file with paging, or an image')
        .option('--from <n>', 'first line')
        .option('--to <n>', 'last line');
    showCmd.action(run((ctx) => show(ctx, showCmd.processedArgs[0], showCmd.processedArgs[1], showCmd.opts())));
    const setCmd = refs
        .command('set')
        .argument('<id>', 'the reference')
        .description('Change the title, license or notes')
        .option('--title <title>', 'the title')
        .option('--license <license>', REF_LICENSES.join(' | '))
        .option('--notes <text>', 'notes ("" clears them)');
    setCmd.action(run((ctx) => set(ctx, setCmd.processedArgs[0], setCmd.opts())));
    const rm = refs
        .command('remove')
        .argument('<id>', 'the reference')
        .description('Delete a reference folder (a linked folder itself is never touched)');
    rm.action(run((ctx) => remove(ctx, rm.processedArgs[0])));
}
