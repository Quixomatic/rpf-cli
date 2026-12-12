import * as p from '@clack/prompts';
import type { ForgeClient } from '@quixomatic/rpf-core/client.ts';
import {
    ambiguousMessage,
    appHint,
    appKind,
    appLabel,
    findApp,
    isGlobalKind,
    namespaceProblemFor,
    offerableSets,
    setRefusal,
    suggestNamespace,
    withKind,
    type AppKind,
} from '@quixomatic/rpf-core/apps.ts';
import { usage } from '#src/out.ts';
import type { Ctx } from '#src/context.ts';
import { answered } from './auth.ts';

/**
 * The owning-application questions `rpforge init` and `rpforge init --component` share: the application (by id, shown
 * with its display label and kind badge, never a bare `global`), its update sets (Default sets left out for global
 * applications and plain Global), and the component namespace (asked for both Global kinds).
 */

/** An application row of `/apps?list=authoring`, with kind and label filled in. */
export type AppRow = Record<string, any> & { id: string; scope: string; name: string; kind: AppKind; label: string };

/**
 * The applications the user may author in, with kind and label (derived for older instances). React Portal itself is
 * left out when `withReactPortal` is false.
 * @param rows the `apps` of `/apps?list=authoring`
 * @param withReactPortal keep React Portal's own row
 * @returns the rows, sorted by label
 */
export function authoringApps(rows: any[], withReactPortal = true): AppRow[] {
    return (rows || [])
        .map((x) => withKind(x) as AppRow)
        .filter((x) => withReactPortal || x.kind !== 'react-portal')
        .sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * Why an application asked for isn't in the list: reads `/apps?list=authoring&all=true`, where a kind an admin turned
 * off is listed with `allowed: false` and the reason. Older instances ignore `all`: then there is no reason.
 * @param client the profile's client
 * @param ref what was asked for
 * @returns the reason, or ''
 */
async function refusedReason(client: ForgeClient, ref: string): Promise<string> {
    try {
        const all: any = await client.get('/apps', { list: 'authoring', all: 'true' });
        const hit = findApp(authoringApps(all.apps || []), ref);
        return hit.app && hit.app.allowed === false ? String(hit.app.reason || 'not allowed on this instance') : '';
    } catch {
        return '';
    }
}

/**
 * The application `--app` names (sys_id, `global` for plain Global, or a scope name exactly one app holds), or the
 * user's pick from a list. A shared scope name is a usage error listing the candidates by id and label.
 * @param client the profile's client (to explain a refused kind)
 * @param apps the authoring rows (authoringApps)
 * @param ref the `--app` value ('' = ask)
 * @param o the prompt's question and the hint of React Portal's own row
 * @returns the application row
 */
export async function pickApp(
    client: ForgeClient,
    apps: AppRow[],
    ref: string,
    o: { message: string; reactPortalHint?: string }
): Promise<AppRow> {
    if (!ref) {
        const current = apps.find((x) => x.current && x.kind !== 'react-portal');
        ref = answered(
            await p.autocomplete({
                message: o.message,
                options: apps.map((x) => ({
                    value: x.id,
                    label: x.label,
                    hint: [
                        x.kind === 'react-portal' && o.reactPortalHint ? o.reactPortalHint : appHint(x),
                        x.current ? 'current' : '',
                    ]
                        .filter(Boolean)
                        .join(', '),
                })),
                initialValue: current ? current.id : undefined,
                maxItems: 12,
            })
        ) as string;
    }
    const hit = findApp(apps, ref);
    if (hit.ambiguous) throw usage(`--app ${ambiguousMessage(ref, hit.ambiguous)}`, { candidates: hit.ambiguous });
    if (!hit.app) {
        const why = await refusedReason(client, ref);
        throw usage(
            `--app ${ref}: ${why || 'not an application you can author in on this instance'} (${apps
                .map((x) => `${x.label}: ${x.kind === 'scoped' || x.kind === 'react-portal' ? x.scope : x.id}`)
                .join(', ')})`
        );
    }
    return hit.app;
}

/**
 * The update sets a picker offers for the app, and the one to pre-select (the user's remembered set, else React
 * Portal's or a scoped app's Default; never a Default for both Global kinds, which have no pre-selection otherwise).
 * @param sets the app's in-progress sets (`/update-sets?app=`)
 * @param app the application row
 * @returns the offered sets and the initial pick
 */
export function setChoices(sets: any[], app: AppRow): { sets: any[]; initial: string | undefined } {
    const offered = offerableSets(sets || [], appKind(app));
    const pick =
        offered.find((s) => s.remembered) || (isGlobalKind(app) ? undefined : offered.find((s) => s.isDefault));
    return { sets: offered, initial: pick ? pick.id : undefined };
}

/**
 * The one in-progress set `--update-set` names (name or sys_id). A Default set of a Global kind is a usage error.
 * @param sets every in-progress set of the app
 * @param app the application row
 * @param want the flag's value
 * @returns the set
 */
export function namedSet(sets: any[], app: AppRow, want: string): any {
    const hits = (sets || []).filter((s) => s.id === want || s.name === want);
    if (hits.length === 1) {
        const refusal = setRefusal(hits[0], app);
        if (refusal) throw usage(`--update-set ${want}: ${refusal}`);
        return hits[0];
    }
    const offered = offerableSets(sets || [], appKind(app));
    throw usage(
        `--update-set ${want}: ${hits.length ? 'several' : 'no'} in-progress sets of ${app.label} match (${
            offered.map((s) => `"${s.name}"`).join(', ') || 'none'
        })`
    );
}

/**
 * The component namespace of a new workspace. Both Global kinds need one: `--namespace`, or a prompt suggesting one
 * from the app name (none for plain Global); non-interactive runs without it are a usage error. Other apps use
 * `--namespace` when given, else '' (the workspace then uses the app's default).
 * @param ctx the command context
 * @param app the application row
 * @param apps every authoring row (another app's scope name is refused)
 * @param given the `--namespace` value
 * @returns the namespace, or ''
 */
export async function pickNamespace(ctx: Ctx, app: AppRow, apps: AppRow[], given: string | undefined): Promise<string> {
    const check = (v: string) => namespaceProblemFor(v, app, apps);
    if (given) {
        const problem = check(given);
        if (problem) throw usage(`--namespace ${given}: ${problem}`);
        return given;
    }
    if (!isGlobalKind(app)) return '';
    if (!ctx.interactive)
        throw usage(
            `missing: --namespace (${app.label} has no unique scope name: new components need a namespace of their own${
                suggestNamespace(app) ? `, such as ${suggestNamespace(app)}` : ''
            })`
        );
    return answered(
        await p.text({
            message: `Component namespace for ${app.label} (new components are <namespace>/<key>)`,
            initialValue: suggestNamespace(app),
            placeholder: 'hr-portal',
            validate: (v) => check(String(v || '').trim()) || undefined,
        })
    ).trim();
}

/**
 * The app as a short line for plans and results: its label, plus the scope name for scoped apps and the sys_id for
 * global applications.
 * @param app the application row
 * @returns the text
 */
export function appLine(app: AppRow): string {
    if (app.kind === 'scoped') return `${app.label} (${app.scope})`;
    if (app.kind === 'global-app') return `${app.label} (${app.id})`;
    return appLabel(app);
}
