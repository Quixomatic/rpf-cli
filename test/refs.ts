/**
 * `rpf refs` (.plans/forge-portal-builder.md §7, B5) and the MCP's ref_* tools as Claude Code sees them: add files and
 * a folder link, list, show (entry, folder, text paging, image path), set, remove, refusals, `--json`, and ref_list /
 * ref_view over stdio from `rpf mcp` without an instance. Capture itself is covered by forge-core's test/refs.ts (it
 * needs a browser). Runs the source on Bun, or with --dist the built CLI.
 *
 *   bun run test/refs.ts [--dist]
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = process.argv.includes('--dist');
const HOME = mkdtempSync(join(tmpdir(), 'rpforge-refs-'));
const WS = join(HOME, 'ws');
const SITE = join(HOME, 'site');
mkdirSync(join(SITE, 'src'), { recursive: true });
mkdirSync(WS, { recursive: true });
writeFileSync(join(WS, 'forge.workspace.json'), '{"format":1}');
writeFileSync(join(SITE, 'src', 'App.tsx'), 'line 1\nline 2\nline 3\n');
const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
);
writeFileSync(join(HOME, 'home.png'), PNG);

let failures = 0;
/** Records one check. */
const ok = (name: string, cond: boolean, extra: unknown = '') => {
    if (!cond) failures++;
    console.log(
        `${cond ? 'PASS' : 'FAIL'}  ${name}${cond || !extra ? '' : `  (${JSON.stringify(extra).slice(0, 400)})`}`
    );
};

/** The child environment: a temp rpf home, no instance, no update check. */
const ENV: Record<string, string> = {
    PATH: process.env.PATH || '',
    SystemRoot: process.env.SystemRoot || '',
    RPFORGE_HOME: join(HOME, '.rpforge'),
    RPFORGE_KEY_SOURCE: 'env',
    RPF_NO_UPDATE_CHECK: '1',
    NO_COLOR: '1',
};

/** Runs the CLI in the workspace. */
function cli(args: string[]): Promise<{ code: number; out: string; err: string }> {
    const cmd = DIST ? 'node' : 'bun';
    const argv = DIST ? [join(ROOT, 'dist', 'cli.mjs'), ...args] : ['run', join(ROOT, 'src', 'cli.ts'), ...args];
    return new Promise((done) => {
        const p = spawn(cmd, argv, { env: ENV, cwd: WS });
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

try {
    const empty = await cli(['refs', 'list']);
    ok('list: none yet', empty.code === 0 && /No references/.test(empty.out), empty);
    const add = json((await cli(['refs', 'add', join(HOME, 'home.png'), '--title', 'ESC home', '--json'])).out);
    ok(
        'add: an image reference, study-only',
        add?.ref?.id === 'esc-home' && add.ref.kind === 'image' && add.ref.license === 'study-only',
        add
    );
    const link = json((await cli(['refs', 'add', '--link', SITE, '--license', 'own', '--json'])).out);
    ok(
        'add --link: a source link with its license',
        link?.ref?.kind === 'source' && link.ref.license === 'own' && !!link.ref.source.path,
        link
    );
    const bad = await cli(['refs', 'add', '--link', 'relative/path']);
    ok('add --link: a missing folder is a usage error', bad.code === 2, bad);
    const lic = await cli(['refs', 'add', join(HOME, 'home.png'), '--license', 'gpl']);
    ok('add: unknown license refused', lic.code === 2 && /study-only/.test(lic.err + lic.out), lic);
    const list = json((await cli(['refs', 'list', '--json'])).out);
    ok('list --json', list?.refs?.length === 2 && list.refs[0].id === 'esc-home', list);
    const text = await cli(['refs', 'list']);
    ok('list: a line per reference', /esc-home\s+ESC home/.test(text.out) && /site/.test(text.out), text.out);
    const folder = json((await cli(['refs', 'show', 'site', '--json'])).out);
    ok(
        'show: a link lists its files',
        folder?.read?.kind === 'folder' && folder.read.entries.some((e: any) => e.path === 'src/App.tsx'),
        folder
    );
    const page = json((await cli(['refs', 'show', 'site', 'src/App.tsx', '--from', '2', '--to', '2', '--json'])).out);
    ok('show: text with paging', page?.read?.content === 'line 2', page);
    const esc = await cli(['refs', 'show', 'site', '../ws/forge.workspace.json']);
    ok('show: an escape is refused', esc.code === 2 && /outside/.test(esc.err + esc.out), esc);
    const img = json((await cli(['refs', 'show', 'esc-home', 'home.png', '--json'])).out);
    ok(
        'show: an image gives its path, no base64',
        img?.image?.path?.endsWith('home.png') && !('base64' in img.image),
        img
    );
    const set = json((await cli(['refs', 'set', 'esc-home', '--notes', 'match the header', '--json'])).out);
    ok('set: notes', set?.ref?.notes === 'match the header', set);
    const rm = await cli(['refs', 'remove', 'site']);
    ok(
        'remove: the link entry goes, the folder stays',
        rm.code === 0 && json((await cli(['refs', 'list', '--json'])).out)?.refs.length === 1
    );
    const missing = await cli(['refs', 'show', 'nope']);
    ok('show: unknown id exits 1', missing.code === 1, missing);
    const capBad = await cli(['refs', 'capture', 'file:///etc/hosts']);
    ok('capture: file: refused before any browser', capBad.code === 2 && /http/.test(capBad.err + capBad.out), capBad);

    // rpf mcp as Claude Code runs it in the workspace, with an instance that doesn't answer: the local tools still work.
    const cmd = DIST ? 'node' : 'bun';
    const args = DIST ? [join(ROOT, 'dist', 'cli.mjs'), 'mcp'] : ['run', join(ROOT, 'src', 'cli.ts'), 'mcp'];
    const env = { ...ENV, RP_INSTANCE: 'http://127.0.0.1:1', RP_USER: 'dev', RP_PASSWORD: 'pw' };
    const transport = new StdioClientTransport({ command: cmd, args, env, cwd: WS, stderr: 'pipe' });
    const client = new Client({ name: 'refs-test', version: '0' });
    await client.connect(transport);
    const tools = (await client.listTools()).tools.map((t) => t.name);
    ok(
        'mcp: the ref tools are listed',
        ['ref_list', 'ref_read', 'ref_view', 'ref_add', 'ref_capture'].every((n) => tools.includes(n))
    );
    const listed: any = await client.callTool({ name: 'ref_list', arguments: {} });
    ok(
        'mcp: ref_list works without an instance',
        !listed.isError && JSON.parse(listed.content[0].text).refs[0].id === 'esc-home',
        listed
    );
    const viewed: any = await client.callTool({ name: 'ref_view', arguments: { id: 'esc-home' } });
    ok(
        'mcp: ref_view returns an image block',
        viewed.content.some((c: any) => c.type === 'image' && c.mimeType === 'image/png'),
        viewed
    );
    const err: any = await client.callTool({ name: 'ref_read', arguments: { id: 'nope' } });
    ok(
        'mcp: a reference error keeps its code',
        err.isError && JSON.parse(err.content[0].text).error.code === 'not_found',
        err
    );
    await client.close();
} finally {
    try {
        rmSync(HOME, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
        // left in the temp folder
    }
}

console.log(failures ? `\n${failures} failure(s)` : '\nall passed');
process.exit(failures ? 1 : 0);
