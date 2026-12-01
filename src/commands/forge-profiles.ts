import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { AUTH_KINDS, buildConfig, configProblem, type AuthMode } from '@quixomatic/rpf-core/config.ts';
import { ForgeClient } from '@quixomatic/rpf-core/client.ts';
import {
    base64url,
    describeAuth,
    loadToken,
    pkcePair,
    saveToken,
    storedFrom,
    tokenRequest,
} from '@quixomatic/rpf-core/auth.ts';
import {
    assertOAuthClient,
    authorizeUrl,
    checkOAuthClient,
    openBrowser,
    revoke,
    waitForCode,
    type OAuthClientCheck,
} from '@quixomatic/rpf-core/login.ts';
import { CredentialStore, memoryTokenStore, SECRET_FIELDS, type Secrets } from '@quixomatic/rpf-core/profiles/store.ts';
import {
    isAuthKind,
    KIND_SECRETS,
    normalizeInstance,
    PROFILE_NAME,
    profileSettings,
    profileTokenKey,
    readProfiles,
    resolveConfig,
    writeProfiles,
    type Profile,
} from '@quixomatic/rpf-core/profiles/profiles.ts';
import { loginCommand } from '#src/context.ts';
import { VERSION } from '#src/version.ts';

/**
 * Settings › Instances for `rpf forge` (design §3.3): the same profiles, credential store and sign-in code as
 * `rpf auth add / list / use / remove / login / logout / status`, without the terminal prompts. Forge's server gets
 * these functions through ForgeCore (packages/forge-app/src/server/core.ts) so there is one copy of forge-core in
 * the process. Nothing returned here contains a secret: only which secret fields are stored.
 */

/** A profile as Settings shows it (no secrets, only the names of the stored secret fields). */
export interface PublicProfile {
    name: string;
    default: boolean;
    instance: string;
    kind: AuthMode;
    user?: string;
    clientId?: string;
    scope?: string;
    redirectUri?: string;
    apiKeyHeader?: string;
    cert?: string;
    key?: string;
    ca?: string;
    /** Secret fields kept in the store, or null when the store can't be read. */
    secrets: string[] | null;
    /** OAuth token state ('none', 'valid until …', 'expired', …; '-' for kinds without tokens). */
    token: string;
    /** "basic as dana", "oauth-code (browser)" … */
    signIn: string;
    verifiedAt?: string;
    verifiedAs?: string;
}

/** The store's health: the keyring and the encrypted file (design §3.3 states). */
export interface StoreState {
    state: 'ok' | 'empty' | 'unavailable' | 'unreadable';
    file: string;
    keySource: string;
    message?: string;
}

/** The fields Settings sends to add or edit a profile. Secrets are write-only: omitted ones are kept. */
export interface ProfileInput {
    name: string;
    instance: string;
    kind: string;
    user?: string;
    clientId?: string;
    scope?: string;
    redirectUri?: string;
    apiKeyHeader?: string;
    cert?: string;
    key?: string;
    ca?: string;
    secrets?: Partial<Record<(typeof SECRET_FIELDS)[number], string>>;
    makeDefault?: boolean;
    verify?: boolean;
    /** The profile's old name when renaming an existing one. */
    replaces?: string;
}

/** A sign-in waiting for the browser (oauth-code). */
interface LoginSession {
    profile: string;
    url: string;
    redirectUri: string;
    state: string;
    verifier: string;
    stop: () => void;
    done: Promise<Record<string, any>>;
    /** Resolves the wait with a pasted code (the loopback page didn't load). */
    paste: (code: string) => void;
}

/** Opens the credential store, or explains why it can't be (keyring missing, bad env key). */
function openStore(): { store: CredentialStore | null; problem: string } {
    try {
        return { store: new CredentialStore(), problem: '' };
    } catch (e) {
        return { store: null, problem: String((e as Error).message || e) };
    }
}

/** The OAuth token state of a profile's config, as `rpf auth list` shows it. */
function tokenState(c: ReturnType<typeof buildConfig>): string {
    if (!c.auth.startsWith('oauth-')) return '-';
    try {
        const t = loadToken(c);
        if (!t) return 'none';
        if (t.expiresAt < Date.now()) return t.refreshToken ? 'expired (refreshable)' : 'expired';
        const mins = Math.round((t.expiresAt - Date.now()) / 60000);
        return `valid ${mins < 120 ? `${mins} min` : `${Math.round(mins / 60)} h`}${t.refreshToken ? ' + refresh' : ''}`;
    } catch {
        return '?';
    }
}

