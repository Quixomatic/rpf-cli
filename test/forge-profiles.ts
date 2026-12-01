/**
 * Forge's profiles API (src/commands/forge-profiles.ts) for React Portal sign-in, against a fake instance in a
 * throwaway RPFORGE_HOME: the client check Settings runs before saving, save refusing a browser profile on an
 * instance without the client (nothing written), and a sign-in that stops before opening a port or a browser.
 *
 *   bun run test/forge-profiles.ts
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';

const HOME = mkdtempSync(join(tmpdir(), 'rpforge-forge-profiles-'));
process.env.RPFORGE_HOME = HOME;
process.env.RPFORGE_KEY_SOURCE = 'env';
process.env.RPFORGE_ENCRYPTION_KEY = randomBytes(32).toString('base64');
const { makeProfiles } = await import('#src/commands/forge-profiles.ts');

let failures = 0;

/**
 * Records one check.
 * @param label what is checked
 * @param cond passes when truthy
 * @param detail printed on failure
 */
function ok(label: string, cond: unknown, detail?: unknown): void {
    if (!cond) failures++;
    console.log(
        `${cond ? 'PASS' : 'FAIL'}  ${label}${cond ? '' : '  ' + String(JSON.stringify(detail)).slice(0, 400)}`
    );
}

/** Whether the fake instance has React Portal's client. */
let hasClient = true;
const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
        const u = new URL(req.url);
        if (u.pathname !== '/oauth_auth.do') return new Response('not found', { status: 404 });
        return hasClient && u.searchParams.get('client_id') === 'react-portal-forge-mcp'
            ? new Response(null, { status: 302, headers: { Location: '/oauth_login.do' } })
            : new Response('unauthorized_client: not valid or not trusted', { status: 401 });
    },
});
const INSTANCE = `http://127.0.0.1:${server.port}`;

/**
 * The profile names saved in the throwaway home.
 * @returns the names
 */
function saved(): string[] {
    const f = join(HOME, 'config.json');
    return existsSync(f) ? Object.keys(JSON.parse(readFileSync(f, 'utf8')).profiles || {}) : [];
}

try {
    const api = makeProfiles();
    let r = await api.checkOAuthClient({ instance: INSTANCE });
    ok(
        'check: an instance with React Portal installed is ok for the built-in client',
        r.state === 'ok' && r.builtIn,
        r
    );
    r = await api.checkOAuthClient({ instance: INSTANCE, clientId: 'acme' });
    ok(
        'check: a custom client it lacks is missing, named',
        r.state === 'missing_client' && /"acme"/.test(r.message),
        r
    );

    const s = await api.save({ name: 'rp', instance: INSTANCE, kind: 'oauth-code' });
    ok('save: React Portal sign-in saves with no client of its own', s.profile === 'rp' && saved().includes('rp'), s);
    const row = api.list().profiles.find((p) => p.name === 'rp');
    ok('list: shown as React Portal sign-in', /React Portal sign-in/.test(row?.signIn || ''), row);

    hasClient = false;
    r = await api.checkOAuthClient({ instance: INSTANCE });
    ok(
        'check: no React Portal client → missing_client and the fallback message',
        r.state === 'missing_client' && /custom OAuth client or basic auth/.test(r.message),
        r
    );
    const e1 = await api.save({ name: 'old', instance: INSTANCE, kind: 'oauth-code' }).then(
        () => null,
        (e) => e as Error
    );
    ok(
        'save: refused on an instance without the client, nothing written',
        /doesn't have React Portal's sign-in client/.test(e1?.message || '') && !saved().includes('old'),
        e1?.message
    );
    const e2 = await api.loginStart('rp', { openBrowser: false }).then(
        () => null,
        (e) => e as Error
    );
    ok(
        'sign in: stops with the message before a port or a browser',
        /doesn't have React Portal's sign-in client/.test(e2?.message || ''),
        e2?.message
    );
    await api.remove('rp');
} finally {
    server.stop(true);
    rmSync(HOME, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
