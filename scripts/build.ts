/**
 * Build dist/cli.mjs: one ESM file for Node 24+, with forge-core and the Forge MCP server (packages/forge-mcp)
 * bundled in, and every third-party package left external (they're rpforge's own `dependencies`).
 *
 * The MCP's theme color code comes from the React Portal app (packages/portal-host); it is swapped for a stub so no
 * app source ships in the public package (scripts/check-pack.ts verifies the tarball).
 *
 *   bun run build
 */
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CORE = resolve(ROOT, '..', 'forge-core', 'src');
const MCP = resolve(ROOT, '..', 'forge-mcp', 'src');
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const external = Object.keys(pkg.dependencies || {});

rmSync(join(ROOT, 'dist'), { recursive: true, force: true });

const result = await Bun.build({
    entrypoints: [join(ROOT, 'src', 'cli.ts')],
    outdir: join(ROOT, 'dist'),
    naming: 'cli.mjs',
    target: 'node',
    format: 'esm',
    minify: false,
    sourcemap: 'none',
    // Third-party packages (and their subpaths) stay external.
    external: external.flatMap((n) => [n, n + '/*']),
    plugins: [
        {
            name: 'rpforge-sources',
            setup(build) {
                build.onResolve({ filter: /^@x-312987\/forge-core(\/.*)?$/ }, (a) => {
                    const sub = a.path.slice('@x-312987/forge-core'.length).replace(/^\//, '');
                    return { path: sub ? join(CORE, sub) : join(CORE, 'index.ts') };
                });
                // No React Portal app code in the public bundle: the host's color module becomes a stub.
                build.onResolve({ filter: /theme-color\.ts$/ }, () => ({ path: join(MCP, 'theme-color.stub.ts') }));
                build.onResolve({ filter: /portal-host/ }, (a) => {
                    throw new Error(`App code must not be bundled: ${a.path} (from ${a.importer})`);
                });
            },
        },
    ],
});
if (!result.success) {
    for (const l of result.logs) console.error(l);
    process.exit(1);
}
const out = join(ROOT, 'dist', 'cli.mjs');
const code = readFileSync(out, 'utf8').replace(/^#!.*\n/gm, '');
writeFileSync(
    out,
    `#!/usr/bin/env node\n// rpforge ${pkg.version} (MIT). Built from packages/rpforge, packages/forge-core and packages/forge-mcp.\n` +
        code
);
console.log(`dist/cli.mjs ${(Buffer.byteLength(code) / 1024).toFixed(0)} KB; external: ${external.join(', ')}`);
