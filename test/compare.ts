/**
 * B6 on the CLI and over `rpf mcp` (.plans/forge-portal-builder.md §9, §3.7), as Claude Code uses them: `rpf refs
 * facts`, `rpf refs compare` (against a stand-in dev page served by this test, with a session file pointing at it),
 * `rpf plan item` with the evidence rule, `rpf reuse`, all with --json; and over stdio ref_facts, ref_compare (the
 * composite as an image block, the compare id as evidence), plan_check, reuse_report and compare_list, with no
 * instance. The browser parts need Chrome / Edge and are skipped without one. Runs the source on Bun, or with --dist
 * the built CLI.
 *
 *   bun run test/compare.ts [--dist]
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { findBrowser } from '@quixomatic/forge-core/dev/agent.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = process.argv.includes('--dist');
const HOME = mkdtempSync(join(tmpdir(), 'rpforge-compare-'));
const WS = join(HOME, 'ws');
const SITE = join(HOME, 'site');

/** Writes a file, making its folders. */
const put = (root: string, rel: string, text: string) => {
    mkdirSync(join(root, ...rel.split('/').slice(0, -1)), { recursive: true });
    writeFileSync(join(root, ...rel.split('/')), text);
};
put(WS, 'forge.workspace.json', '{"format":1}');
put(
    WS,
    'portal.mjs',
    `export default { slug: 'test', pages: [{ route: 'home', widgets: [{ c: 'app-hero' }] }, { route: 'cases', widgets: [{ c: 'list-view' }, { c: 'case-card' }] }] };\n`
);
put(
    WS,
    '.forge/base/portal.mjs',
    `export default { slug: 'test', pages: [{ route: 'home', widgets: [{ c: 'app-hero' }] }] };\n`
);
put(
    WS,
    'components/@acme/case-card/main.tsx',
    `import { Card } from 'components:card';\nexport default function CaseCard() {\n    return <Card><table /></Card>;\n}\n`
);
put(
    SITE,
    'src/styles/header.css',
    `:root {\n    --header-h: 64px;\n}\n.site-header {\n    height: var(--header-h);\n    background: #0b5cab;\n}\n`
);
put(
    SITE,
    'src/Header.tsx',
    `export const Header = () => (\n    <header className="site-header">\n        <nav>\n            <a href="/">Home</a>\n            <a href="/kb">Knowledge</a>\n        </nav>\n    </header>\n);\n`
);
put(
    WS,
    '.plans/hr.md',
    `<!-- forge-plan -->\n# HR portal\n\n## Phases\n\n### Phase 1: Shell\n- [ ] P1.1 Header\n\n## Parity checklist\n- [ ] C1 [ref: site @1024 /cases] look: header height and color\n- [ ] C2 [ref: site @1024] behavior: the nav opens Knowledge\n`
);

let failures = 0;
/** Records one check. */
const ok = (name: string, cond: boolean, extra: unknown = '') => {
    if (!cond) failures++;
    console.log(
        `${cond ? 'PASS' : 'FAIL'}  ${name}${cond || !extra ? '' : `  (${JSON.stringify(extra).slice(0, 500)})`}`
    );
};

