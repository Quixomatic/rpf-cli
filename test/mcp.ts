/**
 * `rpforge mcp` as an MCP client sees it: the server starts from the CLI with a profile, lists its tools, and
 * answers a read-only call (get_context) against the profile's instance, and serves the agent guides as resources
 * (the same files as the built-in skills).
 *
 *   bun run test/mcp.ts [--dist] [--profile name]
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = process.argv.includes('--dist');
const i = process.argv.indexOf('--profile');
const profile = i > 0 ? ['--profile', process.argv[i + 1]] : [];
const env: Record<string, string> = {};
for (const [k, v] of Object.entries(process.env)) if (typeof v === 'string') env[k] = v;
const transport = new StdioClientTransport({
    command: DIST ? 'node' : 'bun',
    args: DIST
        ? [join(ROOT, 'dist', 'cli.mjs'), 'mcp', ...profile]
        : ['run', join(ROOT, 'src', 'cli.ts'), 'mcp', ...profile],
    env,
    stderr: 'inherit',
});
const client = new Client({ name: 'rpforge-mcp-test', version: '0.1.0' });
await client.connect(transport);
const { tools } = await client.listTools();
const res: any = await client.callTool({ name: 'get_context', arguments: {} });
const text = String(res.content?.[0]?.text || '');
let ctx: any = null;
try {
    ctx = JSON.parse(text);
} catch {
    // an error text
}
console.log(
    `tools: ${tools.length}; get_context → ${res.isError ? 'ERROR ' + text.slice(0, 200) : 'user ' + ctx.user}`
);
// create_theme from a brand color, as a dry run: the tokens are made locally by forge-core's color code.
const theme: any = await client.callTool({
    name: 'create_theme',
    arguments: { key: 'rpforge-test-theme', name: 'rpforge test theme', from: { color: '#ff5c8a' }, dryRun: true },
});
const themeText = String(theme.content?.[0]?.text || '');
let themeOk = false;
try {
    const t = JSON.parse(themeText);
    themeOk = !theme.isError && t.dryRun !== false && !!t.contrast;
    console.log(
        `create_theme (color, dry run) → ${themeOk ? 'ok; contrast: ' + JSON.stringify(t.contrast) : themeText.slice(0, 300)}`
    );
} catch {
    console.log(`create_theme (color, dry run) → ERROR ${themeText.slice(0, 300)}`);
}
// The guides as MCP resources: listed, and one read back.
const { resources } = await client.listResources();
const cliGuide = resources.find((r) => r.uri === 'forge://guides/react-portal/references/cli.md');
const read: any = cliGuide ? await client.readResource({ uri: cliGuide.uri }) : null;
const guidesOk =
    resources.length >= 7 && !!cliGuide && String(read?.contents?.[0]?.text || '').includes('rpforge seed');
console.log(`resources: ${resources.length} guides; cli.md read back → ${guidesOk ? 'ok' : 'FAILED'}`);
await client.close();
process.exit(tools.length >= 25 && !res.isError && ctx && ctx.user && themeOk && guidesOk ? 0 : 1);
