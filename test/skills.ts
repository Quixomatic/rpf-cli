/**
 * The built-in skills and the lookups they point at:
 *   1. every `rpforge …` command line in skills/**.md parses with the real command tree (buildProgram), so a renamed
 *      command or flag fails here instead of misleading an agent;
 *   2. the skill files themselves: frontmatter, links, public text (no internal names), American spelling;
 *   3. skills install / update / list and the lock file (edited files are never overwritten without --force);
 *   4. the read-only lookups (portals, components, docs, api, themes) against a mocked instance, and the local
 *      theme generator.
 * Runs the source on Bun, or with --dist the built dist/cli.mjs on Node (parts 3 and 4).
 *
 *   bun run test/skills.ts            (source, Bun)
 *   bun run test/skills.ts --dist     (dist/cli.mjs, Node; run `bun run build` first)
 */
import { createHash } from 'node:crypto';
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    statSync,
    writeFileSync,
    rmSync,
} from 'node:fs';
import { join, dirname, relative, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { Command, CommanderError } from 'commander';
import { buildProgram } from '#src/program.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = process.argv.includes('--dist');
// The source of the skills is rpf-core's guides; the built package carries a copy in skills/ (checked equal below).
const GUIDES = join(dirname(fileURLToPath(import.meta.resolve('@quixomatic/rpf-core/package.json'))), 'guides');
const SKILLS = DIST ? join(ROOT, 'skills') : GUIDES;
const HOME = mkdtempSync(join(tmpdir(), 'rpforge-skills-'));
const CLAUDE_HOME = join(HOME, 'claude-home');

let failures = 0;
function ok(label: string, cond: unknown, detail?: unknown): void {
    if (!cond) failures++;
    console.log(
        `${cond ? 'PASS' : 'FAIL'}  ${label}${cond ? '' : '  ' + String(JSON.stringify(detail)).slice(0, 700)}`
    );
}
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

function listFiles(dir: string): string[] {
    const out: string[] = [];
    const walk = (d: string) => {
        for (const n of readdirSync(d).sort()) {
            const f = join(d, n);
            if (statSync(f).isDirectory()) walk(f);
            else out.push(relative(dir, f).split(sep).join('/'));
        }
    };
    walk(dir);
    return out;
}

/* ---------------- 1. command lines in the skills ---------------- */

/** Shell-like words: quotes respected, stops at a pipe, &&, ;, a redirect or a comment. */
export function words(line: string): string[] {
    const out: string[] = [];
    let cur = '';
    let quote = '';
    let has = false;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (quote) {
            if (ch === quote) quote = '';
            else cur += ch;
            continue;
        }
        if (ch === '"' || ch === "'") {
            quote = ch;
            has = true;
            continue;
        }
        if (/\s/.test(ch)) {
            if (has || cur) out.push(cur);
            cur = '';
            has = false;
            continue;
        }
        if (
            !cur &&
            !has &&
            (ch === '|' || ch === ';' || ch === '>' || ch === '#' || (ch === '&' && line[i + 1] === '&'))
        )
            break;
        cur += ch;
    }
    if (has || cur) out.push(cur);
    return out;
}

interface Found {
    file: string;
    line: number;
    text: string;
}

function commandLines(): { found: Found[]; wrapped: Found[] } {
    const found: Found[] = [];
    const wrapped: Found[] = [];
    for (const rel of listFiles(SKILLS).filter((f) => f.endsWith('.md'))) {
        const lines = readFileSync(join(SKILLS, rel), 'utf8').split(/\r?\n/);
        let fence = '';
        lines.forEach((raw, i) => {
            const t = raw.trim();
            const f = /^(```+|~~~+)(.*)$/.exec(t);
            if (f) {
                fence = fence ? '' : f[1];
                return;
            }
            if (fence) {
                const m = /^(?:\$\s+)?(rpf(?:orge)?\s.*)$/.exec(t);
                if (m) found.push({ file: rel, line: i + 1, text: m[1] });
                return;
            }
            for (const m of raw.matchAll(/`(rpf(?:orge)?\s[^`]+)`/g))
                found.push({ file: rel, line: i + 1, text: m[1] });
            // An inline command wrapped across lines can't be checked (and reads badly): an odd backtick count after it.
            const at = raw.search(/`rpf(?:orge)?\s/);
            if (at >= 0 && (raw.slice(at).match(/`/g) || []).length % 2 === 1)
                wrapped.push({ file: rel, line: i + 1, text: raw.slice(at) });
        });
    }
    return { found, wrapped };
}

