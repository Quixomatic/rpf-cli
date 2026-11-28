# Changelog

`@quixomatic/rpf` has its own version, independent of React Portal's. Compatibility with an instance is the Forge API
level (`rpf doctor`), not the version number.

## 0.2.0 (unreleased)

Needs Node 24+ and React Portal 1.53.0+ (Forge API level 1). Pulls write equal-order siblings in the instance's order
only against a React Portal release whose workspace snapshot sends creation times; older instances keep the 0.1
order.

### Added

- **`rpf dev`**: a local preview of a workspace. A clean-room dev host (React 19, every `@portal/runtime` export,
  the host kit bundled), components compiled on your machine (esbuild, Tailwind v4 portal sheet), library
  components and referenced themes fetched from the instance with your user and cached in `.forge/dev/`, theme web
  fonts, live data and record watch through an authenticated localhost proxy (127.0.0.1, Host check, a run key that
  persists per workspace, `--new-key`), hot remount on save, a problems overlay and a diagnostics dock.
- **Server scripts in `rpf dev`**: unchanged scripts of placements on the instance run there; changed or new ones run
  staged in the component's own application when the instance allows it (property
  `x_312987_portal.dev.server_script_preview`, off by default, never on production).
- **`rpf preview [route]`**: opens a route of the running `rpf dev` server in a browser rpf controls, waits for idle,
  reports problems, console errors and server calls; `--screenshot`, `--a11y`, `--theme`, `--width`, `--show`,
  `--attach`, `--write`.
- **MCP `dev_*` tools** in `rpf mcp`: `dev_status`, `dev_open`, `dev_act`, `dev_screenshot`, `dev_inspect`,
  `dev_eval`, `dev_wait_idle`, driving a read-only browser (rpf refuses its instance writes).
- **`rpf update`** and a once-a-day update notice (silent in CI, with `--json` / `--quiet`, in `rpf mcp`, or with
  `RPF_NO_UPDATE_CHECK=1`); `rpf update --check`.
- **Any portal as a workspace**, React Portal's own included: the workspace holds only the React Portal components the
  portal uses, and push plans say whose records they are.
- `rpf doctor` checks rpf dev's toolchain (esbuild runs, Tailwind loads, the dev host assets are present).

### Changed

- Pulls write equal-order placements (same region) and menu items (same level) in the order the portal renders them:
  creation time, as the runtime does. Only real ties move; workspaces without ties re-pull byte-identical, and record
  keys never change.
- `rpf dev` follows the instance's own menus for the signed-in user for items with a condition script or user
  criteria, when the portal exists on the instance. Dynamic (`script`) menu items are left out, as the runtime does.
- `rpf new component` applies React Portal's component id rules (restricted namespaces refused; the workspace app's
  scope as the default namespace).

### Dependencies

- Added `esbuild` 0.28.2 (compiles components; a native binary per platform) and `tailwindcss` 4.3.5.

## 0.1.0 (2026-11-25)

First release: profiles and sign-in (`basic`, OAuth kinds, `bearer`, `apikey`, `mtls`, `session`) with an encrypted
credential store, `init`, the workspace loop (`pull`, `status`, `diff`, `resolve`, `check`, `push`, `rename`),
`new component`, `seed`, lookups (`portals`, `components`, `docs`, `api`, `themes`), the built-in skills, `doctor` and
the Forge MCP server (`rpf mcp`).
