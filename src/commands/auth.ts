import { readFileSync } from 'node:fs';
import * as p from '@clack/prompts';
import type { Command } from 'commander';
import { AUTH_KINDS, buildConfig, configProblem, readEnvFile, type AuthMode } from '@quixomatic/forge-core/config.ts';
import { ForgeClient } from '@quixomatic/forge-core/client.ts';
import { OAuthProvider, describeAuth, loadToken, saveToken, tokenStoreLabel } from '@quixomatic/forge-core/auth.ts';
import { loginWithCode, revoke } from '@quixomatic/forge-core/login.ts';
import {
    CredentialStore,
    memoryTokenStore,
    SECRET_FIELDS,
    type SecretField,
    type Secrets,
} from '@quixomatic/forge-core/profiles/store.ts';
import {
    isAuthKind,
    KIND_SECRETS,
    normalizeInstance,
    PROFILE_NAME,
    profileSettings,
    profileTokenKey,
    readProfiles,
    SECRET_SETTINGS,
    writeProfiles,
    type Profile,
} from '@quixomatic/forge-core/profiles/profiles.ts';
import { CliError, EXIT, usage } from '../out.ts';
import { loginCommand, resolveFor, type Ctx } from '../context.ts';
import { VERSION } from '../version.ts';

/**
 * `rpforge auth add|list|use|remove|login|logout|status` (.plans/rp-cli.md §3.1). Secrets come only from
 * `--<secret>-stdin`, `--<secret>-env NAME`, `--from-env-file`, or a hidden prompt: never from a plain flag value
 * that shell history would keep. Nothing printed contains a secret.
 */

const kebab = (s: string) => s.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase());

/** Prompt answers or a cancel. */
export function answered<T>(v: T): Exclude<T, symbol> {
    if (p.isCancel(v)) {
        p.cancel('Cancelled.');
        throw new CliError(EXIT.usage, 'cancelled', 'Cancelled');
    }
    return v as Exclude<T, symbol>;
}

let stdinUsed = false;
function readStdin(flag: string): string {
    if (stdinUsed) throw usage(`Only one --*-stdin flag per run (${flag})`);
    stdinUsed = true;
    if (process.stdin.isTTY)
        throw usage(`${flag}: pipe the value in (e.g. from a secret manager), or use a hidden prompt`);
    return readFileSync(0, 'utf8').replace(/\r?\n$/, '');
}

const KIND_LABEL: Record<AuthMode, string> = {
    basic: 'basic: user + password on every request',
    'oauth-password': 'oauth-password: OAuth password grant through your Application Registry client',
    'oauth-client': 'oauth-client: client credentials (runs as the client’s OAuth Application User)',
    'oauth-code': 'oauth-code: browser sign-in with PKCE (React Portal’s "Forge MCP" client by default)',
    bearer: 'bearer: an access token you got elsewhere (not refreshed)',
    apikey: 'apikey: an inbound REST API key',
    mtls: 'mtls: a client certificate mapped to a user',
    session: 'session: a signed-in browser tab’s cookie + g_ck (tests)',
};

const SECRET_LABEL: Record<SecretField, string> = {
    password: 'Password',
    clientSecret: 'OAuth client secret',
    token: 'Access token',
    apiKey: 'API key',
    keyPassphrase: 'Client key passphrase',
    cookie: 'Cookie header',
    userToken: 'g_ck (X-UserToken)',
};

/** Profile data for output: no secrets, only which secret fields are stored. */
function publicProfile(name: string, pr: Profile, isDefault: boolean, secretNames: string[] | null) {
    return {
        name,
        default: isDefault,
        instance: pr.instance,
        kind: pr.kind,
        user: pr.user || undefined,
        clientId: pr.clientId || undefined,
        cert: pr.cert || undefined,
        dir: pr.dir || undefined,
        secrets: secretNames === null ? '(store not readable)' : secretNames,
        verifiedAt: pr.verifiedAt || undefined,
        verifiedAs: pr.verifiedAs || undefined,
    };
}