function allCommands(c: Command): Command[] {
    return c.commands.flatMap((x) => [x, ...allCommands(x)]);
}

/** Parse one command line with the real program, actions replaced: '' when it parses to a command, else the error. */
async function parses(argv: string[]): Promise<{ error: string; path: string }> {
    const program = buildProgram();
    let hit = '';
    const silent = { writeOut: () => {}, writeErr: () => {}, outputError: () => {} };
    program.configureOutput(silent);
    for (const c of [program, ...allCommands(program)]) {
        c.configureOutput(silent);
        if ((c as any)._actionHandler) {
            const name: string[] = [];
            for (let x: Command | null = c; x && x.parent; x = x.parent) name.unshift(x.name());
            c.action(() => {
                hit = name.join(' ');
            });
        }
    }
    try {
        await program.parseAsync(argv, { from: 'user' });
    } catch (e) {
        // `rpforge init --help` is a fine thing to teach.
        if (e instanceof CommanderError && e.code === 'commander.helpDisplayed' && argv.includes('--help'))
            return { error: '', path: 'help' };
        if (e instanceof CommanderError) return { error: `${e.code}: ${e.message}`, path: hit };
        return { error: String(e), path: hit };
    }
    return { error: hit ? '' : 'no command ran (help only?)', path: hit };
}

const { found, wrapped } = commandLines();
ok(`skills name rpforge commands (${found.length} lines)`, found.length >= 40, found.length);
ok('no inline command is wrapped across lines', wrapped.length === 0, wrapped);
const used = new Set<string>();
for (const f of found) {
    const w = words(f.text).filter((x) => x !== '…' && x !== '...');
    const r = await parses(w.slice(1));
    if (r.path) used.add(r.path);
    ok(`${f.file}:${f.line}  ${f.text}`, !r.error, r.error);
}
for (const must of [
    'auth add',
    'auth login',
    'doctor',
    'init',
    'pull',
    'status',
    'diff',
    'resolve',
    'check',
    'push',
    'rename',
    'new component',
    'components search',
    'components get',
    'docs search',
    'docs read',
    'api',
    'themes list',
    'themes get',
    'themes generate',
    'skills install',
    'skills update',
    'skills list',
])
    ok(`the skills teach \`rpforge ${must}\``, used.has(must), [...used]);

// The parser itself: unknown commands and flags must fail, so the checks above mean something.
ok('parse check: an unknown flag fails', !!(await parses(['push', '--nope'])).error);
ok('parse check: an unknown command fails', !!(await parses(['publish'])).error);
ok('parse check: a missing argument fails', !!(await parses(['rename', 'page:a'])).error);
ok(
    'parse check: default subcommands dispatch',
    (await parses(['components', 'record', 'form'])).path === 'components search'
);
ok(
    'parse check: words() keeps quotes',
    words('rpforge init --name "HR Portal" # x | y').join('|') === 'rpforge|init|--name|HR Portal'
);

/* ---------------- 2. the skill files ---------------- */

