/**
 * rpforge end to end against a mocked instance (no ServiceNow, no OS keyring: RPFORGE_KEY_SOURCE=env in a throwaway
 * RPFORGE_HOME): auth add / list / use / status / remove, doctor, --json shapes, exit codes, and that no secret is
 * ever printed or stored in clear. Runs the source on Bun, or with --dist the built dist/cli.mjs on Node (the
 * "works on Node" proof).
 *
 *   bun run test/cli.ts            (source, Bun)
 *   bun run test/cli.ts --dist     (dist/cli.mjs, Node; run `bun run build` first)
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = process.argv.includes('--dist');
const HOME = mkdtempSync(join(tmpdir(), 'rpforge-cli-'));
const KEY = randomBytes(32).toString('base64');
const PASSWORD = 'pw-s3cret-777';

let failures = 0;
function ok(label: string, cond: unknown, detail?: unknown): void {
    if (!cond) failures++;
    console.log(
        `${cond ? 'PASS' : 'FAIL'}  ${label}${cond ? '' : '  ' + String(JSON.stringify(detail)).slice(0, 600)}`
    );
}

/* ---------------- mock instance ---------------- */
let killSwitch = true;
/** true = an instance from before the version handshake (no forgeApi / reactPortal / globalHelpers in /status). */
let legacy = false;
/** false = an instance without React Portal's sign-in client (oauth_auth.do answers 401 unauthorized_client). */
let hasClient = true;
const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
        const u = new URL(req.url);
        // The anonymous client check (rpf-core checkOAuthClient), as ServiceNow answers it before any login.
        if (u.pathname === '/oauth_auth.do')
            return hasClient && u.searchParams.get('client_id') === 'react-portal-forge-mcp'
                ? new Response(null, { status: 302, headers: { Location: '/oauth_login.do' } })
                : new Response(
                      'unauthorized_client: The client credentials provided are either not valid or not trusted',
                      {
                          status: 401,
                      }
                  );
        const auth = req.headers.get('authorization') || '';
        const good = auth === 'Basic ' + Buffer.from(`dev:${PASSWORD}`).toString('base64');
        if (!good)
            return Response.json(
                {
                    error: { message: 'User Not Authenticated', detail: 'Required to provide Auth information' },
                    status: 'failure',
                },
                { status: 401 }
            );
        if (u.pathname === '/api/x_312987_portal/rp_forge/status') {
            if (req.headers.get('x-rp-client') !== 'rpforge') return new Response('missing header', { status: 400 });
            const versions = legacy ? {} : { reactPortal: '1.53.0', forgeApi: 1, globalHelpers: '1.7.0' };
            return Response.json({
                result: killSwitch
                    ? {
                          data: {
                              enabled: true,
                              user: 'dev',
                              capabilities: { author: true, design: true, publish: false },
                              instance: 'mock',
                              client: req.headers.get('x-rp-client-version'),
                              ...versions,
                          },
                      }
                    : { data: { enabled: false, property: 'x_312987_portal.forge.mcp.enabled', ...versions } },
            });
        }
        if (u.pathname === '/api/now/table/sys_app') {
            const q = u.searchParams.get('sysparm_query') || '';
            return Response.json({
                result: q.startsWith('scope=')
                    ? [{ name: 'React Portal', version: '1.50.0' }]
                    : [{ name: 'React Portal Global Helpers', version: '1.50.0' }],
            });
        }
        return Response.json({ error: { message: 'not found' } }, { status: 404 });
    },
});
const INSTANCE = `http://127.0.0.1:${server.port}`;

/* ---------------- running the CLI ---------------- */
function cli(
    args: string[],
    opts: { stdin?: string; env?: Record<string, string> } = {}
): Promise<{ code: number; out: string; err: string }> {
    const cmd = DIST ? 'node' : 'bun';
    const argv = DIST ? [join(ROOT, 'dist', 'cli.mjs'), ...args] : ['run', join(ROOT, 'src', 'cli.ts'), ...args];
    const env: Record<string, string> = {
        PATH: process.env.PATH || '',
        SystemRoot: process.env.SystemRoot || '',
        RPFORGE_HOME: HOME,
        RPFORGE_KEY_SOURCE: 'env',
        RPFORGE_ENCRYPTION_KEY: KEY,
        NO_COLOR: '1',
        ...opts.env,
    };
    return new Promise((done) => {
        const p = spawn(cmd, argv, { env, cwd: HOME });
        let out = '';
        let err = '';
        p.stdout.on('data', (d) => (out += d));
        p.stderr.on('data', (d) => (err += d));
        p.on('close', (code) => done({ code: code ?? -1, out, err }));
        p.stdin.end(opts.stdin ?? '');
    });
}
const json = (s: string) => {
    try {
        return JSON.parse(s);
    } catch {
        return null;
    }
};
const noSecret = (...ss: string[]) => ss.every((s) => !s.includes(PASSWORD));