function tokenState(c: ReturnType<typeof buildConfig>): string {
    if (!c.auth.startsWith('oauth-')) return '-';
    try {
        const t = loadToken(c);
        if (!t) return 'none';
        if (t.expiresAt < Date.now()) return t.refreshToken ? 'expired (refreshable)' : 'expired';
        return `valid until ${new Date(t.expiresAt).toISOString().slice(0, 16).replace('T', ' ')}${t.refreshToken ? ' + refresh' : ''}`;
    } catch {
        return '?';
    }
}

/* ---------------- add ---------------- */

interface AddOptions {
    instance?: string;
    kind?: string;
    user?: string;
    clientId?: string;
    scope?: string;
    redirectUri?: string;
    apiKeyHeader?: string;
    cert?: string;
    key?: string;
    ca?: string;
    workspaceDir?: string;
    fromEnvFile?: string;
    default?: boolean;
    verify?: boolean;
    force?: boolean;
    [k: string]: unknown;
}

async function add(ctx: Ctx, nameArg: string | undefined, o: AddOptions): Promise<void> {
    const out = ctx.out;
    const profiles = readProfiles();
    const fileEnv = o.fromEnvFile ? readEnvFile(o.fromEnvFile) : {};
    if (o.fromEnvFile && !Object.keys(fileEnv).length) throw usage(`${o.fromEnvFile}: no settings found`);
    const fromFile = (n: string) => fileEnv[n] || '';
    if (ctx.interactive) p.intro('rpforge auth add');

    let name = nameArg || '';
    if (!name && ctx.interactive)
        name = answered(
            await p.text({
                message: 'Profile name',
                placeholder: 'dev',
                validate: (v) => (PROFILE_NAME.test(String(v || '')) ? undefined : 'Letters, digits, . _ -'),
            })
        );
    if (!name) throw usage('missing: <name>; see rpforge auth add --help');
    if (!PROFILE_NAME.test(name)) throw usage(`Profile name "${name}": letters, digits, . _ - (up to 64)`);
    if (profiles.profiles[name] && !o.force) {
        if (!ctx.interactive) throw usage(`Profile "${name}" exists: pass --force to replace it`);
        if (!answered(await p.confirm({ message: `Profile "${name}" exists. Replace it?`, initialValue: false })))
            throw new CliError(EXIT.failed, 'cancelled', 'Not replaced');
    }

    let instance = normalizeInstance(o.instance || ctx.opts.instance || fromFile('RP_INSTANCE'));
    if (!instance && ctx.interactive)
        instance = normalizeInstance(
            answered(
                await p.text({
                    message: 'Instance (name or URL)',
                    placeholder: 'dev12345 or https://dev12345.service-now.com',
                    validate: (v) => (String(v || '').trim() ? undefined : 'Required'),
                })
            )
        );
    if (!instance) throw usage('missing: --instance');

    let kind = (o.kind || ctx.opts.kind || fromFile('FORGE_AUTH') || '').toLowerCase();
    if (!kind && o.fromEnvFile)
        kind = fromFile('RP_TOKEN')
            ? 'bearer'
            : fromFile('RP_COOKIE')
              ? 'session'
              : fromFile('RP_API_KEY')
                ? 'apikey'
                : 'basic';
    if (!kind && ctx.interactive)
        kind = answered(
            await p.select({
                message: 'How do you sign in?',
                options: AUTH_KINDS.map((k) => ({ value: k, label: KIND_LABEL[k] })),
                initialValue: 'oauth-code',
            })
        ) as string;
    if (!kind) throw usage(`missing: --kind (${AUTH_KINDS.join(', ')})`);
    if (!isAuthKind(kind)) throw usage(`--kind ${kind}: one of ${AUTH_KINDS.join(', ')}`);

    const pr: Profile = { instance, kind };
    const field = (k: keyof Profile, flag: string | undefined, env: string) => {
        const v = flag || fromFile(env);
        if (v) (pr as any)[k] = v;
    };
    field('user', o.user, 'RP_USER');
    field('clientId', o.clientId, 'RP_OAUTH_CLIENT_ID');
    field('scope', o.scope, 'RP_OAUTH_SCOPE');
    field('redirectUri', o.redirectUri, 'RP_OAUTH_REDIRECT_URI');
    field('apiKeyHeader', o.apiKeyHeader, 'RP_API_KEY_HEADER');
    field('cert', o.cert, 'RP_CLIENT_CERT');
    field('key', o.key, 'RP_CLIENT_KEY');
    field('ca', o.ca, 'RP_CA_CERT');
    if (o.workspaceDir) pr.dir = o.workspaceDir;
    const needsUser = kind === 'basic' || kind === 'oauth-password';
    if (needsUser && !pr.user && ctx.interactive)
        pr.user = answered(
            await p.text({ message: 'User name', validate: (v) => (String(v || '').trim() ? undefined : 'Required') })
        );
    const needsClient = kind === 'oauth-password' || kind === 'oauth-client';
    if (needsClient && !pr.clientId && ctx.interactive)
        pr.clientId = answered(await p.text({ message: 'OAuth client ID (Application Registry)' }));
    if (kind === 'mtls' && (!pr.cert || !pr.key) && ctx.interactive) {
        pr.cert = answered(await p.text({ message: 'Client certificate (PEM file path)' }));
        pr.key = answered(await p.text({ message: 'Client key (PEM file path)' }));
    }

    // Secrets: --x-stdin, --x-env NAME, the env file, else a hidden prompt for the required ones.
    const secrets: Secrets = {};
    for (const f of SECRET_FIELDS) {
        const flag = kebab(f);
        if (o[`${f}Stdin`]) secrets[f] = readStdin(`--${flag}-stdin`);
        else if (typeof o[`${f}Env`] === 'string') {
            const v = process.env[o[`${f}Env`] as string] || '';
            if (!v) throw usage(`--${flag}-env ${o[`${f}Env`]}: that variable is empty or unset`);
            secrets[f] = v;
        } else if (fromFile(SECRET_SETTINGS[f])) secrets[f] = fromFile(SECRET_SETTINGS[f]);
    }
    const want = KIND_SECRETS[kind];
    const relevant = new Set<SecretField>(want.required.concat(want.optional, pr.key ? ['keyPassphrase'] : []));
    for (const f of SECRET_FIELDS) if (!relevant.has(f)) delete secrets[f];
    for (const f of want.required) {
        if (secrets[f]) continue;
        if (!ctx.interactive)
            throw usage(
                `missing: the ${SECRET_LABEL[f].toLowerCase()} (--${kebab(f)}-stdin or --${kebab(f)}-env NAME)`
            );
        secrets[f] = answered(
            await p.password({ message: SECRET_LABEL[f], validate: (v) => (String(v || '') ? undefined : 'Required') })
        );
    }

    // Check the settings, then (unless --no-verify) ask the instance who we are.
    const config = buildConfig(profileSettings(pr, secrets, {}, {}), {
        tokens: memoryTokenStore(),
        clientVersion: `rpforge/${VERSION}`,
        loginCommand: loginCommand(name),
    });
    const problem = configProblem(config);
    if (problem) throw usage(problem);
    let verified: any = null;
    if (o.verify !== false && kind !== 'oauth-code') {
        const s = ctx.interactive ? p.spinner() : null;
        s?.start(`Checking ${instance}`);
        try {
            verified = await new ForgeClient(config).get('/status');
            s?.stop(
                verified.enabled ? `Forge runs as ${verified.user}` : 'Signed in; Forge is disabled on this instance'
            );
        } catch (e) {
            s?.stop('Check failed');
            if (!ctx.interactive) throw e;
            p.log.error(String((e as Error).message));
            if (!answered(await p.confirm({ message: 'Save the profile anyway?', initialValue: false })))
                throw new CliError(EXIT.failed, 'cancelled', 'Not saved');
        }
    }
    if (verified && verified.enabled) {
        pr.verifiedAt = new Date().toISOString();
        pr.verifiedAs = verified.user;
    }

    const store = new CredentialStore();
    const old = profiles.profiles[name];
    if (Object.keys(secrets).length || (old && store.exists())) store.setSecrets(name, secrets);
    profiles.profiles[name] = pr;
    if (o.default || !profiles.default || !profiles.profiles[profiles.default]) profiles.default = name;
    writeProfiles(profiles);

    const summary = publicProfile(name, pr, profiles.default === name, Object.keys(secrets));
    if (ctx.interactive)
        p.outro(
            `Saved profile ${name} (${describeAuth(config)})${profiles.default === name ? ', the default' : ''}.` +
                (kind === 'oauth-code' ? ` Sign in with: rpforge auth login ${name}` : '')
        );
    else {
        ctx.out.line(
            `saved profile ${name}: ${instance}, ${describeAuth(config)}${profiles.default === name ? ' (default)' : ''}`
        );
        if (verified)
            ctx.out.line(verified.enabled ? `Forge runs as ${verified.user}` : 'Forge is disabled on this instance');
        if (kind === 'oauth-code') ctx.out.line(`next: rpforge auth login ${name}`);
    }
    out.result('auth add', { profile: summary, forge: verified });
}

