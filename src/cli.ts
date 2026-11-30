#!/usr/bin/env node
/**
 * rpforge (alias rpf): the React Portal CLI. Node 24+ (also runs on Bun). See .plans/rp-cli.md.
 */
const major = parseInt(process.versions.node, 10);
if (major < 24 && !process.versions.bun) {
    process.stderr.write(`rpforge needs Node 24 or newer (this is Node ${process.versions.node})\n`);
    process.exit(2);
}

// The dev host build rpf ships (or links, in a source run) carries the kit manifest rpf-core's catalog fallback reads.
{
    const { assetsDir } = await import('./commands/dev.ts');
    const { setKitManifest } = await import('@quixomatic/rpf-core/orient.ts');
    try {
        setKitManifest(`${assetsDir()}/kit-manifest.json`);
    } catch {
        // No dev host build here: the catalog fallback just has no kit list (as before when the build was missing).
    }
}

const { main } = await import('./program.ts');
const { runState } = await import('./context.ts');
const code = await main(process.argv.slice(2));
// `rpforge mcp` keeps serving on stdio; every other command exits with its code.
if (!runState.keepRunning || code) process.exit(code);
export {};
