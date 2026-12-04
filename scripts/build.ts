/**
 * Build dist/cli.mjs: one ESM file for Node 24+, with @quixomatic/rpf-core and @quixomatic/rpf-mcp bundled in (exact
 * pinned devDependencies), and every third-party package left external (they're rpf's own `dependencies`).
 *
 * Also copied into the package: skills/ (rpf-core's guides), examples/ (rpf-core's examples), assets/dev-host (the
 * @quixomatic/rpf-dev-host build, without source maps) and assets/types (the workspace editor types: rpf-core's
 * host declarations, and under lib/ the type packages rpf-core's TYPE_PACKAGES lists, declarations and licenses
 * only). Forge is not part of rpf: it ships as @quixomatic/rpf-forge.
 *
 * No React Portal app source may ship in the public package: an import of the host (portal-host) fails the build, and
 * scripts/check-pack.ts verifies the tarball. The theme color code is rpf-core's own (MIT).
 *
 *   bun run build
 */
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyTypePackage, typePackageDirs } from '@quixomatic/rpf-core/workspace/types.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const external = Object.keys(pkg.dependencies || {});

/**
 * The folder of a linked or installed package.
 * @param name the package name
 * @returns its folder
 */
function pkgDir(name: string): string {
    return dirname(fileURLToPath(import.meta.resolve(`${name}/package.json`)));
}

const CORE = pkgDir('@quixomatic/rpf-core');
const DEV_HOST = pkgDir('@quixomatic/rpf-dev-host');

rmSync(join(ROOT, 'dist'), { recursive: true, force: true });
// The built-in skills are rpf-core's guides (the MCP server serves the same files): copied, never edited here.
rmSync(join(ROOT, 'skills'), { recursive: true, force: true });
cpSync(join(CORE, 'guides'), join(ROOT, 'skills'), { recursive: true });
// The examples library, next to the bundle (rpf-core's examples.ts looks in <bundle>/../examples).
rmSync(join(ROOT, 'examples'), { recursive: true, force: true });
cpSync(join(CORE, 'examples'), join(ROOT, 'examples'), { recursive: true });

// The dev host (`rpf dev`): in the workspace, rpf-dev-host's sources are built first (its kit guard, kit drift and
// registry checks run there); an installed package brings its dist/ prebuilt.
if (existsSync(join(DEV_HOST, 'scripts', 'build.ts'))) {
    const dh = spawnSync(process.execPath, ['run', join(DEV_HOST, 'scripts', 'build.ts')], { stdio: 'inherit' });
    if (dh.status !== 0) process.exit(1);
}
rmSync(join(ROOT, 'assets', 'dev-host'), { recursive: true, force: true });
cpSync(join(DEV_HOST, 'dist'), join(ROOT, 'assets', 'dev-host'), {
    recursive: true,
    filter: (src) => !src.endsWith('.map'),
});
// The workspace editor types (rpf-core workspace/types.ts finds them in dist/../assets/types): the host declarations
// and the type packages, resolved from rpf-core (its dependencies) and copied the way a workspace gets them.
rmSync(join(ROOT, 'assets', 'types'), { recursive: true, force: true });
cpSync(join(CORE, 'types'), join(ROOT, 'assets', 'types'), { recursive: true });
for (const [name, dir] of typePackageDirs()) {
    if (!dir) throw new Error(`${name} is not installed beside rpf-core: run pnpm install`);
    copyTypePackage(dir, join(ROOT, 'assets', 'types', 'lib', name));
}
// Forge left rpf in 1.0 (it's @quixomatic/rpf-forge): a stale copy from an older build must not ship.
rmSync(join(ROOT, 'assets', 'forge-app'), { recursive: true, force: true });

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
            name: 'rpf-guard',
            setup(build) {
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
    `#!/usr/bin/env node\n// rpf ${pkg.version} (MIT). Built from rpf-cli, @quixomatic/rpf-core and @quixomatic/rpf-mcp.\n` +
        code
);
// The update helper (src/update-helper.mjs): a standalone script with only Node built-ins, never bundled, since it
// runs on its own after Forge exits (copied out of the install folder first).
cpSync(join(ROOT, 'src', 'update-helper.mjs'), join(ROOT, 'dist', 'update-helper.mjs'));
console.log(`dist/cli.mjs ${(Buffer.byteLength(code) / 1024).toFixed(0)} KB; external: ${external.join(', ')}`);