/* ---------------- list / use / remove ---------------- */

function list(ctx: Ctx): void {
    const profiles = readProfiles();
    const store = new CredentialStore();
    let content: ReturnType<CredentialStore['read']> | null = null;
    try {
        content = store.read();
    } catch {
        content = null;
    }
    const rows = Object.entries(profiles.profiles).map(([name, pr]) => {
        const secrets = content ? Object.keys(content.secrets[name] || {}) : null;
        const c = buildConfig(profileSettings(pr, {}, {}, {}), {
            tokens: content
                ? { where: store.file, load: (k) => content!.tokens[k] || null, save: () => {} }
                : memoryTokenStore(),
        });
        return { ...publicProfile(name, pr, profiles.default === name, secrets), token: content ? tokenState(c) : '?' };
    });
    if (ctx.opts.json) return ctx.out.result('auth list', { default: profiles.default, profiles: rows });
    if (!rows.length) return ctx.out.line('No profiles. Add one: rpforge auth add');
    const c = ctx.out.c;
    for (const r of rows) {
        const who = r.user || (r.clientId ? `client ${String(r.clientId).slice(0, 8)}…` : '');
        ctx.out.line(
            `${r.default ? c.green('*') : ' '} ${c.bold(r.name)}  ${r.instance}  ${r.kind}${who ? '  ' + who : ''}` +
                `${r.token !== '-' ? '  token: ' + r.token : ''}${r.verifiedAt ? c.dim('  verified ' + r.verifiedAt.slice(0, 10)) : ''}`
        );
    }
    if (!content && store.exists())
        ctx.out.info(c.yellow('The credential store could not be read: run rpforge doctor'));
}