const skillDirs = readdirSync(SKILLS).filter((n) => statSync(join(SKILLS, n)).isDirectory());
ok('two skills ship', skillDirs.sort().join(',') === 'react-portal,react-portal-theme', skillDirs);
for (const name of skillDirs) {
    const md = readFileSync(join(SKILLS, name, 'SKILL.md'), 'utf8');
    const fm = /^---\n([\s\S]*?)\n---\n/.exec(md);
    const get = (k: string) => (fm ? (new RegExp(`^${k}:\\s*(.+)$`, 'm').exec(fm[1]) || [])[1] || '' : '');
    ok(`${name}: frontmatter name matches the folder`, get('name') === name, get('name'));
    const d = get('description');
    ok(
        `${name}: description (1–1024 chars, says when to use it)`,
        d.length > 50 && d.length <= 1024 && /use it when/i.test(d),
        d.length
    );
}
const BANNED: [RegExp, string][] = [
    [/dev189813|forge-f-test|forge-ws-lab/i, 'an internal instance or lab portal'],
    [/saleswon|x_saw_/i, 'a private app'],
    [/\.plans\/|TurboForge[\\/]|react-portal[\\/]apps|scripts\/seed/i, 'an internal path'],
    // The npm scope of the package itself (@quixomatic/rpf) is allowed; any other mention isn't.
    [/\bjames\b|quixomatic(?!\/rpf\b)/i, 'a person'],
    [/\b[0-9a-f]{32}\b/, 'a sys_id'],
    [
        /\b(colour|behaviour|favourite|organis(e|ation)|customis|recognis|licence\b|centre\b|catalogue)/i,
        'British spelling',
    ],
];
for (const rel of listFiles(SKILLS)) {
    const text = readFileSync(join(SKILLS, rel), 'utf8');
    for (const [re, what] of BANNED) {
        const m = text.match(re);
        ok(`${rel}: no ${what}`, !m, m && m[0]);
    }
    ok(`${rel}: LF line endings`, !text.includes('\r\n'));
    for (const m of text.matchAll(/\]\(([^)#\s]+\.md)(#[^)]*)?\)/g)) {
        const target = join(SKILLS, dirname(rel), m[1]);
        ok(`${rel}: link ${m[1]} resolves`, existsSync(target), target);
    }
}

// One source (plan §5.4): the package's skills/ is an exact copy of forge-core's guides, and the MCP's resource
// listing reads the same files.
{
    const { listGuides, readGuide } = await import('@quixomatic/rpf-core/guides.ts');
    const guideFiles = listFiles(GUIDES);
    const guides = listGuides(GUIDES);
    ok(
        'guides: every Markdown file is listed with a title and a description',
        guides.length === guideFiles.filter((f) => f.endsWith('.md')).length &&
            guides.every((g) => g.title && g.description),
        guides.map((g) => [g.path, g.title, g.description.length])
    );
    ok(
        'guides: readGuide returns the file and refuses paths outside the folder',
        readGuide('react-portal/SKILL.md', GUIDES) === readFileSync(join(GUIDES, 'react-portal/SKILL.md'), 'utf8') &&
            readGuide('../package.json', GUIDES) === null &&
            readGuide('react-portal/../../x.md', GUIDES) === null,
        null
    );
    if (DIST) {
        const copy = listFiles(SKILLS);
        ok(
            'dist: skills/ holds exactly the guides (same files, same bytes)',
            copy.join(',') === guideFiles.join(',') &&
                copy.every((f) => sha(readFileSync(join(SKILLS, f))) === sha(readFileSync(join(GUIDES, f)))),
            { copy, guideFiles }
        );
    }
}

/* ---------------- running the CLI ---------------- */

function cli(
    args: string[],
    opts: { cwd?: string; env?: Record<string, string> } = {}
): Promise<{ code: number; out: string; err: string }> {
    const cmd = DIST ? 'node' : 'bun';
    const argv = DIST ? [join(ROOT, 'dist', 'cli.mjs'), ...args] : ['run', join(ROOT, 'src', 'cli.ts'), ...args];
    const env: Record<string, string> = {
        PATH: process.env.PATH || '',
        SystemRoot: process.env.SystemRoot || '',
        RPFORGE_HOME: join(HOME, '.rpforge'),
        RPFORGE_KEY_SOURCE: 'env',
        CLAUDE_CONFIG_DIR: CLAUDE_HOME,
        NO_COLOR: '1',
        ...(opts.env || {}),
    };
    return new Promise((done) => {
        const p = spawn(cmd, argv, { env, cwd: opts.cwd || HOME });
        let out = '';
        let err = '';
        p.stdout.on('data', (d) => (out += d));
        p.stderr.on('data', (d) => (err += d));
        p.on('close', (code) => done({ code: code ?? -1, out, err }));
        p.stdin.end('');
    });
}
const json = (s: string) => {
    try {
        return JSON.parse(s);
    } catch {
        return null;
    }
};

/* ---------------- 3. install / update / list / lock ---------------- */

const PROJECT = join(HOME, 'project');
mkdirSync(join(PROJECT, '.git'), { recursive: true });
mkdirSync(join(PROJECT, 'sub', 'deeper'), { recursive: true });
const IN = join(PROJECT, '.claude', 'skills');
const LOCK = join(IN, '.rpforge-skills.json');
const bundled = (rel: string) => readFileSync(join(SKILLS, rel));
const installed = (rel: string) => readFileSync(join(IN, rel));
const lock = () => JSON.parse(readFileSync(LOCK, 'utf8'));
const report = (r: { out: string }, name: string) => (json(r.out)?.skills || []).find((s: any) => s.name === name);

try {
    let r = await cli(['skills', 'list', '--json'], { cwd: PROJECT });
    let j = json(r.out);
    ok(
        'list: both skills, nothing installed',
        r.code === 0 &&
            j?.bundled?.length === 2 &&
            j.installed.every((p: any) => p.skills.every((s: any) => s.state === 'not-installed')),
        r
    );

    r = await cli(['skills', 'install', '--json', '--dry-run'], { cwd: PROJECT });
    ok('install --dry-run writes nothing', r.code === 0 && json(r.out)?.dryRun === true && !existsSync(IN), r);

    // From a subfolder: the project is the folder with .git.
    r = await cli(['skills', 'install', '--json'], { cwd: join(PROJECT, 'sub', 'deeper') });
    j = json(r.out);
    ok('install from a subfolder goes into <project>/.claude/skills', r.code === 0 && j?.root === IN, r);
    ok(
        'install: both installed',
        report(r, 'react-portal')?.action === 'installed' && report(r, 'react-portal-theme')?.action === 'installed',
        j
    );
    const files = listFiles(join(SKILLS, 'react-portal')).map((f) => 'react-portal/' + f);
    ok(
        'install: every file copied byte for byte',
        files.every((f) => installed(f).equals(bundled(f))),
        files
    );
    let l = lock();
    ok(
        'lock: version and each file hash',
        l.tool === 'rpforge' &&
            l.skills['react-portal'].version === j.version &&
            files.every((f) => l.skills['react-portal'].files[f.slice('react-portal/'.length)] === sha(bundled(f))),
        l
    );

    r = await cli(['skills', 'install', '--json', '--dir', PROJECT]);
    ok('install again: unchanged', r.code === 0 && report(r, 'react-portal')?.action === 'unchanged', r);

    // An older rpforge wrote cli.md: on disk and in the lock with the old content → update replaces it.
    const OLD = '# old cli page\n';
    writeFileSync(join(IN, 'react-portal/references/cli.md'), OLD);
    l = lock();
    l.skills['react-portal'].files['references/cli.md'] = sha(OLD);
    l.skills['react-portal'].version = '0.0.1';
    writeFileSync(LOCK, JSON.stringify(l));
    r = await cli(['skills', 'list', '--json'], { cwd: PROJECT });
    let proj = json(r.out)?.installed.find((p: any) => p.where === 'project');
    ok(
        'list: an older unedited file is "outdated"',
        proj?.skills.find((s: any) => s.name === 'react-portal')?.state === 'outdated',
        proj
    );
    r = await cli(['skills', 'update', '--json'], { cwd: PROJECT });
    let rep = report(r, 'react-portal');
    ok(
        'update replaces a file rpforge wrote',
        r.code === 0 &&
            rep?.action === 'updated' &&
            rep.updated.includes('references/cli.md') &&
            installed('react-portal/references/cli.md').equals(bundled('react-portal/references/cli.md')),
        r
    );
    ok(
        'update: the lock records the new hash and version',
        lock().skills['react-portal'].files['references/cli.md'] === sha(bundled('react-portal/references/cli.md')) &&
            lock().skills['react-portal'].version !== '0.0.1',
        lock()
    );

    // The user edits SKILL.md: update keeps it and reports it.
    const MINE = readFileSync(join(IN, 'react-portal/SKILL.md'), 'utf8') + '\n## My notes\n';
    writeFileSync(join(IN, 'react-portal/SKILL.md'), MINE);
    const lockedBefore = lock().skills['react-portal'].files['SKILL.md'];
    r = await cli(['skills', 'update', '--json'], { cwd: PROJECT });
    rep = report(r, 'react-portal');
    ok(
        'update never overwrites an edited file (reported instead)',
        r.code === 0 &&
            rep?.action === 'kept-edits' &&
            rep.edited.includes('SKILL.md') &&
            readFileSync(join(IN, 'react-portal/SKILL.md'), 'utf8') === MINE,
        r
    );
    ok(
        'update: the edited file keeps its old lock hash',
        lock().skills['react-portal'].files['SKILL.md'] === lockedBefore
    );
    r = await cli(['skills', 'update'], { cwd: PROJECT });
    ok(
        'update (human): names the edited file and --force',
        r.code === 0 && /SKILL\.md/.test(r.out) && /--force/.test(r.out),
        r
    );
    r = await cli(['skills', 'install', '--json'], { cwd: PROJECT });
    ok(
        'install over an edited file keeps it too',
        report(r, 'react-portal')?.edited.includes('SKILL.md') &&
            readFileSync(join(IN, 'react-portal/SKILL.md'), 'utf8') === MINE,
        r
    );
    r = await cli(['skills', 'list', '--json'], { cwd: PROJECT });
    proj = json(r.out)?.installed.find((p: any) => p.where === 'project');
    ok(
        'list: "edited" with the file',
        JSON.stringify(proj?.skills.find((s: any) => s.name === 'react-portal')?.edited) === '["SKILL.md"]',
        proj
    );

    r = await cli(['skills', 'update', '--force', '--json'], { cwd: PROJECT });
    rep = report(r, 'react-portal');
    ok(
        'update --force overwrites and saves yours as .orig',
        r.code === 0 &&
            rep?.overwritten.includes('SKILL.md') &&
            installed('react-portal/SKILL.md').equals(bundled('react-portal/SKILL.md')) &&
            readFileSync(join(IN, 'react-portal/SKILL.md.orig'), 'utf8') === MINE,
        r
    );

    // A deleted file comes back; obsolete files and skills are reported, never deleted.
    rmSync(join(IN, 'react-portal/references/rules.md'));
    writeFileSync(join(IN, 'react-portal/references/old.md'), 'old\n');
    mkdirSync(join(IN, 'retired-skill'), { recursive: true });
    writeFileSync(join(IN, 'retired-skill/SKILL.md'), 'x\n');
    l = lock();
    l.skills['react-portal'].files['references/old.md'] = sha('old\n');
    l.skills['retired-skill'] = { version: '0.0.1', files: { 'SKILL.md': sha('x\n') } };
    writeFileSync(LOCK, JSON.stringify(l));
    r = await cli(['skills', 'update', '--json'], { cwd: PROJECT });
    rep = report(r, 'react-portal');
    j = json(r.out);
    ok(
        'update recreates a deleted file',
        rep?.created.includes('references/rules.md') && existsSync(join(IN, 'react-portal/references/rules.md')),
        r
    );
    ok(
        'update reports a file no longer shipped and leaves it',
        rep?.obsolete.includes('references/old.md') && existsSync(join(IN, 'react-portal/references/old.md')),
        rep
    );
    ok(
        'update reports a skill no longer shipped and leaves it',
        j?.noLongerShipped?.includes('retired-skill') && existsSync(join(IN, 'retired-skill/SKILL.md')),
        j
    );

    r = await cli(['skills', 'install', '--only', 'nope', '--json'], { cwd: PROJECT });
    ok('--only with an unknown skill → exit 2', r.code === 2, r);
    const P2 = join(HOME, 'project2');
    mkdirSync(join(P2, '.git'), { recursive: true });
    r = await cli(['skills', 'update', '--json'], { cwd: P2 });
    ok('update with nothing installed → exit 2 (says install)', r.code === 2 && /skills install/.test(r.out), r);
    r = await cli(['skills', 'install', '--only', 'react-portal-theme', '--json'], { cwd: P2 });
    ok(
        '--only installs just that skill',
        r.code === 0 &&
            existsSync(join(P2, '.claude/skills/react-portal-theme/SKILL.md')) &&
            !existsSync(join(P2, '.claude/skills/react-portal')),
        r
    );

    r = await cli(['skills', 'install', '--global', '--json'], { cwd: P2 });
    ok(
        'install --global goes to CLAUDE_CONFIG_DIR/skills',
        r.code === 0 &&
            json(r.out)?.root === join(CLAUDE_HOME, 'skills') &&
            existsSync(join(CLAUDE_HOME, 'skills/react-portal/SKILL.md')),
        r
    );
    r = await cli(['skills', 'update', '--global', '--json'], { cwd: P2 });
    ok('update --global: unchanged', r.code === 0 && report(r, 'react-portal')?.action === 'unchanged', r);

    // doctor's line about installed skills (skillsHealth reads the same places, in this process).
    process.env.CLAUDE_CONFIG_DIR = CLAUDE_HOME;
    const { skillsHealth } = await import('#src/commands/skills.ts');
    let h = skillsHealth(PROJECT);
    ok(
        'doctor: installed skills up to date → ok',
        h?.level === 'ok' && /react-portal \(project: up-to-date\)/.test(h.message),
        h
    );
    const GL = join(CLAUDE_HOME, 'skills', '.rpforge-skills.json');
    const gl = JSON.parse(readFileSync(GL, 'utf8'));
    writeFileSync(join(CLAUDE_HOME, 'skills/react-portal/references/cli.md'), OLD);
    gl.skills['react-portal'].files['references/cli.md'] = sha(OLD);
    writeFileSync(GL, JSON.stringify(gl));
    h = skillsHealth(PROJECT);
    ok(
        'doctor: an older install → warn with the update command',
        h?.level === 'warn' && h.fix === 'rpforge skills update --global',
        h
    );
} catch (e) {
    ok('skills install / update threw', false, String((e as Error).stack || e));
}

/* ---------------- 4. lookups against a mocked instance ---------------- */

const seen: string[] = [];
const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
        const u = new URL(req.url);
        const path = u.pathname.replace('/api/x_312987_portal/rp_forge', '');
        if (req.headers.get('x-rp-client') !== 'rpforge') return new Response('missing header', { status: 400 });
        if (req.method !== 'GET')
            return Response.json({ error: { message: 'writes not allowed here' } }, { status: 405 });
        seen.push(path + u.search);
        const data = (d: unknown) => Response.json({ result: { data: d } });
        if (path === '/portals')
            return data([{ slug: 'hr-portal', name: 'HR Portal', active: false, app: { scope: 'x_acme_hr' } }]);
        if (path === '/components')
            return data([
                {
                    uniqueId: 'app/record-form',
                    kind: 'primitive',
                    description: 'A record form',
                    buildState: 'ready',
                    q: u.searchParams.get('q'),
                    k: u.searchParams.get('kind'),
                },
            ]);
        if (path === '/component')
            return data({
                uniqueId: u.searchParams.get('ref'),
                kind: 'primitive',
                name: 'Record form',
                optionsSchema: null,
                exports: ['RecordForm'],
            });
        if (path === '/docs/search')
            return data([
                {
                    path: 'authoring/server-script',
                    title: 'Server script',
                    collection: 'react-portal',
                    snippet: 'An IIFE that fills data',
                },
            ]);
        if (path === '/doc')
            return data({
                path: u.searchParams.get('path'),
                title: 'Server script',
                markdown: `# Server script\n\nheading=${u.searchParams.get('heading') || ''}`,
            });
        if (path === '/lookup')
            return data({
                symbol: u.searchParams.get('symbol'),
                pages: ['api/runtime'],
                matches: [{ id: '@portal/runtime#useServer', kind: 'hook', signature: 'useServer(opts?)' }],
            });
        if (path === '/themes')
            return data([{ key: 'ocean-breeze', name: 'Ocean Breeze', source: 'preset', presetGroup: 'popular' }]);
        if (path === '/theme')
            return data({
                key: u.searchParams.get('ref'),
                name: 'Ocean Breeze',
                files: [{ path: 'tokens.json', content: '{}' }],
            });
        if (path === '/status') return data({ enabled: false, property: 'x_312987_portal.forge.mcp.enabled' });
        return Response.json({ error: { message: 'not found' } }, { status: 404 });
    },
});
const ENV = { RP_INSTANCE: `http://127.0.0.1:${server.port}`, RP_USER: 'dev', RP_PASSWORD: 'pw' };

