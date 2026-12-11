/**
 * Every child process started from src/ hides its console window on Windows (`windowsHide: true`), or says why it
 * doesn't with a `visible-window:` comment on the line above. Offline, reads the source only.
 *
 *   bun run test/child-process.ts
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const SRC = join(import.meta.dir, '..', 'src');
/** A start of a child process. Not `regex.exec(…)`: a member call only counts on Bun or child_process names. */
const START = /(?<![\w.$])(?:(?:Bun|cp|child_process|childProcess)\.)?(?:spawn|spawnSync|execFile|execFileSync|exec|execSync|fork)\(/g;

/**
 * The child process starts in a source text that neither hide their window nor carry the marker.
 * @param text the source
 * @returns their 1-based line numbers
 */
function unhidden(text: string): number[] {
    if (!/child_process|\bBun\.spawn/.test(text)) return [];
    const lines = text.split(/\r?\n/);
    const out: number[] = [];
    for (const m of text.matchAll(START)) {
        const line = text.slice(0, m.index).split('\n').length;
        const code = lines[line - 1]!;
        if (/^\s*(\*|\/\/)/.test(code) || /\bfunction\s+$/.test(text.slice(0, m.index))) continue;
        // The call's text up to its closing parenthesis; one inside a string only makes it longer or shorter.
        let depth = 0;
        let end = m.index + m[0].length - 1;
        for (; end < text.length; end++) {
            if (text[end] === '(') depth++;
            else if (text[end] === ')' && --depth === 0) break;
        }
        if (/windowsHide: true/.test(text.slice(m.index, end))) continue;
        if (/\/\/ visible-window: \S/.test(lines[line - 2] || '')) continue;
        out.push(line);
    }
    return out;
}

let failed = 0;
/** Prints one check. */
const ok = (name: string, cond: boolean, extra: unknown = '') => {
    if (!cond) failed++;
    console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + JSON.stringify(extra)}`);
};

const IMPORT = "import { spawn } from 'node:child_process';\n";
ok('guard: a bare start is found', unhidden(IMPORT + "spawn('git', ['x'], {\n    cwd: f(1),\n});").join() === '2');
ok('guard: windowsHide passes', !unhidden(IMPORT + "spawn('git', f('x'), {\n    windowsHide: true,\n});").length);
ok('guard: the marker passes', !unhidden(IMPORT + "// visible-window: a browser\nspawn('chrome');").length);
ok('guard: regex.exec is not a start', !unhidden(IMPORT + '/a/.exec(text);').length);

const files = (readdirSync(SRC, { recursive: true }) as string[]).filter((f) => /\.(ts|tsx|mjs|js)$/.test(f));
const found = files.flatMap((f) => unhidden(readFileSync(join(SRC, f), 'utf8')).map((l) => `src/${f}:${l}`));
ok(`src: every child process hides its console window (${files.length} files)`, !found.length, found);

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