function use(ctx: Ctx, name: string): void {
    const profiles = readProfiles();
    if (!profiles.profiles[name])
        throw usage(`No profile "${name}" (profiles: ${Object.keys(profiles.profiles).join(', ') || 'none'})`);
    profiles.default = name;
    writeProfiles(profiles);
    ctx.out.line(`default profile: ${name}`);
    ctx.out.result('auth use', { default: name });
}

async function remove(ctx: Ctx, name: string): Promise<void> {
    const profiles = readProfiles();
    const pr = profiles.profiles[name];
    if (!pr) throw usage(`No profile "${name}"`);
    if (!ctx.opts.yes) {
        if (!ctx.interactive) throw usage(`Removing profile "${name}" needs --yes`);
        if (
            !answered(
                await p.confirm({
                    message: `Remove profile ${name} (${pr.instance}) and its secrets?`,
                    initialValue: false,
                })
            )
        )
            throw new CliError(EXIT.failed, 'cancelled', 'Not removed');
    }
    const store = new CredentialStore();
    let revoked = false;
    if (pr.kind.startsWith('oauth-') && store.exists()) {
        try {
            const r = resolveFor(ctx, name, true);
            const t = loadToken(r.config);
            if (t) {
                await revoke(r.config, t.refreshToken || t.accessToken);
                revoked = true;
            }
        } catch {
            // Best effort: the profile is removed either way.
        }
    }
    // Tokens are shared by identity: keep them when another profile signs in the same way.
    const key = profileTokenKey(pr);
    const shared = Object.entries(profiles.profiles).some(([n, o]) => n !== name && profileTokenKey(o) === key);
    store.removeProfile(name, shared ? [] : [key]);
    delete profiles.profiles[name];
    if (profiles.default === name) {
        const rest = Object.keys(profiles.profiles);
        profiles.default = rest.length === 1 ? rest[0] : '';
    }
    writeProfiles(profiles);
    ctx.out.line(`removed profile ${name}${revoked ? ' (token revoked)' : ''}`);
    ctx.out.result('auth remove', { removed: name, revoked, default: profiles.default });
}

