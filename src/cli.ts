#!/usr/bin/env node
/**
 * rpforge (alias rpf): the React Portal CLI. Node 24+ (also runs on Bun). See .plans/rp-cli.md.
 */
const major = parseInt(process.versions.node, 10);
if (major < 24 && !process.versions.bun) {
    process.stderr.write(`rpforge needs Node 24 or newer (this is Node ${process.versions.node})\n`);
    process.exit(2);
}

const { main } = await import('./program.ts');
const { runState } = await import('./context.ts');
const code = await main(process.argv.slice(2));
// `rpforge mcp` keeps serving on stdio; every other command exits with its code.
if (!runState.keepRunning || code) process.exit(code);
export {};
