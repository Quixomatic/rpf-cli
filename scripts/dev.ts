/**
 * `pnpm dev <command>`: rpf from source, as the dev identity. A source run is never the official install, so it keeps
 * its data in ~/.rpforge-dev (profiles, credentials, the one-Forge lock and port, chats) and never updates itself from
 * npm; the official `rpf` and the desktop app keep ~/.rpforge. RPFORGE_HOME still picks another home (a temp one for a
 * test), except the official one. The workspace's `pnpm rpf-dev` does the same for the built CLI.
 *
 *   pnpm dev forge        bun run scripts/dev.ts forge
 */
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { RPFORGE_DEV_HOME_DIR, RPFORGE_HOME_DIR } from '@quixomatic/rpf-core/profiles/store.ts';

const official = join(homedir(), RPFORGE_HOME_DIR);
const set = process.env.RPFORGE_HOME?.trim();
const same = (a: string, b: string) =>
    process.platform === 'win32' ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b);
if (set && same(set, official)) {
    console.error(`rpf dev: RPFORGE_HOME is the official rpf home (${set}); a source run never uses it.`);
    process.exit(1);
}
process.env.RPFORGE_IDENTITY = 'dev';
// Spelled out for anything that only knows RPFORGE_HOME (a global rpf started from this Forge's terminals and agents).
process.env.RPFORGE_HOME = set || join(homedir(), RPFORGE_DEV_HOME_DIR);
process.env.RPF_NO_UPDATE_CHECK = '1';
await import('../src/cli.ts');