/* ---------------- login / logout / status ---------------- */

async function login(ctx: Ctx, name: string | undefined, o: { browser?: boolean; paste?: boolean }): Promise<void> {
    const r = resolveFor(ctx, name);
    const c = r.config;
    const oauth = c.auth.startsWith('oauth-');
    if (c.auth === 'oauth-code') {
        if (!ctx.interactive && o.browser !== false && !process.stdout.isTTY)
            ctx.out.info('Opening the browser for sign-in (use --no-browser to only print the URL)…');
        await loginWithCode(c, {
            browser: o.browser !== false,
            paste: !!o.paste,
            appName: 'rpforge',
            log: (s) => ctx.out.info(s),
        });
    } else if (oauth) {
        saveToken(c, null);
        await new OAuthProvider(c.auth, c).valid();
    } else ctx.out.info(`${c.auth} has no sign-in step; checking the connection.`);
    const s: any = await new ForgeClient(c).get('/status');
    if (r.profile && s.enabled) {
        const profiles = readProfiles();
        const pr = profiles.profiles[r.profile];
        if (pr) {
            pr.verifiedAt = new Date().toISOString();
            pr.verifiedAs = s.user;
            writeProfiles(profiles);
        }
    }
    if (oauth) ctx.out.line(`token cached in ${tokenStoreLabel(c)}`);
    ctx.out.line(
        s.enabled ? `Forge runs as ${s.user}` : `Signed in, but Forge is disabled on this instance (${s.property})`
    );
    ctx.out.result('auth login', { profile: r.profile, instance: c.instance, kind: c.auth, forge: s });
}

async function logout(ctx: Ctx, name: string | undefined): Promise<void> {
    const r = resolveFor(ctx, name, true);
    const c = r.config;
    const t = c.auth.startsWith('oauth-') ? loadToken(c) : null;
    if (t) {
        await revoke(c, t.refreshToken || t.accessToken);
        saveToken(c, null);
        ctx.out.line('signed out: token revoked (best effort) and removed from the store');
    } else ctx.out.line(c.auth.startsWith('oauth-') ? 'nothing cached' : `${c.auth} keeps no tokens`);
    ctx.out.result('auth logout', { profile: r.profile, signedOut: !!t });
}

async function status(ctx: Ctx, name: string | undefined): Promise<void> {
    const r = resolveFor(ctx, name);
    const c = r.config;
    const token = tokenState(c);
    let forge: any = null;
    let error: unknown = null;
    try {
        forge = await new ForgeClient(c).get('/status');
    } catch (e) {
        error = e;
    }
    const data = {
        profile: r.profile || null,
        why: r.why,
        mode: r.mode,
        instance: c.instance,
        signIn: describeAuth(c),
        token: token === '-' ? undefined : token,
        forge,
    };
    if (!ctx.opts.json) {
        const k = ctx.out.c;
        ctx.out.line(`profile:  ${r.profile || '(none: ' + r.mode + ')'}  ${k.dim('(' + r.why + ')')}`);
        ctx.out.line(`instance: ${c.instance}`);
        ctx.out.line(`sign-in:  ${describeAuth(c)}${token !== '-' ? '  token: ' + token : ''}`);
        if (forge)
            ctx.out.line(
                forge.enabled
                    ? `forge:    runs as ${forge.user} (author=${forge.capabilities.author}, design=${forge.capabilities.design}, publish=${forge.capabilities.publish})`
                    : `forge:    disabled on this instance (${forge.property})`
            );
    }
    if (error) throw error;
    ctx.out.result('auth status', data);
    if (forge && !forge.enabled)
        throw new CliError(
            EXIT.incompatible,
            'forge_mcp_disabled',
            `Forge is disabled on this instance (${forge.property})`
        );
}