/** The child environment: a temp rpf home, no instance, no update check. */
const ENV: Record<string, string> = {
    PATH: process.env.PATH || '',
    SystemRoot: process.env.SystemRoot || '',
    LOCALAPPDATA: process.env.LOCALAPPDATA || '',
    PROGRAMFILES: process.env.PROGRAMFILES || '',
    'PROGRAMFILES(X86)': process.env['PROGRAMFILES(X86)'] || '',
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

let browser = '';
try {
    browser = findBrowser();
} catch {
    browser = '';
}

// A stand-in for `rpf dev`: the enter link redirects, every portal route serves the same small page, and a session
// file in the workspace points at it (with this process's pid, so it reads as running).
const AGENT = `<script>window.__RPF_AGENT__={idle:()=>({idle:true}),problems:()=>[],console:()=>[],serverLog:()=>[],amb:()=>null};</script>`;
const LIVE = `<!doctype html><html><head><style>body{margin:0;font-family:Arial}header{height:56px;background:#123456;color:#fff}</style>${AGENT}</head><body><header><nav><a href="#">Home</a></nav></header><main><h1>Cases</h1></main></body></html>`;
const server = createServer((req, res) => {
    const u = new URL(req.url || '/', 'http://x');
    if (u.pathname === '/__rpf/enter') {
        res.writeHead(302, { Location: u.searchParams.get('to') || '/' });
        return res.end();
    }
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(LIVE);
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
const base = `http://127.0.0.1:${(server.address() as any).port}`;
put(
    WS,
    '.forge/dev/session.json',
    JSON.stringify({ url: base, enterUrl: `${base}/__rpf/enter?k=test`, slug: 'test', pid: process.pid, startedAt: '' })
);

try {
    const link = json((await cli(['refs', 'add', '--link', SITE, '--id', 'site', '--json'])).out);
    ok('setup: a linked source folder', link?.ref?.id === 'site', link);

    const facts = json((await cli(['refs', 'facts', 'site', '--json'])).out);
    ok(
        'refs facts --json: the header rule with file:line',
        facts?.rules?.some(
            (r: any) =>
                r.landmark === 'header' &&
                r.property === 'height' &&
                r.resolved === '64px' &&
                r.file === 'src/styles/header.css' &&
                r.line === 5
        ),
        facts?.rules
    );
    ok('refs facts --json: nav items', facts?.nav?.map((n: any) => n.text).join() === 'Home,Knowledge', facts?.nav);
    const factsText = await cli(['refs', 'facts', 'site']);
    ok(
        'refs facts: text output with file:line',
        factsText.code === 0 && /header height: 64px\s+src\/styles\/header\.css:5/.test(factsText.out),
        factsText.out
    );
    const noFacts = await cli(['refs', 'facts', 'nope']);
    ok('refs facts: unknown reference exits 1', noFacts.code === 1, noFacts);

    const twoKinds = await cli(['refs', 'compare', 'site', 'cases', '--source', '--pixels']);
    ok('refs compare: one layer flag at a time', twoKinds.code === 2, twoKinds);

    const noEvidence = await cli(['plan', 'item', 'C1', 'pass', '--note', 'looks right']);
    ok(
        'plan item: a look item needs evidence (exit 1, the code)',
        noEvidence.code === 1 && /evidence_required|needs evidence/.test(noEvidence.err + noEvidence.out),
        noEvidence
    );
    const noNote = await cli(['plan', 'item', 'C2', 'pass']);
    ok('plan item: a note is required (usage)', noNote.code === 2, noNote);
    const behavior = json(
        (await cli(['plan', 'item', 'C2', 'pass', '--note', 'clicked Knowledge, the KB page opened', '--json'])).out
    );
    ok(
        'plan item --json: a behavior item passes on a note',
        behavior?.item === 'C2' && behavior.status === 'pass' && behavior.path === '.plans/hr.md',
        behavior
    );
    ok(
        'plan item: the plan file has the tick and the check line',
        /- \[x\] C2 [^\n]*\n  > check: pass · /.test(readFileSync(join(WS, '.plans', 'hr.md'), 'utf8'))
    );

    const reuse = json((await cli(['reuse', '--json'])).out);
    ok(
        'reuse --json: pages, placements, created components, hand-rolled',
        reuse?.pages?.length === 1 &&
            reuse.placements.created === 1 &&
            reuse.placements.existing === 1 &&
            reuse.components.created[0] === 'acme/case-card' &&
            reuse.handRolled[0]?.found === '<table>',
        reuse
    );
    const reuseText = await cli(['reuse']);
    ok('reuse: text output', reuseText.code === 0 && /50% reuse/.test(reuseText.out), reuseText.out);

    let compareId = '';
    if (!browser) console.log('skip  refs compare against a page: no Chrome / Edge');
    else {
        const cmp = json((await cli(['refs', 'compare', 'site', 'cases', '--width', '1024', '--json'])).out);
        compareId = cmp?.id || '';
        ok(
            'refs compare --json: the source layer against the page',
            cmp?.layers?.join() === 'source' &&
                cmp.source.mismatches.some(
                    (m: any) => m.message === 'header height: reference 64px (src/styles/header.css:5), ours 56px'
                ),
            cmp
        );
        ok(
            'refs compare: saved under .forge/compare',
            !!compareId && existsSync(join(WS, '.forge', 'compare', compareId, 'result.json'))
        );
        const text = await cli(['refs', 'compare', 'site', 'cases', '--width', '1024', '--source']);
        ok(
            'refs compare: text output leads with the source',
            text.code === 0 && /Source \(/.test(text.out) && /Knowledge/.test(text.out),
            text.out
        );
        const passed = json(
            (await cli(['plan', 'item', 'C1', 'pass', '--evidence', compareId, '--note', 'header fixed', '--json'])).out
        );
        ok(
            'plan item: a compare id is evidence',
            passed?.status === 'pass' && passed.gate.blocking.length === 0,
            passed
        );
    }

    // rpf mcp as Claude Code runs it, with an instance that doesn't answer: the local tools work.
    const cmd = DIST ? 'node' : 'bun';
    const args = DIST ? [join(ROOT, 'dist', 'cli.mjs'), 'mcp'] : ['run', join(ROOT, 'src', 'cli.ts'), 'mcp'];
    const env = {
        ...ENV,
        RP_INSTANCE: 'http://127.0.0.1:1',
        RP_USER: 'dev',
        RP_PASSWORD: 'pw',
        FORGE_DEV_HEADLESS: '1',
    };
    const transport = new StdioClientTransport({ command: cmd, args, env, cwd: WS, stderr: 'pipe' });
    const client = new Client({ name: 'compare-test', version: '0' });
    await client.connect(transport);
    const rpfVersion = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
    ok(
        "mcp: serverInfo reports rpf's version",
        client.getServerVersion()?.version === rpfVersion,
        client.getServerVersion()
    );
    const tools = (await client.listTools()).tools;
    const names = tools.map((t) => t.name);
    ok(
        'mcp: the B6 tools are listed',
        ['ref_compare', 'ref_facts', 'plan_check', 'reuse_report', 'compare_list'].every((n) => names.includes(n)),
        names
    );
    const ann = (n: string) => tools.find((t) => t.name === n)?.annotations?.readOnlyHint;
    ok(
        'mcp: plan_check writes (locally); ref_compare, ref_facts and reuse_report read',
        ann('plan_check') === false &&
            ann('ref_compare') === true &&
            ann('ref_facts') === true &&
            ann('reuse_report') === true
    );
    const call = async (name: string, a: Record<string, unknown>) => {
        const r: any = await client.callTool({ name, arguments: a });
        return { r, body: json(r.content?.[0]?.text || '') };
    };
    const f = await call('ref_facts', { id: 'site' });
    ok(
        'mcp ref_facts: offline, with file:line',
        !f.r.isError && f.body.rules.some((x: any) => x.file === 'src/styles/header.css'),
        f.body
    );
    const pe = await call('plan_check', { item: 'C1', status: 'pass', note: 'no proof' });
    ok(
        'mcp plan_check: the evidence rule keeps its code',
        pe.r.isError && pe.body.error.code === 'evidence_required',
        pe.body
    );
    const ru = await call('reuse_report', {});
    ok('mcp reuse_report', !ru.r.isError && ru.body.placements.reusePercent === 50, ru.body);
    if (browser) {
        const rc = await call('ref_compare', { ref: 'site', route: 'cases', width: 1024, workspace: WS });
        ok(
            'mcp ref_compare: summary and a compare id',
            !rc.r.isError && /^cmp-/.test(rc.body.compareId) && rc.body.summary[0].startsWith('Source'),
            rc.body
        );
        ok(
            'mcp ref_compare: exact source mismatches',
            rc.body.sourceMismatches?.some((m: any) => m.at === 'src/styles/header.css:5'),
            rc.body.sourceMismatches
        );
        const fail = await call('plan_check', {
            item: 'C1',
            status: 'fail',
            evidence: rc.body.compareId,
            note: 'header is 56px, reference 64px',
        });
        ok(
            'mcp plan_check: fail recorded with the compare id',
            !fail.r.isError && fail.body.gate.blocking[0]?.id === 'C1',
            fail.body
        );
        const list = await call('compare_list', {});
        ok('mcp compare_list: newest first', list.body.results[0]?.id === rc.body.compareId, list.body);
    }
    await client.close();
} finally {
    server.close();
    try {
        rmSync(HOME, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    } catch {
        // left in the temp folder (a browser profile can stay locked briefly on Windows)
    }
}

console.log(failures ? `\n${failures} failure(s)` : '\nall passed');
process.exit(failures ? 1 : 0);
