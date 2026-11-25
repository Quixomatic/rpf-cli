/**
 * What `npm publish` would ship, checked (nothing is published): `npm pack --dry-run --json` must list only the
 * bundle, the built-in skills (skills/<name>/*.md), the license, the README and package.json; the bundle must contain
 * no React Portal app code (the host, the server modules, Fluent, the seed) and no local settings or secrets; and
 * neither the bundle nor the skills may name internal instances, apps, people or plans.
 *
 *   bun run build && bun run check:pack
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ALLOWED = new Set(['dist/cli.mjs', 'LICENSE', 'README.md', 'package.json']);

const pack = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd: ROOT,
    encoding: 'utf8',
    shell: true,
});
if (pack.status !== 0) {
    console.error(pack.stderr);
    process.exit(1);
}
const info = JSON.parse(pack.stdout)[0];
const files: string[] = info.files.map((f: any) => f.path);
let bad = 0;
const fail = (m: string) => {
    bad++;
    console.log('FAIL  ' + m);
};
console.log(
    `${info.name}@${info.version}: ${files.length} files, ${(info.size / 1024).toFixed(0)} KB packed, ${(info.unpackedSize / 1024).toFixed(0)} KB unpacked`
);
const SKILL_FILE = /^skills\/[a-z0-9-]+\/(SKILL\.md|references\/[a-z0-9-]+\.md)$/;
for (const f of files) {
    console.log('  ' + f);
    if (!ALLOWED.has(f) && !SKILL_FILE.test(f)) fail(`unexpected file in the package: ${f}`);
}
const skillFiles = files.filter((f) => SKILL_FILE.test(f));
for (const want of ['skills/react-portal/SKILL.md', 'skills/react-portal-theme/SKILL.md'])
    if (!files.includes(want)) fail(`missing from the package: ${want}`);
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
if (pkg.license !== 'MIT') fail(`license is ${pkg.license}, expected MIT`);
if (pkg.private) fail('package.json is private');
for (const d of Object.keys(pkg.dependencies || {}))
    if (/^(file|link|workspace):/.test(pkg.dependencies[d])) fail(`local dependency ${d}`);

const bundle = readFileSync(join(ROOT, 'dist', 'cli.mjs'), 'utf8');
// Markers of app source: the host runtime and its color code, server modules (Glide), Fluent, the seed, .env files.
const MARKERS: [RegExp, string][] = [
    [
        /\bGlideRecord\b|\bGlideAggregate\b|@servicenow\/glide|@servicenow\/sdk/,
        'ServiceNow server code (Glide / Fluent)',
    ],
    [/from ["'][^"']*portal-host[^"']*["']|\/\/ [^\n]*portal-host\//, 'the React Portal host (packages/portal-host)'],
    // The theme color code is forge-core's own (MIT, ../forge-core/src/color/); the host's registry module isn't.
    [/utilities:color'\s*:|__REACT_PORTAL__/, 'the host runtime registry'],
    [
        /\/\/ [^\n]*\.\.\/\.\.\/src\/(server|fluent|client)\//,
        'React Portal app modules (src/server, src/fluent, src/client)',
    ],
    [/seed-template|seedPortal\(/, 'the demo seed'],
    [/RP_PASSWORD=\S|james\.freund|dev189813/, 'local settings or credentials'],
    // Tool descriptions and help text are public: no internal plans, demo app names or repository paths.
    [/\.plans\/|\bsaleswon\b|\bx_saw_|forge-f-test|TurboForge[\\/]react-portal/i, 'internal references'],
];
for (const [re, what] of MARKERS) {
    const m = bundle.match(re);
    if (m) fail(`bundle contains ${what}: "${m[0]}"`);
}
// The skills are public text too: the same internal markers, plus people and sys_ids.
const SKILL_MARKERS: [RegExp, string][] = [
    ...MARKERS.slice(-2),
    [/\bjames\b|quixomatic/i, 'a person'],
    [/\b[0-9a-f]{32}\b/, 'a sys_id'],
    [/scripts\/seed|portal-host\//, 'repository paths'],
];
for (const f of skillFiles) {
    const text = readFileSync(join(ROOT, f), 'utf8');
    for (const [re, what] of SKILL_MARKERS) {
        const m = text.match(re);
        if (m) fail(`${f} contains ${what}: "${m[0]}"`);
    }
}
// Which sources went in (Bun's path comments): only rpforge, forge-core and forge-mcp.
const sources = [...new Set(Array.from(bundle.matchAll(/^\/\/ (\S+\.(?:ts|js|mjs|json))$/gm), (m) => m[1]))];
for (const s of sources)
    if (!/^(src\/|\.\.\/forge-core\/src\/|\.\.\/forge-mcp\/src\/|package\.json$)/.test(s))
        fail(`unexpected source in the bundle: ${s}`);
console.log(`skills: ${skillFiles.length} files`);
console.log(
    `bundled sources: ${sources.length} (${sources.filter((s) => s.startsWith('../forge-core')).length} forge-core, ${sources.filter((s) => s.startsWith('../forge-mcp')).length} forge-mcp, ${sources.filter((s) => s.startsWith('src/')).length} rpforge)`
);
console.log(bad ? `\n${bad} problem(s)` : '\npackage contents ok');
process.exit(bad ? 1 : 0);