/* ---------------- commander wiring ---------------- */

export function registerAuth(
    program: Command,
    run: (fn: (ctx: Ctx) => Promise<void> | void) => (...a: any[]) => Promise<void>
): void {
    const auth = program.command('auth').description('Instance profiles and sign-in');

    const addCmd = auth
        .command('add [name]')
        .description('Add (or with --force replace) a profile: instance + sign-in; verifies with the instance')
        .option('--instance <url>', 'instance name or URL (dev12345 or https://…)')
        .option('--kind <kind>', `sign-in kind: ${AUTH_KINDS.join(', ')}`)
        .option('--user <name>', 'user (basic, oauth-password)')
        .option(
            '--client-id <id>',
            'OAuth client ID (oauth-*; oauth-code defaults to React Portal’s "Forge MCP" client)'
        )
        .option('--scope <scope>', 'OAuth scope')
        .option('--redirect-uri <url>', 'oauth-code loopback redirect (default http://localhost:8765/callback)')
        .option('--api-key-header <name>', 'API key header (default x-sn-apikey)')
        .option('--cert <file>', 'client certificate PEM (mtls, or with any kind)')
        .option('--key <file>', 'client key PEM')
        .option('--ca <file>', 'private server CA PEM')
        .option('--workspace-dir <dir>', 'where `init` puts new workspaces for this profile (later phases)')
        .option('--from-env-file <file>', 'read RP_* settings (and secrets) from a .env file, e.g. forge-mcp’s')
        .option('--default', 'make it the default profile')
        .option('--no-verify', 'save without checking the instance')
        .option('--force', 'replace an existing profile of that name');
    for (const f of SECRET_FIELDS) {
        addCmd.option(`--${kebab(f)}-stdin`, `read the ${SECRET_LABEL[f].toLowerCase()} from stdin`);
        addCmd.option(
            `--${kebab(f)}-env <var>`,
            `take the ${SECRET_LABEL[f].toLowerCase()} from an environment variable`
        );
    }
    addCmd.action(run((ctx) => add(ctx, addCmd.args[0], addCmd.opts())));

    auth.command('list')
        .description('Profiles (default marked *), token state; never secrets')
        .action(run((ctx) => list(ctx)));
    const useCmd = auth.command('use <name>').description('Set the default profile');
    useCmd.action(run((ctx) => use(ctx, useCmd.args[0])));
    const rmCmd = auth
        .command('remove <name>')
        .description('Delete a profile and its secrets (revokes an OAuth token, best effort)');
    rmCmd.action(run((ctx) => remove(ctx, rmCmd.args[0])));
    const loginCmd = auth
        .command('login [name]')
        .description('oauth-code: sign in in the browser (PKCE); other OAuth kinds: get a token now; then check Forge')
        .option('--no-browser', 'print the sign-in URL instead of opening a browser')
        .option('--paste', 'no loopback server: paste the URL the browser ends on');
    loginCmd.action(run((ctx) => login(ctx, loginCmd.args[0], loginCmd.opts())));
    const logoutCmd = auth
        .command('logout [name]')
        .description('Revoke and forget cached OAuth tokens; keep the profile');
    logoutCmd.action(run((ctx) => logout(ctx, logoutCmd.args[0])));
    const statusCmd = auth
        .command('status [name]')
        .description('Which profile and why, the sign-in, token state, who Forge runs as');
    statusCmd.action(run((ctx) => status(ctx, statusCmd.args[0])));
}
