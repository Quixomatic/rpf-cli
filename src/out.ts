import pc from 'picocolors';
import { ForgeError } from '@quixomatic/rpf-core/errors.ts';

/**
 * Output and exit codes (.plans/rp-cli.md §6.2). With --json, stdout carries exactly one JSON document and progress
 * goes to stderr (or nowhere with --quiet); errors are { ok: false, error: { code, message, details } }. Nothing
 * printed here ever contains a secret: callers pass profile data without secrets, and errors from forge-core name
 * settings, never values.
 */

export const EXIT = {
    ok: 0,
    /** Refused, conflicts, a check that isn't ok, a failed write. */
    failed: 1,
    /** Usage or missing input. */
    usage: 2,
    /** Authentication (401, login required, the credential store). */
    auth: 3,
    /** The instance is incompatible or the Forge kill switch is off. */
    incompatible: 4,
    /** Network. */
    network: 5,
} as const;

export class CliError extends Error {
    constructor(
        readonly exitCode: number,
        readonly code: string,
        message: string,
        readonly details?: unknown
    ) {
        super(message);
    }
}

export const usage = (message: string, details?: unknown) => new CliError(EXIT.usage, 'usage', message, details);

/** The exit code an error stands for. */
export function exitCodeOf(e: unknown): number {
    if (e instanceof CliError) return e.exitCode;
    if (e instanceof ForgeError) {
        const c = e.code;
        if (c === 'profile_unknown' || c === 'profile_ambiguous' || c === 'no_profile') return EXIT.usage;
        if (
            c === 'forge_mcp_disabled' ||
            // The instance lacks (or misconfigures) the sign-in client, e.g. React Portal's built-in one.
            c === 'oauth_client_missing' ||
            c === 'oauth_bad_redirect' ||
            c === 'forge_api_missing' ||
            c === 'forge_route_missing' ||
            c === 'incompatible'
        )
            return EXIT.incompatible;
        if (
            e.status === 401 ||
            c === 'login_required' ||
            c === 'unauthenticated' ||
            c === 'credential_store' ||
            c === 'oauth_token_failed' ||
            c === 'oauth_denied' ||
            c === 'oauth_state'
        )
            return EXIT.auth;
        if (c === 'oauth_unreachable' || c === 'network' || e.status === 0) return EXIT.network;
        return EXIT.failed;
    }
    if (isNetworkError(e)) return EXIT.network;
    return EXIT.failed;
}

export function isNetworkError(e: unknown): boolean {
    const err = e as any;
    if (!err) return false;
    const code = (err.cause && err.cause.code) || err.code || '';
    return (
        (err.name === 'TypeError' && /fetch failed|Unable to connect|ECONN|ENOTFOUND/i.test(String(err.message))) ||
        /^(ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNRESET|ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|ConnectionRefused)$/.test(
            code
        ) ||
        err.name === 'TimeoutError'
    );
}

export function errorJson(e: unknown): { code: string; message: string; details?: unknown } {
    const err = e as any;
    return {
        code:
            (err && err.code && typeof err.code === 'string' && err.code) || (isNetworkError(e) ? 'network' : 'error'),
        message: String((err && err.message) || e),
        details: err && err.details,
    };
}

export interface OutOptions {
    json: boolean;
    quiet: boolean;
    color: boolean;
    debug: boolean;
}

export class Out {
    readonly c: ReturnType<typeof pc.createColors>;
    constructor(readonly o: OutOptions) {
        this.c = pc.createColors(o.color && !process.env.NO_COLOR && !!process.stdout.isTTY);
    }
    /** Progress and notes: stderr, never in --json's stdout, nothing with --quiet. */
    info(s: string): void {
        if (!this.o.quiet) process.stderr.write(s + '\n');
    }
    /** Human output (stdout); suppressed in --json mode. */
    line(s = ''): void {
        if (!this.o.json) process.stdout.write(s + '\n');
    }
    /** The command's result: one JSON document with --json, else nothing (the command printed its own lines). */
    result(command: string, data: Record<string, unknown>, ok = true): void {
        if (this.o.json) process.stdout.write(JSON.stringify({ ok, command, ...data }, null, 2) + '\n');
    }
    error(command: string, e: unknown): number {
        const code = exitCodeOf(e);
        if (this.o.json) {
            process.stdout.write(JSON.stringify({ ok: false, command, error: errorJson(e) }, null, 2) + '\n');
        } else {
            const j = errorJson(e);
            process.stderr.write(`${this.c.red('error')} ${j.message}\n`);
            if (this.o.debug && e instanceof Error && e.stack) process.stderr.write(this.c.dim(e.stack) + '\n');
        }
        return code;
    }
}
