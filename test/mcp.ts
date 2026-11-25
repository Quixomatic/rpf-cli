/**
 * `rpforge mcp` as an MCP client sees it: the server starts from the CLI with a profile, lists its tools, and
 * answers a read-only call (get_context) against the profile's instance.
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
await client.close();
process.exit(tools.length >= 25 && !res.isError && ctx && ctx.user ? 0 : 1);