/** The resolved config of a named profile (its secrets and token store from the credential store). */
function configOf(name: string) {
    const r = resolveConfig({ profile: name, profiles: readProfiles() }, { clientVersion: `rpforge/${VERSION}` });
    r.config.loginCommand = loginCommand(name);
    return r.config;
}

/** Stamps a profile as verified after a successful /status. */
function markVerified(name: string, s: any): void {
    if (!s?.enabled) return;
    const profiles = readProfiles();
    const pr = profiles.profiles[name];
    if (!pr) return;
    pr.verifiedAt = new Date().toISOString();
    pr.verifiedAs = s.user;
    writeProfiles(profiles);
}

/**
 * The profiles API Forge's Settings uses.
 */
export function makeProfiles() {
    const logins = new Map<string, LoginSession>();
    return {
        kinds: [...AUTH_KINDS].filter((k) => k !== 'session'),
        /** Which secrets each kind needs or may use. */
        kindSecrets: KIND_SECRETS,

        /** Every profile, the default, and the store's state. */
        list(): { default: string; store: StoreState; profiles: PublicProfile[] } {
            const profiles = readProfiles();
            const { store, problem } = openStore();
            let content: ReturnType<CredentialStore['read']> | null = null;
            let state: StoreState = {
                state: 'unavailable',
                file: store?.file || '',
                keySource: store?.keys.source || '',
                message: problem,
            };
            if (store) {
                if (!store.exists()) state = { state: 'empty', file: store.file, keySource: store.keys.source };
                else
                    try {
                        content = store.read();
                        state = { state: 'ok', file: store.file, keySource: store.keys.source };
                    } catch (e) {
                        // Never reset a store that doesn't decrypt (rp-cli.md §3.2): say why and stop.
                        state = {
                            state: 'unreadable',
                            file: store.file,
                            keySource: store.keys.source,
                            message: String((e as Error).message || e),
                        };
                    }
            }
            const rows = Object.entries(profiles.profiles).map(([name, pr]): PublicProfile => {
                const c = buildConfig(profileSettings(pr, {}, {}, {}), {
                    tokens: content
                        ? { where: store!.file, load: (k) => content!.tokens[k] || null, save: () => {} }
                        : memoryTokenStore(),
                });
                return {
                    name,
                    default: profiles.default === name,
                    instance: pr.instance,
                    kind: pr.kind,
                    user: pr.user,
                    clientId: pr.clientId,
                    scope: pr.scope,
                    redirectUri: pr.redirectUri,
                    apiKeyHeader: pr.apiKeyHeader,
                    cert: pr.cert,
                    key: pr.key,
                    ca: pr.ca,
                    secrets: content ? Object.keys(content.secrets[name] || {}) : state.state === 'empty' ? [] : null,
                    token: content || state.state === 'empty' ? tokenState(c) : '?',
                    signIn: describeAuth(c),
                    verifiedAt: pr.verifiedAt,
                    verifiedAs: pr.verifiedAs,
                };
            });
            return { default: profiles.default, store: state, profiles: rows };
        },

        /**
         * Adds or edits a profile (`rpf auth add --force`). Secrets not sent are kept; an empty string removes one.
         * @returns the instance's /status when verified (null for oauth-code, which signs in separately)
         * @throws with the configuration problem, or the instance's error when verification fails
         */
        async save(o: ProfileInput): Promise<{ profile: string; forge: Record<string, any> | null }> {
            if (!PROFILE_NAME.test(o.name)) throw new Error('Profile name: letters, digits, . _ - (up to 64)');
            if (!isAuthKind(o.kind) || o.kind === 'session') throw new Error(`Unknown sign-in kind ${o.kind}`);
            const instance = normalizeInstance(o.instance);
            if (!instance) throw new Error('Instance: a name (dev12345) or URL');
            for (const f of ['cert', 'key', 'ca'] as const)
                if (o[f] && !existsSync(o[f]!)) throw new Error(`${f}: no file at ${o[f]}`);
            const profiles = readProfiles();
            const oldName = o.replaces && profiles.profiles[o.replaces] ? o.replaces : o.name;
            if (oldName !== o.name && profiles.profiles[o.name]) throw new Error(`A profile named ${o.name} exists`);
            const pr: Profile = { instance, kind: o.kind };
            for (const k of ['user', 'clientId', 'scope', 'redirectUri', 'apiKeyHeader', 'cert', 'key', 'ca'] as const)
                if (o[k]?.trim()) (pr as any)[k] = o[k]!.trim();
            const { store, problem } = openStore();
            const kept: Secrets = store && store.exists() && profiles.profiles[oldName] ? store.secrets(oldName) : {};
            const secrets: Secrets = { ...kept };
            for (const [k, v] of Object.entries(o.secrets || {})) {
                if (v === '') delete (secrets as any)[k];
                else if (typeof v === 'string') (secrets as any)[k] = v;
            }
            const want = KIND_SECRETS[o.kind];
            const relevant = new Set<string>([
                ...want.required,
                ...want.optional,
                ...(pr.key ? ['keyPassphrase'] : []),
            ]);
            for (const k of Object.keys(secrets)) if (!relevant.has(k)) delete (secrets as any)[k];
            for (const f of want.required) if (!secrets[f]) throw new Error(`Missing: ${f}`);
            if (Object.keys(secrets).length && !store) throw new Error(`Secrets can't be saved: ${problem}`);
            const config = buildConfig(profileSettings(pr, secrets, {}, {}), {
                tokens: memoryTokenStore(),
                clientVersion: `rpforge/${VERSION}`,
                loginCommand: loginCommand(o.name),
            });
            const why = configProblem(config);
            if (why) throw new Error(why);
            let forge: Record<string, any> | null = null;
            // A browser profile can't be verified before its sign-in, but its client can: an instance without
            // React Portal's client is refused here, before anything is saved.
            if (o.verify !== false && o.kind === 'oauth-code') await assertOAuthClient(config);
            if (o.verify !== false && o.kind !== 'oauth-code') {
                forge = await new ForgeClient(config).get('/status');
                if (forge?.enabled) {
                    pr.verifiedAt = new Date().toISOString();
                    pr.verifiedAs = forge.user;
                }
            }
            if (store && (Object.keys(secrets).length || store.exists())) {
                if (oldName !== o.name) store.removeProfile(oldName);
                store.setSecrets(o.name, secrets);
            }
            if (oldName !== o.name) delete profiles.profiles[oldName];
            profiles.profiles[o.name] = pr;
            if (
                o.makeDefault ||
                !profiles.default ||
                !profiles.profiles[profiles.default] ||
                profiles.default === oldName
            )
                profiles.default = o.name;
            writeProfiles(profiles);
            return { profile: o.name, forge };
        },

        /**
         * Asks an instance whether it has the browser sign-in's client, before anything is saved: Settings checks
         * React Portal sign-in this way and offers the custom client or a password when the instance has none.
         * @param o the instance and, for a client of your own, its id and redirect
         * @returns ok / missing_client / bad_redirect / unknown, with the message to show
         */
        async checkOAuthClient(o: {
            instance: string;
            clientId?: string;
            redirectUri?: string;
        }): Promise<OAuthClientCheck> {
            const instance = normalizeInstance(o.instance);
            if (!instance) throw new Error('Instance: a name (dev12345) or URL');
            const pr: Profile = { instance, kind: 'oauth-code' };
            if (o.clientId?.trim()) pr.clientId = o.clientId.trim();
            if (o.redirectUri?.trim()) pr.redirectUri = o.redirectUri.trim();
            return checkOAuthClient(buildConfig(profileSettings(pr, {}, {}, {}), { tokens: memoryTokenStore() }));
        },

        /** Makes a profile the default (`rpf auth use`). */
        setDefault(name: string): void {
            const profiles = readProfiles();
            if (!profiles.profiles[name]) throw new Error(`No profile ${name}`);
            profiles.default = name;
            writeProfiles(profiles);
        },

        /** Removes a profile and its secrets, revoking its OAuth token first (best effort), as `rpf auth remove`. */
        async remove(name: string): Promise<{ revoked: boolean }> {
            const profiles = readProfiles();
            const pr = profiles.profiles[name];
            if (!pr) throw new Error(`No profile ${name}`);
            const { store } = openStore();
            let revoked = false;
            if (pr.kind.startsWith('oauth-') && store?.exists()) {
                try {
                    const c = configOf(name);
                    const t = loadToken(c);
                    if (t) {
                        await revoke(c, t.refreshToken || t.accessToken);
                        revoked = true;
                    }
                } catch {
                    // Best effort: the profile is removed either way.
                }
            }
            // Tokens are shared by identity: keep them when another profile signs in the same way.
            const key = profileTokenKey(pr);
            const shared = Object.entries(profiles.profiles).some(([n, x]) => n !== name && profileTokenKey(x) === key);
            store?.removeProfile(name, shared ? [] : [key]);
            delete profiles.profiles[name];
            if (profiles.default === name) {
                const rest = Object.keys(profiles.profiles);
                profiles.default = rest.length === 1 ? rest[0]! : '';
            }
            writeProfiles(profiles);
            return { revoked };
        },

        /** `rpf auth status`: the instance's /status for a profile (Verify), stamping it verified. */
        async verify(name: string): Promise<Record<string, any>> {
            const s: any = await new ForgeClient(configOf(name)).get('/status');
            markVerified(name, s);
            return s;
        },

        /** `rpf auth logout`: revokes and drops the profile's cached OAuth token. */
        async logout(name: string): Promise<{ signedOut: boolean }> {
            const c = configOf(name);
            const t = c.auth.startsWith('oauth-') ? loadToken(c) : null;
            if (!t) return { signedOut: false };
            await revoke(c, t.refreshToken || t.accessToken).catch(() => {});
            saveToken(c, null);
            return { signedOut: true };
        },

        /**
         * Starts a browser sign-in (oauth-code: PKCE with the loopback redirect, design §3.3). Other OAuth kinds fetch
         * a token directly; kinds without a sign-in step just verify.
         * @returns a login id and the sign-in URL ("Copy sign-in link"); the result arrives through `loginWait`
         */
        async loginStart(name: string, opts: { openBrowser?: boolean } = {}): Promise<{ id: string; url: string }> {
            const c = configOf(name);
            const id = base64url(randomBytes(12));
            if (c.auth !== 'oauth-code') {
                const done = (async () => {
                    if (c.auth.startsWith('oauth-')) {
                        saveToken(c, null);
                        await new ForgeClient(c).auth.headers();
                    }
                    const s: any = await new ForgeClient(c).get('/status');
                    markVerified(name, s);
                    return s;
                })();
                done.catch(() => {});
                logins.set(id, {
                    profile: name,
                    url: '',
                    redirectUri: '',
                    state: '',
                    verifier: '',
                    stop: () => {},
                    done,
                    paste: () => {},
                });
                return { id, url: '' };
            }
            // Before the port and the browser: an instance without the client fails here, with what to use instead.
            await assertOAuthClient(c);
            const { verifier, challenge } = pkcePair();
            const state = base64url(randomBytes(24));
            const url = authorizeUrl(c, state, challenge);
            const wait = waitForCode(c.oauth.redirectUri, state, 300000, 'rpf forge');
            let pasted: (code: string) => void = () => {};
            const pastedCode = new Promise<string>((r) => (pasted = r));
            await wait.ready;
            const done = (async () => {
                const code = await Promise.race([wait.done, pastedCode]);
                wait.stop();
                if (!code) throw new Error('No authorization code came back');
                const t = await tokenRequest(c, {
                    grant_type: 'authorization_code',
                    code,
                    redirect_uri: c.oauth.redirectUri,
                    code_verifier: verifier,
                });
                saveToken(c, storedFrom(c, t));
                const s: any = await new ForgeClient(c).get('/status');
                markVerified(name, s);
                return s;
            })();
            done.catch(() => {});
            logins.set(id, {
                profile: name,
                url,
                redirectUri: c.oauth.redirectUri,
                state,
                verifier,
                stop: wait.stop,
                done,
                paste: (v: string) => {
                    // The address the browser ended on (its state must match), or the bare code.
                    if (/^https?:\/\//.test(v)) {
                        const u = new URL(v);
                        if (u.searchParams.get('state') && u.searchParams.get('state') !== state)
                            throw new Error('That address is from another sign-in (state mismatch)');
                        pasted(u.searchParams.get('code') || '');
                    } else pasted(v.trim());
                },
            });
            if (opts.openBrowser !== false) openBrowser(url);
            return { id, url };
        },

        /** Waits for a sign-in started with loginStart; resolves with /status. */
        async loginWait(id: string): Promise<Record<string, any>> {
            const s = logins.get(id);
            if (!s) throw new Error('That sign-in is no longer running');
            try {
                return await s.done;
            } finally {
                logins.delete(id);
            }
        },

        /** Finishes a waiting sign-in with the pasted redirect address or code. */
        loginPaste(id: string, value: string): void {
            const s = logins.get(id);
            if (!s) throw new Error('That sign-in is no longer running');
            s.paste(value);
        },

        /** Cancels a waiting sign-in (stops the loopback listener). */
        loginCancel(id: string): void {
            const s = logins.get(id);
            if (!s) return;
            s.stop();
            s.paste('');
            logins.delete(id);
        },
    };
}

export type ForgeProfiles = ReturnType<typeof makeProfiles>;
