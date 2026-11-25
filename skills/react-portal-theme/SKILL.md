---
name: react-portal-theme
description: Design or change a React Portal theme (light and dark design tokens, fonts, radius, shadows) in an rpforge workspace and push it to the instance. Generates contrast-safe palettes from a brand color with rpforge themes generate, starts from presets, and checks WCAG contrast. Use it when the user asks for a portal theme, brand colors, a dark mode palette, fonts, or a restyle of a React Portal portal.
---

# React Portal themes

A theme is a set of design tokens (CSS custom properties, shadcn names) plus an optional stylesheet. A portal
references one theme by key (`theme: 'hr-portal'` in `portal.mjs`). Every host-kit component and Tailwind color
utility follows the tokens, so a good theme restyles the whole portal without touching components.

Work in an rpforge workspace (see the `react-portal` skill for the workspace loop and the ground rules: drafts only,
never delete, two-step pushes).

## How themes work

- **Files:** `themes/<key>/theme.json` (`key`, `name`, `source: "custom"`, `order`, `active`, `description`),
  `tokens.json`, and optionally `theme.css` (base CSS, loaded before everything else).
- **`tokens.json`** is `{ "light": { ... }, "dark": { ... } }` with names without the leading `--`. Dark values
  override light ones in dark mode. A theme without a `dark` set gets the default dark colors.
- **Color tokens:** `background`, `foreground`, `card`, `card-foreground`, `popover`, `popover-foreground`, `primary`,
  `primary-foreground`, `secondary`, `secondary-foreground`, `muted`, `muted-foreground`, `accent`,
  `accent-foreground`, `destructive`, `destructive-foreground`, `border`, `input`, `ring`, `chart-1` … `chart-5`,
  `sidebar`, `sidebar-foreground`, `sidebar-primary`, `sidebar-primary-foreground`, `sidebar-accent`,
  `sidebar-accent-foreground`, `sidebar-border`, `sidebar-ring`, and the status tones `success`, `warning`, `info`
  (each with `-foreground`; they have defaults).
- **Shared tokens go in `light` only:** `radius`, `font-sans`, `font-serif`, `font-mono`, `letter-spacing`, `spacing`
  (keep it between `0.2rem` and `0.3rem`), and the shadow geometry (`shadow-opacity`, `shadow-blur`, `shadow-spread`,
  `shadow-offset-x`, `shadow-offset-y`). `shadow-color` may also have a dark value.
- **Write colors in OKLCH:** `"oklch(0.55 0.2 260)"`.
- **Contrast:** every foreground must reach 4.5:1 on its background (WCAG AA); `input`, `ring` and chart colors 3:1 on
  their surface. AAA (7:1) when the user asks for it.
- **Custom variables** are allowed (letters, digits, dashes; up to 500 characters a value): `"brand-gradient"` becomes
  `--brand-gradient` for the portal's own CSS.
- **Fonts** are self-hosted by the host and loaded only when a theme names them; nothing is fetched from third
  parties. Use only these families, written as a stack (`"Inter, ui-sans-serif, system-ui, sans-serif"`):
  - Sans: Inter, Geist, Plus Jakarta Sans, DM Sans, Outfit, Manrope, Figtree, Public Sans, Source Sans 3,
    IBM Plex Sans, Open Sans, Roboto, Lato, Poppins, Montserrat, Nunito, Work Sans, Space Grotesk, Lexend.
    Display: Oxanium.
  - Serif: Source Serif 4, Lora, Merriweather, Playfair Display, Libre Baskerville, EB Garamond, Fraunces.
  - Mono: JetBrains Mono, Geist Mono, Fira Code, IBM Plex Mono, Source Code Pro, Roboto Mono, Space Mono.

  The instance has the current list: `rpforge docs read concepts/themes --heading "Fonts, letter spacing and spacing"`.

## Steps

1. **Understand the brief.** What is the portal for, who uses it, the brand color(s), the feel (calm, bold, dense,
   playful), whether dark mode matters. Ask when it isn't clear.
2. **See what exists.**

    ```sh
    rpforge themes
    rpforge themes get ocean-breeze
    ```

    Presets (`source: preset`) are read-only on the instance: copy their tokens into your own theme folder to start
    from one.
3. **Generate a palette from the brand color** (made locally, contrast-checked, light and dark):

    ```sh
    rpforge themes generate --color "#0f766e" --tint tinted --radius 0.75rem --sans "Plus Jakarta Sans, ui-sans-serif, system-ui, sans-serif" --out themes/hr-portal/tokens.json
    ```

    `--tint neutral` keeps grays neutral; `tinted` pulls them toward the brand hue. `--contrast AAA` raises every
    target. To convert a shadcn theme the user pasted, save it to a file and use
    `rpforge themes generate --from-css pasted-theme.css --out themes/hr-portal/tokens.json`.
4. **Write `theme.json`** next to it:

    ```json
    { "key": "hr-portal", "name": "HR Portal", "source": "custom", "order": 100, "active": true, "description": "" }
    ```

    Keys: lowercase letters, digits and dashes, starting with a letter.
5. **Refine by hand.** Adjust tokens in `tokens.json` (keep OKLCH). Then re-check contrast; this prints any pair below
   its target and changes no file:

    ```sh
    rpforge themes generate --from-css themes/hr-portal/tokens.json
    ```

6. **Point the portal at it:** `theme: 'hr-portal'` in `portal.mjs`. Only do this when the user wants the portal to
   use the theme: on a published portal visitors see the change at once.
7. **Check and push in two steps:**

    ```sh
    rpforge check
    rpforge push --no-interactive
    rpforge push --plan-hash 3f9c2a7e
    ```

    The dry run lists the theme create or update; show it to the user before pushing. The user can review the result
    in Studio's Themes activity and the draft portal's preview.

A brand-new portal can get a generated theme at creation instead:
`rpforge init --no-interactive --app x_acme_hr --update-set "HR Portal (React Portal)" --name "HR Portal" --brand-color "#0f766e" --tint tinted`.

## Design guidance

- Start from the generator and change little: it already balances every pair. Hand-picked colors are where contrast
  fails.
- One accent color does most of the work (`primary`, `ring`, `sidebar-primary`); keep `secondary`, `muted` and
  `accent` quiet so primary actions stand out.
- Dark mode is not inverted light mode: surfaces get lighter as they rise (`background` < `card` < `popover`), and
  saturated colors need a higher lightness to stay readable.
- Chart colors (`chart-1` … `chart-5`) should be distinguishable from each other in both modes, not five shades of the
  primary.
- `radius` sets the personality: `0.25rem` crisp, `0.5rem` neutral, `0.75rem`+ soft.
- Components read tokens as Tailwind utilities (`bg-card`) or raw variables (`var(--card)`). There are no
  `--color-*` variables at runtime: never tell anyone to use `var(--color-primary)`.
- Don't put component styling in `theme.css`; it's for portal-wide base CSS (body text, links, selection).