try {
    let r = await cli(['--version']);
    ok('--version', r.code === 0 && /^\d+\.\d+\.\d+/.test(r.out.trim()), r);

    r = await cli(['auth', 'add', 'dev', '--instance', INSTANCE, '--kind', 'basic', '--no-interactive']);
    ok('auth add without the password → exit 2 naming the flags', r.code === 2 && /--password-stdin/.test(r.err), r);

    r = await cli(
        [
            'auth',
            'add',
            'dev',
            '--instance',
            INSTANCE,
            '--kind',
            'basic',
            '--user',
            'dev',
            '--password-stdin',
            '--json',
        ],
        { stdin: 'wrong\n' }
    );
    ok('auth add with a wrong password → exit 3, nothing saved', r.code === 3 && json(r.out)?.ok === false, r);

    r = await cli(
        [
            'auth',
            'add',
            'dev',
            '--instance',
            INSTANCE,
            '--kind',
            'basic',
            '--user',
            'dev',
            '--password-stdin',
            '--json',
        ],
        { stdin: PASSWORD + '\n' }
    );
    const added = json(r.out);
    ok(
        'auth add basic (--password-stdin) verifies and saves',
        r.code === 0 && added?.ok && added.profile.verifiedAs === 'dev' && added.profile.default === true,
        r
    );
    ok('auth add: the version header reached the instance', added?.forge?.client?.startsWith('rpforge/'), added?.forge);
    ok('auth add: no secret in the output', noSecret(r.out, r.err));
    const files = readdirSync(HOME);
    ok(
        'store files: config.json + credentials.enc',
        files.includes('config.json') && files.includes('credentials.enc'),
        files
    );
    ok(
        'no secret in clear on disk',
        noSecret(readFileSync(join(HOME, 'config.json'), 'utf8'), readFileSync(join(HOME, 'credentials.enc'), 'utf8'))
    );

    r = await cli([
        'auth',
        'add',
        'dev',
        '--instance',
        INSTANCE,
        '--kind',
        'bearer',
        '--token-env',
        'NOPE',
        '--no-interactive',
    ]);
    ok('auth add over an existing name without --force → exit 2', r.code === 2 && /--force/.test(r.err), r);

    r = await cli(
        [
            'auth',
            'add',
            'ci',
            '--instance',
            INSTANCE,
            '--kind',
            'bearer',
            '--token-env',
            'MY_TOKEN',
            '--no-verify',
            '--json',
        ],
        { env: { MY_TOKEN: 'tok-1' } }
    );
    ok(
        'auth add bearer from --token-env (no verify)',
        r.code === 0 && json(r.out)?.profile.secrets.includes('token') && !r.out.includes('tok-1'),
        r
    );

    r = await cli(['auth', 'list', '--json']);
    const listed = json(r.out);
    ok(
        'auth list --json: two profiles, default dev, secret names only',
        r.code === 0 &&
            listed.profiles.length === 2 &&
            listed.default === 'dev' &&
            listed.profiles[0].secrets[0] === 'password' &&
            noSecret(r.out),
        r
    );

    r = await cli(['auth', 'status', '--json']);
    const st = json(r.out);
    ok(
        'auth status: default profile, Forge user',
        r.code === 0 && st.profile === 'dev' && st.why === 'the default profile' && st.forge.user === 'dev',
        r
    );

    r = await cli(['auth', 'use', 'ci']);
    ok('auth use ci', r.code === 0 && json(readFileSync(join(HOME, 'config.json'), 'utf8')).default === 'ci', r);
    r = await cli(['-p', 'dev', 'auth', 'status', '--json']);
    ok('--profile beats the default', json(r.out)?.profile === 'dev' && json(r.out)?.why === '--profile', r);
    r = await cli(['auth', 'status', '--json'], { env: { RPFORGE_PROFILE: 'dev' } });
    ok('RPFORGE_PROFILE picks', json(r.out)?.profile === 'dev', r);
    r = await cli(['auth', 'status', '--json'], {
        env: { RP_INSTANCE: INSTANCE, RP_USER: 'dev', RP_PASSWORD: PASSWORD },
    });
    ok(
        'pure env mode (RP_INSTANCE + basic) needs no profile',
        json(r.out)?.profile === null && json(r.out)?.mode === 'env' && json(r.out)?.forge.user === 'dev',
        r
    );

    r = await cli(['doctor', '--json', '-p', 'dev']);
    const doc = json(r.out);
    const check = (id: string) => doc && doc.checks.find((c: any) => c.id === id);
    ok('doctor: ok overall (exit 0)', r.code === 0 && doc.ok === true, r);
    ok('doctor: Forge API level 1 → ok', check('forgeApi')?.level === 'ok', check('forgeApi'));
    ok(
        'doctor: versions from /status',
        /1\.53\.0/.test(check('reactPortal')?.message) &&
            check('globalHelpers')?.level === 'ok' &&
            /1\.7\.0/.test(check('globalHelpers')?.message),
        doc?.checks
    );
    legacy = true;
    {
        const lr = await cli(['doctor', '--json', '-p', 'dev']);
        const ld = json(lr.out);
        const lc = (id: string) => ld && ld.checks.find((c: any) => c.id === id);
        ok(
            'doctor: pre-handshake instance → level unknown and versions are warnings, still exit 0',
            lr.code === 0 &&
                lc('forgeApi')?.level === 'warn' &&
                lc('reactPortal')?.level === 'warn' &&
                lc('globalHelpers')?.level === 'warn',
            ld?.checks
        );
    }
    legacy = false;
    ok(
        'doctor: env key store readable',
        check('store')?.level === 'ok' && /env key/.test(check('store').message),
        check('store')
    );

    killSwitch = false;
    r = await cli(['doctor', '--json', '-p', 'dev']);
    ok(
        'doctor: kill switch off → exit 4',
        r.code === 4 && json(r.out)?.checks.some((c: any) => c.id === 'killswitch'),
        r
    );
    killSwitch = true;

    r = await cli(['doctor', '--json', '--instance', 'http://127.0.0.1:9', '--kind', 'basic'], {
        env: { RP_USER: 'x', RP_PASSWORD: 'y' },
    });
    ok('doctor: unreachable instance → exit 5', r.code === 5, r);

    r = await cli(['doctor', '--json'], { env: { RPFORGE_ENCRYPTION_KEY: randomBytes(32).toString('base64') } });
    ok(
        'doctor: wrong store key → fail, exit 3, the file kept',
        r.code === 3 && readdirSync(HOME).includes('credentials.enc'),
        r
    );

    r = await cli(['auth', 'remove', 'ci', '--no-interactive']);
    ok('auth remove without --yes → exit 2', r.code === 2, r);
    r = await cli(['auth', 'remove', 'ci', '--yes', '--json']);
    ok('auth remove --yes; default falls back to the only profile', r.code === 0 && json(r.out)?.default === 'dev', r);

    r = await cli(['-p', 'nope', 'auth', 'status']);
    ok('unknown profile → exit 2', r.code === 2 && /No profile "nope"/.test(r.err), r);

    await reactPortalSignIn();
    await mtls();
} finally {
    server.stop(true);
    rmSync(HOME, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);

/**
 * React Portal sign-in: `auth add <url> --oauth` takes only the instance (name from the host, the built-in client,
 * no secret), checks the client with the instance, and an instance without it stops with a clear message (exit 4,
 * nothing saved). The profiles it adds are removed again.
 */
async function reactPortalSignIn(): Promise<void> {
    let r = await cli(['auth', 'add', INSTANCE, '--oauth', '--no-interactive']);
    const saved = json(readFileSync(join(HOME, 'config.json'), 'utf8')).profiles['127.0.0.1'];
    ok(
        'auth add <url> --oauth: named after the host, oauth-code with the built-in client, nothing else to give',
        r.code === 0 &&
            saved?.kind === 'oauth-code' &&
            !saved.clientId &&
            !saved.redirectUri &&
            /React Portal sign-in/.test(r.out) &&
            /next: rpforge auth login 127\.0\.0\.1/.test(r.out),
        { r, saved }
    );
    r = await cli(['auth', 'list', '--json']);
    ok(
        'auth list: the React Portal sign-in profile stores no secret',
        (json(r.out)?.profiles || []).some((x: any) => x.name === '127.0.0.1' && x.secrets.length === 0),
        r
    );
    r = await cli(['auth', 'add', 'rp-own', '--instance', INSTANCE, '--oauth', '--client-id', 'acme', '--no-verify']);
    ok(
        'auth add --oauth --client-id: a client of your own overrides the built-in one',
        r.code === 0 && json(readFileSync(join(HOME, 'config.json'), 'utf8')).profiles['rp-own']?.clientId === 'acme',
        r
    );
    r = await cli(['auth', 'add', 'rp-x', '--instance', INSTANCE, '--oauth', '--kind', 'basic']);
    ok('auth add --oauth with another --kind → exit 2', r.code === 2 && /--oauth/.test(r.err), r);
    hasClient = false;
    try {
        r = await cli(['auth', 'add', 'rp-old', '--instance', INSTANCE, '--oauth', '--no-interactive']);
        ok(
            'auth add --oauth on an instance without the client → exit 4, a clear message, nothing saved',
            r.code === 4 &&
                /doesn't have React Portal's sign-in client/.test(r.err) &&
                /custom OAuth client or basic auth/.test(r.err) &&
                !json(readFileSync(join(HOME, 'config.json'), 'utf8')).profiles['rp-old'],
            r
        );
    } finally {
        hasClient = true;
    }
    for (const n of ['127.0.0.1', 'rp-own']) await cli(['auth', 'remove', n, '--yes']);
}

/** A client certificate through the transport: Bun's fetch `tls` from source, undici's Agent on Node (--dist). */
async function mtls(): Promise<void> {
    const { spawnSync } = await import('node:child_process');
    const { writeFileSync } = await import('node:fs');
    const dir = mkdtempSync(join(tmpdir(), 'rpforge-mtls-'));
    const ssl = (args: string[]) => spawnSync('openssl', args, { cwd: dir, encoding: 'utf8' });
    try {
        if (ssl(['version']).status !== 0) return console.log('SKIP  mtls: openssl not on PATH');
        writeFileSync(join(dir, 'san.cnf'), 'subjectAltName=DNS:localhost,IP:127.0.0.1\n');
        const steps = [
            [
                'req',
                '-x509',
                '-newkey',
                'rsa:2048',
                '-nodes',
                '-keyout',
                'ca.key',
                '-out',
                'ca.pem',
                '-days',
                '2',
                '-subj',
                '/CN=rpforge test CA',
            ],
            ['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'srv.key', '-out', 'srv.csr', '-subj', '/CN=localhost'],
            [
                'x509',
                '-req',
                '-in',
                'srv.csr',
                '-CA',
                'ca.pem',
                '-CAkey',
                'ca.key',
                '-CAcreateserial',
                '-out',
                'srv.pem',
                '-days',
                '2',
                '-extfile',
                'san.cnf',
            ],
            ['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'cli.key', '-out', 'cli.csr', '-subj', '/CN=dev'],
            [
                'x509',
                '-req',
                '-in',
                'cli.csr',
                '-CA',
                'ca.pem',
                '-CAkey',
                'ca.key',
                '-CAcreateserial',
                '-out',
                'cli.pem',
                '-days',
                '2',
            ],
        ];
        for (const s of steps) if (ssl(s).status !== 0) return console.log(`SKIP  mtls: openssl ${s[0]} failed`);
        const f = (n: string) => readFileSync(join(dir, n), 'utf8');
        const tlsServer = Bun.serve({
            hostname: '127.0.0.1',
            port: 0,
            tls: {
                cert: f('srv.pem'),
                key: f('srv.key'),
                ca: f('ca.pem'),
                requestCert: true,
                rejectUnauthorized: true,
            } as any,
            fetch: () =>
                Response.json({
                    result: { data: { enabled: true, user: 'cert-user', capabilities: { author: true } } },
                }),
        });
        try {
            const base = `https://localhost:${tlsServer.port}`;
            const env = {
                RP_INSTANCE: base,
                FORGE_AUTH: 'mtls',
                RP_CLIENT_CERT: join(dir, 'cli.pem'),
                RP_CLIENT_KEY: join(dir, 'cli.key'),
                RP_CA_CERT: join(dir, 'ca.pem'),
            };
            let r = await cli(['auth', 'status', '--json'], { env });
            ok(
                `mtls (${DIST ? 'Node, undici' : 'Bun'}): client certificate accepted`,
                r.code === 0 && json(r.out)?.forge?.user === 'cert-user',
                r
            );
            r = await cli(['auth', 'status', '--json'], {
                env: { ...env, RP_CLIENT_CERT: '', RP_CLIENT_KEY: '', FORGE_AUTH: 'bearer', RP_TOKEN: 'x' },
            });
            ok(`mtls (${DIST ? 'Node' : 'Bun'}): without the certificate the handshake fails`, r.code !== 0, r);
        } finally {
            tlsServer.stop(true);
        }
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}
