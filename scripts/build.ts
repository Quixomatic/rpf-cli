/**
 * Build dist/cli.mjs: one ESM file for Node 24+, with forge-core and the Forge MCP server (packages/forge-mcp)
 * bundled in, and every third-party package left external (they're rpforge's own `dependencies`).
 *
 * No React Portal app source may ship in the public package: an import of the host (packages/portal-host) fails the
 * build, and scripts/check-pack.ts verifies the tarball. skills/ is a copy of packages/forge-core/guides. The theme color code is forge-core's own (MIT).
 *
 *   bun run build
 */
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CORE = resolve(ROOT, '..', 'forge-core', 'src');
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const external = Object.keys(pkg.dependencies || {});
const GUIDES = resolve(ROOT, '..', 'forge-core', 'guides');

rmSync(join(ROOT, 'dist'), { recursive: true, force: true });
// The built-in skills are forge-core's guides (the Forge MCP serves the same files): copied, never edited here.
rmSync(join(ROOT, 'skills'), { recursive: true, force: true });
cpSync(GUIDES, join(ROOT, 'skills'), { recursive: true });

// The dev host (`rpf dev`): built by packages/dev-host (its own licensing guard and kit drift check), copied into
// assets/dev-host without source maps (they'd only repeat the kit sources and add megabytes).
const DEV_HOST = resolve(ROOT, '..', 'dev-host');
const dh = spawnSync(process.execPath, ['run', join(DEV_HOST, 'scripts', 'build.ts')], { stdio: 'inherit' });
if (dh.status !== 0) process.exit(1);
rmSync(join(ROOT, 'assets', 'dev-host'), { recursive: true, force: true });
cpSync(join(DEV_HOST, 'dist'), join(ROOT, 'assets', 'dev-host'), {
    recursive: true,
    filter: (src) => !src.endsWith('.map'),
});

// Forge (`rpf forge`): packages/forge-app builds its client and its server bundle (third-party code bundled in, with
// THIRD_PARTY_NOTICES.txt); copied into assets/forge-app. The server module loads only when `rpf forge` runs.
const FORGE_APP = resolve(ROOT, '..', 'forge-app');
const fa = spawnSync(process.execPath, ['run', join(FORGE_APP, 'scripts', 'build.ts')], { stdio: 'inherit' });
if (fa.status !== 0) process.exit(1);
rmSync(join(ROOT, 'assets', 'forge-app'), { recursive: true, force: true });
cpSync(join(FORGE_APP, 'dist'), join(ROOT, 'assets', 'forge-app'), {
    recursive: true,
    filter: (src) => !src.endsWith('.map'),
});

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
                build.onResolve({ filter: /^@quixomatic\/forge-core(\/.*)?$/ }, (a) => {
                    const sub = a.path.slice('@quixomatic/forge-core'.length).replace(/^\//, '');
                    return { path: sub ? join(CORE, sub) : join(CORE, 'index.ts') };
                });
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
// The update helper (src/update-helper.mjs): a standalone script with only Node built-ins, never bundled, since it
// runs on its own after Forge exits (copied out of the install folder first).
cpSync(join(ROOT, 'src', 'update-helper.mjs'), join(ROOT, 'dist', 'update-helper.mjs'));
console.log(`dist/cli.mjs ${(Buffer.byteLength(code) / 1024).toFixed(0)} KB; external: ${external.join(', ')}`);
