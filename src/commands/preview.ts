import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Command } from 'commander';
import { findWorkspace } from '@quixomatic/rpf-core/profiles/profiles.ts';
import { agentProfileDir, DevPage, devJson, openBrowser, readDevSession } from '@quixomatic/rpf-core/dev/agent.ts';
import { CliError, EXIT, usage } from '#src/out.ts';
import type { Ctx } from '#src/context.ts';

/**
 * `rpf preview [route]`: open a route of the workspace's running `rpf dev` server in a browser rpf controls, wait
 * until it's idle, and report what an agent (or a script) needs: title, URL, the problems overlay, console errors,
 * the server-call log, record watch, optionally a screenshot and the accessibility tree. The same code backs the
 * rpf MCP dev tools (dev_open, dev_screenshot, …).
 *
 * Read-only by default: the browser enters the dev server with mode=readonly, so rpf refuses its writes (Table API
 * writes, server actions other than initialize / get). --write lifts that for this run.
 *
 *   rpf preview                          the home page, report on stdout
 *   rpf preview opportunities --screenshot opps.png --theme dark --width 390
 *   rpf preview --show                   watch it in a visible window (default: headless for one-shot runs)
 *   rpf preview cases --snapshot --interactive   the page's controls as text lines with refs and hints
 *   rpf preview --attach http://127.0.0.1:9222   use a browser that already runs with remote debugging
 */

type Run = (fn: (ctx: Ctx) => Promise<void> | void) => (...a: any[]) => Promise<void>;

interface PreviewOptions {
    width?: string;
    height?: string;
    theme?: 'light' | 'dark';
    screenshot?: string;
    fullPage?: boolean;
    a11y?: boolean;
    snapshot?: boolean;
    interactive?: boolean;
    scope?: string;
    show?: boolean;
    attach?: string;
    write?: boolean;
    timeout?: string;
}

async function preview(ctx: Ctx, route: string | undefined, o: PreviewOptions): Promise<void> {
    const ws = findWorkspace(ctx.opts.dir ? resolve(ctx.opts.dir) : process.cwd());
    if (!ws) throw usage('No workspace here: cd into one (a folder with forge.workspace.json) or pass --dir');
    const session = readDevSession(ws);
    if (!session)
        throw new CliError(
            EXIT.failed,
            'dev_not_running',
            `No rpf dev server runs for ${ws}: start \`rpf dev\` there first`
        );
    if (o.theme && o.theme !== 'light' && o.theme !== 'dark') throw usage('--theme is light or dark');
    const browser = await openBrowser({ headless: !o.show, attach: o.attach, profileDir: agentProfileDir(ws) });
    try {
        const page = new DevPage(browser, session);
        const width = o.width ? parseInt(o.width, 10) : 1440;
        const height = o.height ? parseInt(o.height, 10) : 900;
        await page.init(width, height);
        const report = await page.open({
            route: route || '',
            theme: o.theme,
            write: !!o.write,
            timeoutMs: o.timeout ? parseInt(o.timeout, 10) : undefined,
        });
        const status = await devJson(session, '/__rpf/status').catch(() => null);
        const out: Record<string, unknown> = { ...report, gen: status ? status.gen : undefined };
        if (o.screenshot) {
            const png = await page.screenshot({ fullPage: !!o.fullPage });
            writeFileSync(resolve(o.screenshot), Buffer.from(png, 'base64'));
            out.screenshot = resolve(o.screenshot);
        }
        if (o.a11y) out.accessibility = await page.accessibility();
        // The ref snapshot (rpf-core dev/snapshot.ts), as dev_snapshot returns it; refs only mean something to the
        // page that issued them, so here it is for reading.
        if (o.snapshot || o.interactive || o.scope)
            out.snapshot = (await page.snapshot({ interactive: !!o.interactive, selector: o.scope || undefined })).text;
        out.network = page.networkLog().filter((n) => (n.status || 0) >= 400 || n.failed);
        if (ctx.opts.json) ctx.out.result('preview', out);
        else {
            const r = report;
            ctx.out.line(`${r.title}  ${r.url.replace(/\/__rpf\/enter\?.*$/, '')}`);
            ctx.out.line(
                `${r.idle ? 'idle' : 'NOT idle (timed out)'} · ${r.readOnly ? 'read-only' : 'writes allowed'} · ${r.problems.length} problem(s) · ${r.console.length} console error(s) · ${r.serverLog.length} server call(s)`
            );
            for (const p of r.problems as any[]) ctx.out.line(`  problem: ${p.component || ''} ${p.message}`);
            for (const c of r.console as any[]) ctx.out.line(`  console: ${c.text}`);
            for (const n of out.network as any[])
                ctx.out.line(`  network: ${n.status || n.failed} ${n.method} ${n.url}`);
            if (out.screenshot) ctx.out.line(`  screenshot: ${out.screenshot}`);
            if (out.accessibility) ctx.out.line(JSON.stringify(out.accessibility, null, 1));
            if (typeof out.snapshot === 'string') ctx.out.line(out.snapshot);
        }
    } finally {
        await browser.close();
    }
}

export function registerPreview(program: Command, run: Run): void {
    const cmd = program
        .command('preview')
        .argument('[route]', "portal-relative route ('' = home), e.g. opportunities or orders/42")
        .description(
            'Open a route of the running rpf dev server in a browser rpf controls (read-only), wait for idle, and report problems, console errors, server calls and record watch; optional screenshot and accessibility tree'
        )
        .option('--width <px>', 'viewport width (default 1440)')
        .option('--height <px>', 'viewport height (default 900)')
        .option('--theme <mode>', 'force light or dark on the portal (never stored)')
        .option('--screenshot <file>', 'write a PNG of the viewport (the rpf dock hidden)')
        .option('--full-page', 'with --screenshot: the whole page')
        .option('--a11y', 'include the accessibility tree')
        .option('--snapshot', 'include the page as text lines with refs (whole page: shadow roots and iframes)')
        .option('--interactive', 'with --snapshot: only controls')
        .option('--scope <selector>', 'with --snapshot: only the subtrees of every match of a CSS selector')
        .option('--show', 'a visible browser window (default: headless)')
        .option('--attach <url>', 'use a browser already running with remote debugging (e.g. http://127.0.0.1:9222)')
        .option('--write', 'allow writes from this browser (default: read-only)')
        .option('--timeout <ms>', 'most time to wait for idle (default 20000)');
    cmd.action(run((ctx) => preview(ctx, cmd.processedArgs[0], cmd.opts() as PreviewOptions)));
}