try {
    let r = await cli(['portals', '--json'], { env: ENV });
    ok('portals --json', r.code === 0 && json(r.out)?.portals?.[0]?.slug === 'hr-portal', r);
    r = await cli(['portals'], { env: ENV });
    ok('portals (human): slug and draft', r.code === 0 && /hr-portal/.test(r.out) && /draft/.test(r.out), r);

    r = await cli(['components', 'record', 'form', '--kind', 'primitive', '--json'], { env: ENV });
    let c = json(r.out)?.components?.[0];
    ok(
        'components <query> --kind: the default search, query joined, kind passed',
        r.code === 0 && c?.q === 'record form' && c?.k === 'primitive',
        r
    );
    r = await cli(['components', '--kind', 'primitive', '--limit', '300', '--json'], { env: ENV });
    ok(
        'components --kind without a query',
        r.code === 0 && json(r.out)?.components?.[0]?.k === 'primitive' && seen.some((s) => /limit=300/.test(s)),
        r
    );
    r = await cli(['components', '--kind', 'gadget', '--json'], { env: ENV });
    ok('components --kind gadget → exit 2', r.code === 2, r);
    r = await cli(['components', 'get', 'app/record-form', '--json'], { env: ENV });
    ok('components get', r.code === 0 && json(r.out)?.component?.uniqueId === 'app/record-form', r);
    r = await cli(['components', 'get', 'app/record-form'], { env: ENV });
    ok('components get (human): import specifier', r.code === 0 && /components:app\/record-form/.test(r.out), r);

    r = await cli(['docs', 'server', 'script', '--json'], { env: ENV });
    ok(
        'docs <query>: search',
        r.code === 0 &&
            json(r.out)?.results?.[0]?.path === 'authoring/server-script' &&
            seen.some((s) => /q=server\+script/.test(s)),
        r
    );
    r = await cli(['docs', 'read', 'authoring/server-script', '--heading', 'Errors'], { env: ENV });
    ok(
        'docs read --heading prints the markdown',
        r.code === 0 && /# Server script/.test(r.out) && /heading=Errors/.test(r.out),
        r
    );
    r = await cli(['api', 'useServer', '--json'], { env: ENV });
    ok('api <symbol>', r.code === 0 && json(r.out)?.matches?.[0]?.id === '@portal/runtime#useServer', r);
    r = await cli(['themes', '--json'], { env: ENV });
    ok('themes: the default list', r.code === 0 && json(r.out)?.themes?.[0]?.key === 'ocean-breeze', r);
    r = await cli(['themes', 'get', 'ocean-breeze', '--json'], { env: ENV });
    ok('themes get', r.code === 0 && json(r.out)?.theme?.key === 'ocean-breeze', r);
    ok('lookups only ever GET', seen.length > 0);

    // The local generator: no instance at all.
    const OUT = join(HOME, 'ws', 'themes', 'hr', 'tokens.json');
    r = await cli([
        'themes',
        'generate',
        '--color',
        '#0f766e',
        '--tint',
        'tinted',
        '--radius',
        '0.75rem',
        '--sans',
        'Inter, ui-sans-serif, sans-serif',
        '--out',
        OUT,
        '--json',
    ]);
    const t = existsSync(OUT) ? json(readFileSync(OUT, 'utf8')) : null;
    ok(
        'themes generate --out: light + dark tokens, fonts and radius, contrast clean',
        r.code === 0 &&
            t?.light?.primary &&
            t?.dark?.primary &&
            t.light['font-sans'].startsWith('Inter') &&
            t.light.radius === '0.75rem' &&
            json(r.out)?.contrast?.length === 0,
        r
    );
    r = await cli(['themes', 'generate', '--from-css', OUT, '--json']);
    ok(
        'themes generate --from-css re-checks a tokens.json',
        r.code === 0 && Array.isArray(json(r.out)?.contrast) && json(r.out)?.tokens?.light?.primary,
        r
    );
    r = await cli(['themes', 'generate', '--json']);
    ok('themes generate without a color → exit 2', r.code === 2, r);
    r = await cli(['themes', 'generate', '--color', 'not-a-color', '--json']);
    ok('themes generate with a bad color → exit 2', r.code === 2, r);
} catch (e) {
    ok('lookups threw', false, String((e as Error).stack || e));
} finally {
    server.stop(true);
    rmSync(HOME, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} failure(s)` : '\nall passed');
process.exit(failures ? 1 : 0);
