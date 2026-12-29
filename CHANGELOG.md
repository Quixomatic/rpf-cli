# Changelog

`@quixomatic/rpf` is versioned independently of React Portal; compatibility with an instance is the Forge API level
(`rpf doctor`), not the version number. From 1.0.0 the public rpf packages (`@quixomatic/rpf`, `rpf-core`,
`rpf-dev-host`, `rpf-mcp`, `rpf-forge`) and the desktop app are released in lockstep, with one version.

## 1.0.16 (unreleased)

- **Forge asks the instance whether it is production.** `rpf forge` reads React Portal's own verdict
  (`dev/status`) so Forge never lets a write to a production instance run without an approval card; an instance
  that can't say counts as production.
- **Browser sign-in can't be cancelled or crashed by another page** (`rpf auth login`, and signing in from
  `rpf forge`): only the redirect with the sign-in's own state ends the wait (rpf-core).

## 1.0.15 (2026-12-15)

- **Git and Prettier run nothing a project names** (rpf-core): `rpf status`, `check`, `pull`, `push` and the rest use
  your own git settings, and a workspace's Prettier configuration only when it is plain data. A script configuration is
  left out with a notice.
- `rpf doctor` warns about a git older than 2.26.

## 1.0.14 (2026-12-15)

- **`portal.mjs` is read as data** (rpf-core): every command that reads one refuses code in it, with the line and column,
  and never runs it.
- `rpf annotations`: newest first by when they were saved, and a record saved from the `rpf dev` page says so.

## 1.0.13 (2026-12-12)

- **Portals in global applications and plain Global.** `rpf init` and `rpf init --component` list applications by
  id with their label and kind badge ("HR Portal · Global app", "Global (no application)"), never a bare `global`.
  `--app` takes a sys_id, `global` for plain Global, or a scope name only one app has; a shared name is a usage error
  listing the candidates. A switched-off kind is explained with the instance's reason.
- `--namespace <ns>` (new): the workspace's component namespace, asked for both Global kinds (suggested from the app
  name; none for plain Global) and recorded in `forge.workspace.json`. Non-interactive runs without it are a usage
  error for those kinds; React Portal's reserved namespaces and another app's scope name are refused.
- Update sets: for both Global kinds the pickers hide Default sets and never pre-select one, and `--update-set`
  naming a Default set is a usage error. `rpf seed` follows the same rules and writes a global application's sys_id
  into portal.mjs.
- Dry runs show the planned dependency on React Portal: `rpf init` and `rpf seed` plans, and `rpf push` / `rpf check`
  push plans (`dependency: … gets a dependency on React Portal 1.x.y`).
- `rpf new component <key>` takes the workspace's namespace; the force-push confirmation of a component workspace is
  its namespace. Forge's new-project wizard engine (forge-create) resolves the app by id, refuses a Default set of a
  Global kind, requires and records the namespace, and returns the app's kind and label with the plan.

## 1.0.12 (2026-12-11)

- Lockstep release with the other rpf packages. No changes in this package.

## 1.0.11 (2026-12-11)
- A short Windows lock on the credentials file no longer signs you out, and being offline doesn't either (rpf-core).
- `rpf update` from Forge: the update helper runs from its own folder in `~/.rpforge/update` instead of the temp
  folder, waits out a locked result file, and clears copies an interrupted update left behind.
- No console windows flash on Windows when rpf runs git, npm or tsc in the background. `test/child-process.ts` checks
  every child process start.
- `rpf types` keeps the old `.forge/deps` copies when the new ones can't be put in place (rpf-core).
- `rpf update` and `rpf update --check` print what changed between your version and the new one, from the public
  changelogs (`releaseNotes` with `--json`). They wait at most 3 seconds for it; offline, the update goes on without.

## 1.0.10 (2026-12-09)
- `rpf preview --snapshot`: the page as text lines with refs and hints (rpf-core's ref snapshot, the whole page
  with shadow roots and iframes); `--interactive` for controls only, `--scope <selector>` for every match of a
  selector. In `--json` output as `snapshot`.

## 1.0.9 (2026-12-08)
- `rpf api <symbol>` prints the new "how to use it" fields through rpf-core: `use` (the import and JSX of Studio's
  Library sample), up to 3 `usages` from seeded components and `effects`; `rpf catalog` ranks with the instance's
  synonyms (React Portal 1.90+). No code change in this package.

## 1.0.8 (2026-12-06)
- `rpf dev`'s proxy guards from rpf-core (security audit T2 to T4): proxied instance HTML, SVG and XML render
  sandboxed on the dev origin; the read-only browser parses GraphQL requests (batched and GET `?query=` included)
  and refuses any mutation or subscription; read-only GETs pass only for known reads (`/xmlhttp.do`, other scripted
  REST GETs and `sys_action` requests are refused). New dependency: `graphql` 17.1.0 (rpf-core's GraphQL parser,
  kept external like rpf-core's other dependencies).

## 1.0.7 (2026-12-05)

- Lockstep release with the other rpf packages (rpf-forge 1.0.7: the Build plan tab). No changes in this package.

## 1.0.6 (2026-12-05)

- `rpf forge` passes the dev server's startup phases (rpf-core `dev/phase.ts`) to Forge, so its Preview says what
  the boot waits for ("Signing in…", "Compiling components (3/12)…").

## 1.0.5 (2026-12-05)

- Tests: "refs compare: text output leads with the source" is deterministic (rpf-core 1.0.5: the agent browser
  closes completely and retries a locked profile; it failed in Publish run 47409561843). `test/update-helper.ts`
  reads forge.log until the relaunched process has written it instead of after a fixed 300 ms.

## 1.0.4 (2026-12-04)

- `rpf types`: the workspace's editor types for VS Code (rpf-core 1.0.4): `tsconfig.json` when missing,
  `.forge/types/` and the read-only `.forge/deps/` copies of the records your components import. `--no-deps` stays
  offline, `--check` reports what is stale and writes nothing (exit 1 when not up to date), `--tsconfig` /
  `--no-tsconfig` decide the root config (never over your own).
- `rpf pull` refreshes the editor types after the pull; `--no-types` skips that, `--no-deps` skips the copies. The
  pull output gets an "editor types" line.
- `rpf init` (portal and `--component`): a new "tsconfig.json" extra, on by default (`--no-tsconfig`); the types under
  `.forge/types` come with the pull either way.
- `rpf check --tsc` uses the workspace's editor config (rpf-core 1.0.4: no more `@app/*` mapping, imported records
  typed from `.forge/deps`).
- The package ships the types in `assets/types/` (the host declarations, and under `lib/` the type packages rpf-core
  lists: React's types, TanStack Query / Table / Virtual and dnd-kit, declarations and licenses only, about 2.9 MB),
  copied by the build; `check:pack` allows exactly those files.
- Tests: `test/types.ts` (source and `--dist`) against a mocked instance.

## 1.0.3 (2026-12-04)

- Lockstep release with the other rpf packages (rpf-core 1.0.3: the update-set capture check follows React Portal 1.80.0–1.86.0 table merges). No changes in this package.

## 1.0.2 (2026-12-02)

- `rpf status` shows how far the workspace is behind / ahead of the instance and of its git upstream (fetched), with
  git first in the next steps; `rpf status --quick` is the one-read check (behind, ahead, collisions, git).
  `rpf pull --check` is the re-pull's dry run; `rpf pull` inside a workspace is documented as the re-pull;
  `rpf pull --git` fast-forwards the workspace's git branch (refused when diverged). `rpf push` prints "pull first"
  warnings for either upstream before the plan. Forge gets the engine's `behind`, `git` and `pull` (dry run, re-pull,
  git) through `rpf forge`'s core. Skill references updated (`workspace.md`, `cli.md`).

## 1.0.1 (2026-12-01)

- **`rpf forge` stops completely.** Ctrl+C, a hand-off to the desktop app ("Move it into the app") and the desktop
  app's quit all end every process Forge started (rpf-forge's `close()` now reaps its process tree); the update
  helper is spared so the update still relaunches Forge. A stop can't hang any more: after 25 s the process releases
  the lock and exits anyway.
- **The desktop server survives its app only long enough to stop.** Under the desktop app (`--bootstrap-fd`) the
  server ignores EPIPE on stdout/stderr (a log line after the app died used to end it mid-stop, leaving its children
  and the lock), and watches the app's pid every 2 s (`watchLauncher`, after the reference app's launcher watch) in
  addition to the bootstrap pipe closing.
- React Portal sign-in in `rpf auth add`: `--oauth` is browser OAuth through the client React Portal installs, so
  `rpf auth add https://acme-dev.service-now.com --oauth --login` needs only the URL (a URL in the name's place is the
  instance; the profile is named after its host). `--client-id` / `--redirect-uri` override the client; `--login` /
  `--no-login` sign in right after saving (prompts ask). The interactive picker offers "React Portal sign-in (installed
  with React Portal)" first and a separate "your own OAuth client" choice that asks for the client ID. The instance is
  checked before saving: without React Portal's client it stops with a clear message (exit 4, nothing saved) or, in a
  prompt, falls back to the other choices. Forge's profiles API gets `checkOAuthClient()`, refuses such a browser
  profile on save, and checks before a sign-in opens the port or the browser.
- **Dev identity.** `pnpm dev` (rpf from source) and the TurboForge workspace's `pnpm rpf-dev` run rpf as the dev
  identity (`RPFORGE_IDENTITY=dev`): the rpf home is `~/.rpforge-dev`, so local testing never touches the official
  install's profiles, credentials, Forge lock and port, or chats. A dev build never updates itself from npm: `rpf update`
  refuses, the update notice is off, and Forge's update button says why. A source run refuses `RPFORGE_HOME` set to the
  official home.

## 1.0.0 (2026-11-30)

### Changed

- **Forge is an add-on.** `rpf forge` now runs `@quixomatic/rpf-forge`, installed next to rpf
  (`npm i -g @quixomatic/rpf-forge`); when it's missing, `rpf forge` offers to install it (or prints the command
  with `--json` / in CI). `rpf`, `rpf mcp` and `rpf dev` don't need it, and rpf's package is about half the size.
  The Forge server's own dependencies (the Claude Agent SDK, the terminal's PTY) moved with it.
- **Updating keeps Forge.** `rpf update` (and Forge's update button) installs rpf and the add-on in one command, so
  the two stay on the same release. Coming from 0.3.x, whose updater installs rpf alone: when the updater starts
  Forge again and the add-on isn't there yet, `rpf forge` installs it by itself (no prompt) and starts.
- **Split into public repositories**: [rpf-core](https://github.com/Quixomatic/rpf-core),
  [rpf-dev-host](https://github.com/Quixomatic/rpf-dev-host), [rpf-mcp](https://github.com/Quixomatic/rpf-mcp),
  [rpf-cli](https://github.com/Quixomatic/rpf-cli) (this package), [rpf-forge](https://github.com/Quixomatic/rpf-forge)
  and [rpf-desktop](https://github.com/Quixomatic/rpf-desktop). rpf still installs as one package: rpf-core, rpf-mcp
  and the dev host are bundled into it.

## 0.3.8 (2026-11-30)

### Added

- **Groundwork for the React Portal Forge desktop app** (not released yet): Forge's page draws T3's window chrome when it runs in the desktop app (drag regions, room for the native window controls, About shows "Desktop app · bundled rpf"), and the desktop host uses `claude` on PATH for the Claude subscription. Nothing changes for `rpf forge` in a browser.

### Fixed

- **Forge's Update no longer hangs at "updating".** Before the hand-off Forge stops its preview servers, and a preview
  server's close waited for every open connection. A preview open in the agent browser (or a browser tab) keeps a
  request open forever, such as the record watch's long poll proxied to the instance, so the close never finished.
  The update then sat at "updating" with an empty log until the agent browser was killed by hand. Dev servers now
  close within half a second: idle connections close at once, the rest after a short grace, and requests still
  waiting on the instance are aborted. This also applies to `rpf dev`.
- **Every step before the hand-off has a deadline.** Closing the agent browser (now done first, together with its child
  processes, since its Chrome holds those connections), stopping preview servers, closing MCP servers (with their
  child processes), closing idle Claude sessions and stopping the compiler each get 6 s. A step that misses its
  deadline is forced (its processes are killed) and the update goes on. Forge's own shutdown is bounded the same way,
  so the helper never waits on a Forge that can't exit.
- **The update shows its progress.** Each step is logged as it starts and finishes, in the server output and in the
  updater state, so the update button's tooltip, its toast and Settings › About show "Stopping preview servers…" and
  the rest instead of a bare "updating". If Forge hasn't handed off within 60 s, the update is called off. Nothing is
  installed and Forge keeps running. The offer comes back as failed, names the step it got stuck at and shows the
  progress so far, and Retry update tries again.

## 0.3.7 (2026-11-30)

### Added

- **One Forge per rpf home.** `~/.rpforge/forge.lock` records the running Forge; a second `rpf forge <dir>` opens that folder in the running one (or its window) and exits, instead of two Forges writing the same chats. Files written by a newer rpf or the coming desktop app (their `format` is newer) are still read but never overwritten (`config.json`, `credentials.enc`, `forge.json`, projects, chats). A hidden `--bootstrap-fd` starts Forge under the desktop app (groundwork; the app itself isn't released).

### Fixed

- **Several Claude connections each show their own account.** Forge probed only the first Claude connection, so a
  second one (another `CLAUDE_CONFIG_DIR`, another account) showed the first one's status, account and plan limits.
  Each Claude connection is now probed on its own, with its own binary, Variables and config folder, and cached per
  connection (a changed folder, binary or Variable makes only that connection's status stale). Settings › Providers
  shows each card's own status, account and version, its Refresh checks only that connection, and the top Refresh
  checks them all. The composer's plan-limit banner, the limit that refuses a new turn, the model picker's "not signed
  in" mark and the welcome page read the chat's (or card's) own connection.
- **`~` in Claude paths.** The CLAUDE_CONFIG_DIR path and the binary path were passed to Claude Code as typed, so
  `~/.claude_alternative` reached it as a folder literally named `~`. Both now expand `~` and `~\` to the home folder
  (the folder is also resolved to an absolute path; a bare binary name stays a PATH lookup), everywhere they are used:
  the probe, the chat's Claude Code session, a `CLAUDE_CONFIG_DIR` set in Variables, and the personal skills the `$`
  menu and skill expansion read from the connection's folder. Settings keep the value as typed and show the folder in
  use; the sign-in hint names it.
- **Chats stay with their Claude account.** A chat's Claude session lives in the config folder it started in, so it now
  continues only on Claude connections sharing that folder (T3 Code's rule): the model picker marks the others "new
  chat only", and the server refuses such a turn (`claude_account_mismatch`) instead of resuming under another account.
  Moving a chat between connections reopens its Claude Code session with the new connection's environment rather than
  reusing the old process.

## 0.3.6 (2026-11-29)

### Added

- **Preview annotations ("Point at it", T3's preview annotation).** In Forge's Preview, the new pointer button puts the
  page in annotation mode: hovering outlines the element with a chip naming the component and region that rendered it
  (the placement's dashed box, violet for portal-wide ones, as in Studio's page builder); a click picks it (Shift adds,
  Alt picks the whole widget), a drag marks a region. Type what you want in the small editor: Enter adds it to the
  composer as a chip, Ctrl/Cmd+Enter sends right away (steered or queued while a turn runs, like any message), Esc
  cancels. Several annotations can ride one message and each chip can be removed. The agent gets a context record per
  annotation (in the message's `<forge_context>` envelope, T3's format): page, route, viewport (width, device, light or
  dark), the comment, and per element its selector, the component and placement (unit key, region, scope, the blocks
  around it, its workspace folder), HTML and computed styles; per region what it covers. A cropped screenshot of the spot
  is attached as an image (the model's 1024 px WebP copy; models without vision get the saved-path line, as for other
  images).
- **Annotations outside Forge.** Every annotation is saved in the workspace (`.forge/annotations/<id>/`: the record and
  the screenshot). `rpf dev`'s dock has an Annotate button that saves one from a plain browser; `rpf annotations` lists
  them, `rpf annotations show <id> [--screenshot]` prints the record the agent reads, and the MCP tools
  `annotation_list` / `annotation_read` give Claude Code the same record and image (a screenshot is taken on first read
  when the annotation has none).

### Changed

- **The in-app updater quits, installs and relaunches, like T3's `quitAndInstall`.** Installing from inside the running
  Forge failed on Windows (EBUSY on a native module Forge had loaded, e.g. the keyring). Now Update asks first, Forge
  writes an update job, starts a detached helper (plain Node, run from a temp copy) and exits; the helper waits for
  Forge to be gone, runs the install, sweeps `.rpf-*` leftovers and starts `rpf forge` again on the same port, key and
  folder (output in `<home>/update/forge.log`). The page shows "Updating to rpf X…", reloads when Forge is back and shows
  the outcome. A failed install relaunches the old version and shows npm's reason and log path; other rpf processes
  from the same install are named, never killed. `rpf update` in a terminal offers to hand off to a running Forge
  (`--yes` skips the question).

### Fixed (B9 hr2 acceptance run)

- **The floating agent preview no longer covers the chat.** It sits beside the chat column at the bottom right; when
  the column would be covered, the column moves aside to make room (T3's chat lane), and on a narrow chat it sits at
  the top right, smaller, away from the newest messages, the plan card and the composer. It closes when the turn ends,
  so it can't sit over the plan card's "Approve again" afterwards.
- **The agent's cursor shows on the Agent tab.** The live view now follows the page the agent works in: every page of
  the agent browser reports its pointer, and a page that navigates or gets the agent's pointer takes the view (before,
  the view stayed on ref_compare's page, so moves and clicks in the main page never showed). The Agent tab opened after
  the floating preview shows the cursor where it was at once; a click's ripple is no longer replaced by Chrome's hover
  update.
- **Typing in a file while it changes on disk stays where you type.** The merged text (or the new disk version) goes
  into the editor as line edits instead of reloading it, so the caret stays on its line; before, the rest of the typing
  landed on a new last line.
- **The right panel stays on your tab.** Each Forge browser tab keeps its own layout (reloads included); before, a
  reload took the layout another Forge tab saved last, e.g. its Preview.
- **The push dialog lists a deactivation once.** The dry run reports it as an update and again as a deactivation; the
  dialog and the push card now show it once (as DEACTIVATE, with any other field it changes) and count it once.
- **Forge's agent points at the real push buttons** (the Push button in the chat header, "Plan push…" on the Push plan
  tab), not a "Review and push…" button on the plan card, and writes American English.
- **`refs capture` refuses React Portal's error card** ("Portal "x" could not load · Portal not found") and other
  short "could not load" / "not found" pages, and a refused capture leaves no empty folder under `references/` (a
  refused recapture keeps the reference's screenshots).
- **ref_view and ref_compare send the 1024 px WebP image** without an open dev page: the MCP server encodes in a
  blank page of a browser it already has (Forge's agent browser), never launching one; that page never takes the
  Agent tab's view.

## 0.3.5 (2026-11-29)

### Added

- **Queue and steer (T3's).** While a turn runs, Enter steers and Ctrl/Cmd+Enter queues (switchable in Settings →
  Follow-up behavior). Queued messages show as dashed bubbles with Send now / Edit / Remove and go one per turn end.
  BYOK runs steer by interrupt and restart; Claude chats queue for now.
- **Approvals say what they do:** the command or tool and its arguments, what it writes or runs and where. Workspace
  tools ask as local changes ("the instance is untouched until a push"), not instance writes.
- **Floating agent preview (T3's mini player):** when the agent opens a page and the Agent tab isn't showing, a small
  preview appears over the chat; your right panel is never switched. The agent cursor glides before each click like T3's.
- **`dev_open { params }`** opens a record route (`{ table, sysId }` → `/table/<t>/sys-id/<id>`); a `?a=b` suffix on the
  route becomes params.
- **`dev_status` reports the instance's server-script preview** (available, property, reason), read fresh.
- **Plan checks:** parity items need evidence (look and content items a screenshot or compare result; a ticked box with
  no check line is unverified), coverage warnings (too few items, missing desktop/phone widths, dark mode), query warnings
  (`query_generic`, `query_unrelated`, `page_data_prose`, `query_in_prose`), `query_scope_fenced` as a warning for
  cross-scope tables, and `component_not_in_plan` for new components no plan lists (`rpf plan check`, `plan_check_file`,
  `workspace_check` warnings, the plan card).
- **`rpf refs capture --full-page`** (`fullPage` in `ref_capture`).

- **Data reads work on every table the user can read, the way `now-sdk query` does.** `data_query`, `data_sample`,
  `data_table_api`, `rpf data query|sample` and plan checks read rows with `GET /api/now/table` as the signed-in user
  (same parameters, Link paging, 30 s timeout), so tables in other scopes (HR cases, scoped knowledge bases) answer.
  Fields are checked first against `sys_dictionary` for the table and its parents (dot-walks hop by hop); unknown ones
  come back in `invalidTerms` / `invalidFields` and are dropped. Sensitive and journal fields, caps and the record-samples
  policy are unchanged; counts are exact (no 1,000 cap) and flagged approximate when ACLs shortened the page; `offset` /
  `nextOffset` page through. A 401/403 falls back to the Forge API route (`source` says which answered). Plan checks
  warn `query_scope_access` when the workspace app has no read access to a caller-restricted table, run "my" queries
  (`javascript:gs.getUserID()`) through the platform's Me filter, and name invalid fields instead of "[object Object]".
- **Claude chats steer like T3's:** the message goes into the running turn (`priority: 'next'`) and shows where it was
  sent; a steer the turn ends before reading becomes the next turn, and Stop puts unread steers back in the queue.
- **Smaller screenshots for the model:** at most 1024 px wide (aspect kept, phone widths unchanged), WebP where the
  provider takes it (PNG for z.ai and OpenAI-compatible), with `fullResolution` / `maxWidth` / `imageFormat` options on
  `dev_screenshot`, `dev_open`/`dev_act`, `ref_compare` and `ref_view`. Evidence files and diffs stay full size. A 1440
  screenshot drops from ~1,730 to ~870 tokens.

### Changed

- **`workspace_check` runs without an approval** in every Safety mode and in plan mode: it only reports (it never
  rewrites files or touches the instance). Sub-agents still can't run it (its dry run is the parent's push plan).
- **Right-panel tabs work like T3's.** When tabs overflow, "Scroll tabs left/right" buttons appear (about 75% of the
  strip per click, disabled at each end), the edges fade, a vertical wheel scrolls the strip sideways and the active tab
  scrolls into view. Tabs drag to reorder (Shift+click selects a group; Escape clears it), and the order is saved.
- **Pinned tabs.** Build plan (while there's a plan), Preview, Agent, Diff, Files and Push plan are pinned by default:
  no close button, and the close-many menu items skip them. Right-click → Unpin tab makes one closable; Pin tab pins it
  again. Opening a file no longer hides the Files tab while it's pinned.

### Fixed

- **The agent browser can't hang any more.** A record-form page in `rpf dev` registered a "Leave site?" guard, and after
  a real click any navigation opened that dialog and froze the page; nothing answered dialogs and no call had a timeout,
  so dev_screenshot waited 13 minutes. The dev host no longer adds the guard (production never had one), the agent
  browser answers dialogs (leave and alert accepted, confirm and prompt dismissed, each logged), every protocol call has a
  deadline ("The page is blocked or not answering"), and waitIdle and screenshots wait for navigations to land.
- **Staged server scripts run.** Keyless placements had local ids with `#`, which the instance rejected and skipped
  silently, so staged on-load scripts never ran (no greeting name, profile stuck loading, empty catalog). Ids travel
  under an alias (`#` → `~h`), anything the instance skips is an explicit error, and keyless placements match their
  pushed sys_ids again.
- **Preview reports failed widgets.** Failed or skipped server runs show in the dock, dev_open and dev_screenshot
  problems, instead of "200, no problems".
- **Stuck tool calls are visible:** running tool calls are saved within 2 s with a start time.
- **Stale tab title in `rpf dev`** after a full page load.
- **Usage is right.** A resumed Claude session recorded its whole running cost as one turn (Run A's "$10.35 phase"); turns
  now record their own cost, stopped turns are recorded (cost estimated, marked), and subscription chats show the
  API-equivalent cost with "~".
- **Review opens on one click** (the file editor is preloaded; lazy tabs show "Opening…"), and "Changed since approval"
  shows once.
- **Widgets keep their files.** The anatomy, scaffold result and scaffold_component say a widget keeps its server.js and
  serverMode even when unused; the push dialog no longer flags empty or placeholder server scripts.
- **Wizard:** "A new set" works for a newly installed app (plans without a set, or provisionally, then re-checks after
  creating the set); the set list refreshes and the new set is preselected; the app picker prefers the open project's
  app; the default template is listed once; "7 pages"; Escape leaves the field first, then asks before discarding.
- **`rpf refs capture`** refuses Git Bash-converted paths (with the `MSYS_NO_PATHCONV=1` hint) and fails 404 / "Page not
  found" captures instead of saving them.
- **Phases no longer stall on links to later pages.** Auto-continue paused whenever `workspace_check` failed, even when
  the only problem was a menu item pointing at a page a later phase creates. The gate (`checkGate` in forge-core
  `plans.ts`) now treats a missing `page:` reference as expected when a later, unfinished phase of the plan mentions that
  route; everything else (Prettier, compile errors, conflicts, other refusals, anything on the last phase) still pauses,
  and the pause names the first problems. `workspace_check` (MCP and CLI) returns the push errors, `missingRefs` and the
  plan phases that create each missing page.
- **The plan card offers the right phase.** After a finished phase it showed "Build phase 2" again and would have resent
  that phase; it now offers the first unfinished phase (`resumePhase`). The agent is told that Forge starts the next
  phase itself.
- **Open files follow the disk.** The File tab kept the copy it first read, so an open plan could show an earlier agent
  revision, and Overwrite then reverted the agent's edit. Open files now refetch on every change and when the tab is
  shown (as T3 does). When the file changed under unsaved edits, edits on different lines are merged three-way and
  saved; edits on the same lines show the disk version against yours with Use disk version, Merge by hand (conflict
  markers) or Keep mine, and nothing is overwritten without being shown.

## 0.3.4 (2026-11-29)

### Added

#### Compare with references and the parity checklist

- **`ref_compare` (MCP), `rpf refs compare <id> [route]` (CLI) and Forge's Compare tab** compare a reference with a
  route of the workspace's running `rpf dev` page. The page is opened in its own page of the agent browser (one per
  agent), at the reference's width and mode, with `prefers-color-scheme` emulated the way the capture browser took the
  reference. There are three layers, and `kind: source | styles | pixels | all` (`--source`, `--styles`, `--pixels`)
  picks one:
  - **Source first.** When the reference has source (a linked or copied folder, or a capture's `dom.html`), its exact
    values are checked against our computed styles, DOM and portal.mjs routes, and every mismatch names the reference's
    file and line: "header height: reference 64px (src/layout/header.css:12), ours 56px". The values read are design
    tokens and CSS variables (with `var()` and `$variables` resolved), CSS for the header, nav, headings, buttons,
    cards and inputs (`@media` rules decide at the compared width and mode), Tailwind classes on landmark elements,
    Tailwind config colors, fonts and screens, theme / token JSON, fonts, the palette, landmarks, h1 / h2 headings,
    nav items, routes and button copy.
  - **Styles.** A capture's `styles.json` against the same landmarks measured on our page with the same script: a
    table of font, color, radius, spacing and height mismatches, plus the landmarks our page lacks.
  - **Pixels.** pixelmatch with the old parity harness's sensitivity (40 of 255, anti-aliasing ignored): the share of
    changed pixels, the five largest changed areas with the element under each, a diff image, and one labeled
    composite (reference | live, the areas numbered, at most 1600×1600) for vision models. Models without vision get
    the numbers and tables instead, and the Compare tab says so. Pixel numbers only rank where to look.
  - `region` compares one element's area, and `file` picks a specific reference image. JPEG and WebP references are
    converted in the browser. Results go to `.forge/compare/<id>/` (local, never pushed; the newest 60 are kept), and
    the compare id is the evidence for `plan_check`.
- **`ref_facts` (MCP) and `rpf refs facts <id>`:** the values and structure read from a reference's source, each with
  file:line. They are cached per reference until a file changes, and need no dev server. study-only source is read for
  values and structure only, never copied.
- **`plan_check { item, status, evidence?, note }` (MCP) and `rpf plan item <item> <status>`** record a parity result
  in the plan file itself. Pass and n/a tick the item's box, fail unticks it, and a `> check: pass · evidence cmp-… ·
  <time> · <note>` line goes under the item. That is a progress-only edit, so it never counts as a change since
  approval. A look item passes only with evidence that exists: a compare id, a screenshot kept with
  `dev_screenshot { keep: true }` (new), or an image in the workspace. Behavior and content items can pass on the note.
  The result says what still blocks the item's phase, and warns when the evidence compared a different reference or
  width.
- **The parity checklist format** gains optional extras: `[ref: esc-home @1440 dark /hr]` (mode and route),
  `(phase 2)` (the phase the item gates; untagged items gate the last phase) and `look:` / `behavior:` / `content:`
  (default look).
- **`reuse_report` (MCP) and `rpf reuse`** report how much of the build reused what exists, comparing the workspace with
  its last pull: new and changed pages, their placements split into existing components and components created here
  (reuse %), new components and lines written, host-kit imports in new code, and hand-rolled equivalents of kit pieces
  with file and line (a `<table>` where app/data-table fits, a hand-made dialog where components:dialog fits, raw
  `<button>` / `<input>` / `<select>`, …).
- `compare_list` (MCP) lists the saved comparisons and kept screenshots. The MCP instructions describe the parity flow.
- pixelmatch 8.0.0 (ISC) and pngjs 7.0.0 (MIT) are new runtime dependencies (pure JavaScript, no native code).

#### Forge: Compare tab, parity gating and the reuse report

- **Compare tab** (right panel), built from Forge's preview toolbar and diff-panel toggles. It has pickers for the
  reference, route, width and light / dark, and a Compare button. Its views are **Side by side**, **Overlay** (an
  opacity slider), **Diff** (changed pixels in red, the largest areas outlined and numbered, with the element under each)
  and **Source** (the reference's values that differ, each with its file:line, then the styles table with color
  swatches). The newest comparisons can be reopened. The parity item in view can be marked **passed** or **failed**,
  with the shown comparison as evidence. "Open in Compare" is in the References tab, and the parity checklist opens
  items in it.
- **Build plan tab:** each parity item shows its status (open, passed, failed, n/a, or unverified for a look item ticked
  without evidence), the reference, width, mode and route, its phase, the latest note, an evidence thumbnail and a
  Compare action. The **reuse report** follows: the reuse share, the placements by component, and hand-rolled
  equivalents that open at their line.
- **Auto-continue waits on parity.** A phase whose items are all ticked still stops until its parity items pass or are
  n/a ("Phase 1 waits on parity items C1 (open), C2 (fail): compare with ref_compare and record each with
  plan_check"). The last phase also waits on the untagged items.
- `plan_check` runs without a click (it only edits the plan file), sub-agents are refused it (plans belong to the
  parent), and its results refresh the plan card and the Build plan tab live. ref_compare, plan_check, reuse_report and
  ref_facts get their own work rows ("Compared acme-home with /cases · 11 source · 22 style · 1.68% pixels",
  "Recorded C2: fail").
- The system prompt's plan section tells the agent to compare each parity item and record it with plan_check, fixing
  source values before it looks at pixels.
- The capture browser's `card` landmark now means a card itself (`card`, `case-card`), not a container of cards
  (`cards`).

#### Parallel agents (sub-agents)

- **Forge: sub-agents, the way the reference app runs them.** A sub-agent is a child chat (`<chat id>:<task id>`) that
  is never listed in the sidebar and is deleted with its parent. The parent keeps a status record for each one (title,
  role, owned paths, model, status, progress, final report, times). Statuses use the reference app's values (pending,
  running, waiting, completed, failed, cancelled, interrupted), and every change reaches the browser live.
- **Claude subscription chats** can start Claude Code's own sub-agents. Agent / Task are no longer blocked. Forge passes
  two agent types: `researcher` (reads and reports, Haiku) and `builder` (writes only the paths named on its prompt's
  `Owns:` line, Sonnet). Each child registers on `task_started`. Its frames go to its own chat by
  `parent_tool_use_id`, and frames that arrive before `task_started` wait until it registers. `task_progress` and
  `task_notification` update its status. A child still running when the parent's turn ends is marked interrupted.
  The `SubagentStart` hook gives each child its role, its owned paths and the orientation. Sub-agents run in the
  foreground, in the shared folder (no worktrees), and the Agent call's result is the child's final report.
- **BYOK chats** get the `delegate { title, prompt, role, owns?, model?, completionWake? }` and `wait_agents { ids? }`
  tools. A delegated child runs on its own, with the same system layers and its role's tools, and ends with a final
  report. When the parent is idle, finished reports wake it (`completionWake: always`, or `settled_only` to wait until
  every child has finished). At most 4 sub-agents run at once per project.
- **Path ownership instead of worktrees.** A build sub-agent writes only inside its `owns` globs (normally
  `components/@<ns>/<key>/**`), and a researcher writes nothing. `portal.mjs`, `themes/`, `forge.workspace.json`,
  `.plans/`, workspace writes, `plan_check` and pushes stay with the parent. Forge's file tools, the Claude gate and the
  MCP wrapper (`scaffold_component` too) all enforce this. A refused write tells the child "owned by the parent; report
  it instead". Two running sub-agents can never own overlapping paths.
- **One agent browser page per sub-agent.** Each child's `dev_*` (and `ref_compare`) calls use its own page of the
  project's browser, and Forge pins the page key so the model can't change it.
- **Sub-agent work in the ledger and usage.** A child's edits carry the parent's chat and turn, so undoing the parent's
  turn (or rewinding it) undoes the children's edits too, and the Diff tab's chat scope includes them. Each child gets
  a usage row under its parent. A Claude child's tokens are already counted in the parent's turn, so they aren't counted
  twice. The parent's cost includes its BYOK children.
- **UI, following the reference app.** Sub-agents started together show as one "2 subagents" row with avatars, live
  status and elapsed time. A single sub-agent shows as one row with its latest progress or its report's first line.
  Clicking a row opens the child in a right-panel tab ("Agent: <title>"). That tab shows the child's timeline, with a
  bar in place of the composer: model, role, status, "Runs on its own", Stop, and Open parent (when you're viewing it
  outside the parent). A child's pending approval appears above the parent's composer ("Approval needed from <title>")
  and is answered there, and the parent's sidebar row shows Approval. When finished reports wake the parent, they show
  as a system row instead of a user message. The Build plan tab's owner badges show the matching sub-agent's status and
  open it.

#### Sub-agents in the CLI and MCP (for Claude Code with `rpf mcp` or the `rpf` CLI)

- **Ownership rules in the plan check** (`rpf plan check`, the MCP's `plan_check_file`, Forge's plan card) add two
  warnings: `owner_parent_only`, when a sub-agent owns an item about portal.mjs, themes, the manifest, plans or pushes;
  and `owner_overlap`, when two sub-agents own the same component. The plan format says the owner is `parent` or a
  sub-agent's name.
- **`dev_*` page keys.** `dev_open`, `dev_act`, `dev_screenshot`, `dev_inspect`, `dev_eval` and `dev_wait_idle` take an
  optional `page` argument, and `FORGE_DEV_PAGE_KEY` sets a session's default page. Parallel agents each drive their
  own page of the one agent browser instead of moving each other's.
- **The MCP instructions** describe how to split a build across your own sub-agents in Claude Code: one component
  folder and one page key each, portal.mjs, themes, the manifest, plans and pushes kept by the main agent, and page
  or theme changes proposed in each sub-agent's report.

### Fixed

- **Forge, Claude subscription chats: edits are recorded under the right turn.** The PreToolUse / PostToolUse hooks
  belong to the Claude session, which outlives the turn that opened it. They kept that first turn's id, so a write on
  any later turn of the same session went into the ledger under the wrong turn, and per-turn undo, the turn's diff and
  rewind missed it. The hooks (and plan captures and plan-file records) now read the session's current turn, which is
  set when each turn starts. A replay test runs two turns on one session and checks each turn's ledger record.
- **Forge: a newly opened tab scrolls into view.** When an "Agent: …" tab (or any tab) opened or became active in a
  crowded right-panel tab strip, it could sit off-screen. The strip now scrolls the active tab into view, as the
  reference app's tab strip does.
- **`rpf mcp` reports rpf's version.** The MCP `serverInfo` said `forge 0.3.0` (forge-mcp's internal version). It now
  reports rpf's own version, taken from its package.json at build time.

## 0.3.3 (2026-11-29)

Discovery, patterns, the catalog and the richer `describe_table` use React Portal 1.74+ on the instance; older
instances get a fallback for each (see "Older instances keep working").

### Added

#### Orientation, templates and examples

- **Orientation: `rpf orient` and the MCP `orientation` tool.** One document an agent reads before working: the hard
  rules, the workspace (kind, portal, app, update set, pages, local components), the instance (React Portal version,
  Forge API level, features, capabilities), the component anatomy card (files, `component.json` fields with the
  `serverMode` file vs `server_mode` record spelling, `server.js`, `useServer` and its pending state, imports, the
  stage), the examples index, a catalog summary (instance counts, key React Portal pieces per area, the host kit) and
  a reading list. `--topic <id>` expands one block. Works offline; the instance catalog is cached in
  `.forge/orientation.json`. The built-in skill's step 0 runs it, and Forge puts the same text in its system prompt.
- **Orientation, live:** on React Portal 1.74+ the catalog block summarizes the instance's catalog (counts, the most
  placed React Portal pieces per area, other apps by namespace, the host kit) and the pattern and data recipe blocks
  list the instance's patterns (plus the workspace's), within the same token budgets. The cache key carries the
  catalog and patterns hashes, so the text stays byte-identical until they change. The hard rules lead with
  find_pattern → show_example → search_catalog, and the skill's "Look it up live" names the new commands.
- **Per-kind component templates, one set for every path** (`rpf new component`, `rpf init --component --new`,
  Forge's wizard and the MCP's new `scaffold_component`). A widget now starts with `main.tsx` (`useServer` with a
  pending state), `server.js`, `options.schema.json`, `styles.css` and `placeable` + `serverMode: "on-demand"`;
  layouts render `<Region>` and `<SidePanelRegion>` with CSS-only options; blocks use `useBlock()`.
  `rpf new component --from <example>` (MCP `scaffold_component { from }`) starts from an example.
- **The examples library** (`rpf examples`, `rpf examples show <id> [file]`, `rpf examples copy <id>`, MCP
  `examples`): ten small, complete, original setups in the exact workspace formats. rpf's tests compile each one and
  check every import, placed component id, option key and enum value against the API manifest.
- `orientation`, `examples` and `scaffold_component` keep working while the instance is unreachable or Forge is off.

#### Discovery: data, patterns and the catalog

- **Data discovery, as the signed-in user and read-only.** New MCP tools `data_find_tables`, `data_relations`,
  `data_query`, `data_sample`, `data_stats`, `data_graphql` and `data_table_api`. On React Portal 1.74+
  `describe_table` also returns the extends chain, the display field, choice labels, reference qualifier kinds and
  `canWrite` / `canCreate` (`include` keeps only the extras you name). CLI:
  `rpf data tables|table|query|sample|relations|stats|graphql`.
  - `data_query` checks every term of an encoded query and lists the ones on fields that don't exist
    (`invalidTerms`). The platform drops those silently, so a filter that "works" may return everything.
  - Rows are capped (20, samples 5, strings 200 characters, 24 KB). Password, encrypted and journal values are never
    returned, and record values only come back while the instance's `x_312987_portal.forge.record_samples` allows
    them (off: counts and field presence, GraphQL shape only, stats without group values).
  - `data_graphql` refuses mutations and subscriptions before sending anything.
- **Patterns: `find_pattern` and `show_example`** (CLI: `rpf patterns <intent>`,
  `rpf patterns show <id | portal:route>`). `find_pattern` ranks the instance's patterns collection plus the
  workspace's own `patterns/*.md` for what you are building, with a boost for each pattern's intents, and returns the
  primitives, data, real example pages and the first pitfalls; UI patterns come first, then the best data recipe.
  `show_example` opens the example page live: layout and options, regions, every placement with its component and
  full options, the portal-wide chrome, and each component's summary, option keys and how code uses it. Patterns are
  cached per instance and React Portal version (`.forge/patterns.json` in a workspace, rpf's home otherwise).
- **The catalog: `search_catalog` and `where_used`** (CLI: `rpf catalog [words]`, `rpf usage <component>`).
  `search_catalog` ranks the host kit and every component record by meaning, over names, exports, props, option keys,
  areas and summaries, with a small synonym list ("modal" finds `components:dialog`, "grid of records" finds
  `app/data-table`, "kanban" finds the record board, "toast" finds sonner); each hit says how code uses it. The
  catalog is cached per instance and version (`.forge/catalog.json`; `refresh` / `--refresh` refetches). `where_used`
  lists real placements with their options.
- **`lookup_api` falls back to the component record** for components the API manifest doesn't describe (other apps'
  components): exports and option keys from `describe_component`, marked `source: describe_component`.
- **Older instances keep working.** Without the 1.74 features, `data_query` and `data_sample` use the Table API
  (marked `validated: false`, no term validation), `data_find_tables` reads `sys_db_object` (admins), the catalog is
  rpf's bundled host-kit list plus `GET /components`, `where_used` searches the workspace's `portal.mjs`, and
  `find_pattern` searches the workspace's `patterns/`. Every fallback says so.

#### Plans

- **`rpf plan check <file>` and the MCP's `plan_check_file`.** A plan is `.plans/<slug>.md` with
  `<!-- forge-plan -->` on its first line, a `# title` and conventional sections (Summary, References, Pages,
  Components, Data, Phases, Parity checklist, Out of scope). The check runs the same rules Forge applies before
  Approve:
  - every Pages row names a pattern id find_pattern knows, or `new:` with a reason of 8+ words;
  - every new component has a kind, a reason and the example or template it starts from;
  - every encoded query is run through data_query (read-only, as you) and has no invalid terms;
  - every parity item names a reference in `references/index.json` and a width;
  - phase and item ids are unique.

  Problems come back by line (errors block approval, exit code 1). `--offline` (or no instance) turns the pattern and
  query checks into warnings. `--json` prints the report. The MCP's default instructions now say that bigger builds
  start with a plan checked this way.

#### References

- **`rpf refs` and the MCP's `ref_list`, `ref_read`, `ref_view`, `ref_add` and `ref_capture`.** Design references
  live in the workspace's `references/` folder: `index.json` plus one folder per reference with its `ref.json` (title,
  kind, source, license, notes, widths, a cached description). The folder is gitignored and never pushed. Every
  reference starts as `study-only`: match the look and behavior, write your own code, never paste its source. `own`
  allows porting, and `permissive` follows its license. The tools repeat the rule with every read.
  - `rpf refs add <files…>` copies files into a new reference (images make an image reference). `--link <folder>`
    links a source folder instead of copying it. `rpf refs set` changes the title, license or notes, and
    `rpf refs remove` deletes the folder but never touches a linked one. `--json` everywhere.
  - `ref_read` lists a reference's files (a linked folder's tree) and reads text files with line paging, at most 2000
    lines per call. Paths stay inside the reference: no `..`, no absolute paths, no symlink escape, read-only.
    `ref_view` returns an image (default: the widest light capture) with its cached description. CLI:
    `rpf refs show <id> [file]`.
  - `rpf refs capture <url>` / `ref_capture` open the page in the capture browser, a separate headless profile at
    `.forge/dev/capture-browser` with a fresh context per capture, so it holds no cookies of yours or the instance's.
    A capture saves a screenshot per width and mode (`--widths 1440,390`, `--modes light,dark`), the rendered DOM
    with scripts and handlers removed (open shadow roots included) and the computed styles of landmark elements
    (header, nav, headings, buttons, links, cards, inputs, footer, plus the root CSS variables). It waits for the
    network to go quiet, so single-page apps such as ESC finish loading first.
  - `--of-instance` (MCP `instance: true`) captures a page of the workspace's instance (`/esc`) with a read-only UI
    session minted from the profile, as `rpf dev` does. A sign-in that can't open a UI session gets a message to use a
    screenshot instead. `ref_add` keeps files (chat attachments, workspace files) as a reference.
  - Everything works without the instance except instance captures.
- **`references/` and `.plans/` stay local.** The workspace engine (status, push, pull) and `rpf dev`'s watcher skip
  both folders, and the `.gitignore` extra of `rpf init`, `rpf init --component` and Forge's wizard ignores them.

#### `rpf forge`

- **Orientation in the system prompt.** The agent's system prompt carries the orientation as its second layer
  (instead of the short guide), on both the Claude subscription and BYOK paths, so the component anatomy reaches the
  agent without a lookup. `scaffold_component` and `dev_stage` load up front; scaffolded files go into the edit ledger
  (undo, diffs) without an approval, like `write_file`. New rules: new components start from `scaffold_component`,
  and component workspaces are previewed on the stage (`dev_stage`, then `dev_open` route `stage`) before the summary.
- **Discovery tools.** `find_pattern`, `show_example`, `search_catalog`, `data_find_tables`, `describe_table` and
  `data_query` are sent on every request (`search_catalog` replaces `list_components`, which stays loadable); the
  other discovery tools load on demand, and `find_pattern` loads up front in Claude sessions. All of them are reads
  (no approval). New rules: before creating a component or a page, call `find_pattern` and open the best example with
  `show_example`, and check every encoded query with `data_query`. Work rows name what was searched or which table
  was read or sampled ("Queried incident", "Found patterns for my hr cases").
- **Plans, the way the reference app does them.** By default, the agent writes a plan file in normal (Build) mode for
  anything bigger than a small change, then stops.
  - The plan shows as the reference app's plan card, rendering the file's current content with its path and
    "Revised 2×". The card's **Review** and **Edit** open the file in the File tab, where line comments go back to the
    agent as review comments.
  - **Approve and build** (or "in a new chat") runs the checks first: errors disable it, and "Approve anyway" records
    them on the plan. Approve stores the file's hash and sends `PLEASE IMPLEMENT PHASE 1 OF THIS PLAN (<path>):` with
    the plan. The checks also come back in the agent's write result, so it fixes them itself.
  - While building, the agent ticks items in the file, and the next phase starts by itself once a phase's items are
    all done (auto-continue). Auto-continue stops on a failed turn, a pending approval or question, Stop, a failed
    workspace_check, an edit to the approved plan that goes beyond ticked boxes and `>` notes ("Changed since
    approval", approve again), or "Pause after each phase".
  - A plan from another file supersedes the chat's draft. The sidebar shows the reference app's violet **Plan Ready**,
    and a pinned **Build plan** tab tracks phases, items, the parity checklist and problems across turns.
- **Plan mode** (the Build / Plan chip in the composer, or `/plan`). It mirrors the reference app's interaction mode
  on both connection kinds. In Claude chats, the session runs with permission mode `plan` and ExitPlanMode; Forge
  captures the plan, saves it to `.plans/<slug>.md` and denies the call with the reference app's "captured" text. In
  other models' chats, the write tools are removed, a plan-mode instruction joins the system prompt, and
  `propose_plan` is the capture point. Commands outside the read-only list are refused in plan mode, on both. Approve
  switches the chat back to Build mode.
- **The todo list.** BYOK models get a `todo` tool, and Claude's TodoWrite renders the same way: the reference app's
  quiet "Tasks 3/7 · current step" row, which expands to the ✓ ◉ ○ list.
- **Attachments in the composer, the reference app's way.**
  - Paste, drop or pick files (the paperclip is live). The limits are the reference app's: 100 per message, 10 MB
    per image, 80 MB of images per message, 50 MB per file, GIF/JPEG/PNG/WebP sent as images.
  - A paste of 32 KB or more is folded into `pasted-text.txt`. Ctrl/Cmd+Shift+V keeps it inline.
  - Files upload to `~/.rpforge/projects/<id>/attachments/` as they are attached, and the message carries only their
    ids. Image tiles and file rows show above the prompt, and sent messages show the images and file cards above the
    bubble.
  - The model gets the reference app's saved-path line for every attachment. Images go as images where the model can
    see them: base64 image blocks for Claude, image parts per provider for other models. Models without vision get a
    note instead. The agent's read tools can open the attachment folder, read-only.
  - The newest message's images always stay in context; older ones count with the screenshots.
  - Each attachment has **Save to references**, which copies it into `references/<id>/`.
- **The References tab** (right panel), in the Files tab's look.
  - A thumbnail grid. **Add**: files, a folder link (typed path), or **Capture a URL** with widths, light and dark,
    and "Page of the instance". Captures you start run without asking.
  - A reference opens to its images by width and mode, title, the license select, notes for the agent, its source,
    files, Remove, and **Mention in chat**. Mention in chat inserts `@ref:<id>`, which the composer draws as a
    reference chip; references are also listed in the `@` menu.
  - A mentioned reference goes to the model as a `[Reference: title; ref=id]` marker plus a `<forge_context>` envelope
    after the message, the reference app's context records with tags escaped. The envelope carries the kind, license
    rule, files, notes and description.
- **The agent's external captures ask every time.** `ref_capture` of an external URL is an approval row on both
  connection kinds ("Capture https://… at 1440 and 390?"), never "always allow". A page of the instance runs, like the
  agent browser. `ref_capture` and `ref_add` also work in plan mode.
- **Image descriptions for models without vision.**
  - When a model that can't see images calls `ref_view`, the image is left out. The vision helper model (Settings ›
    Models: the project's helper, else the default helper, else the chat's model; it must accept images) describes
    the image once, and the text is cached in `ref.json`.
  - The References tab has **Describe** / **Again**. Each description is an "Image descriptions" row in Usage.
- **The in-app updater.** The sidebar footer's update button checks 15 s after start and then every 4 hours
  (scheduled checks reuse rpf's update cache when it is under 4 hours old, so the CLI notice and Forge share one
  registry call; Check for updates always asks). It spins while checking, offers an available update (click installs
  it with `rpf update`'s command and streams the output), then asks before restarting Forge into the new version on
  the same port and run key, so open tabs reconnect and reload. Failures come back as toasts and "Click to retry"
  tooltips. `RPF_NO_UPDATE_CHECK`, `NO_UPDATE_NOTIFIER` and `defaults.updateCheck: false` turn it off (the button
  says why), also while Forge runs.
- **Updating while rpf runs:** before installing, Forge stops its preview servers, esbuild's service, the projects'
  `rpf mcp` children and idle Claude sessions, which on Windows keep files open and make npm leave its old copy behind
  (`.rpf-*`). Such leftovers are removed after an install and when `rpf forge` starts, once no other rpf from the
  install is running. `rpf update` warns when an `rpf forge`, `rpf dev` or `rpf mcp` from the same install is still
  running (they are recorded in `~/.rpforge/running/` while they run).

### Changed

- `rpf dev`'s session minting also reads the session token from the Next Experience home when `navpage.do` redirects
  (newer releases), so it no longer falls back to header signing on those instances.
- `rpf forge`: the collapsed plan card's fade matches the card in dark mode (it showed as a lighter band).

## 0.3.2 (2026-11-28)

Needs React Portal 1.73.0+ on the instance for component workspaces (1.73.1 for the better docs ranking) (Forge feature `component-workspaces`).

### Added

- **Component-only workspaces**: build one or more widgets (primitives, blocks, layouts) of a scoped app without a
  portal. `rpf init --component` (app, update set or a new one, `--pull <ids>`, `--new <id> --kind`),
  `rpf pull --component <ids>` (add components; `--app` + `--name` for a new workspace), `rpf new component` adds to
  the tracked list. `status`, `diff`, `check` and `push` work as for portals and push into the workspace's app and
  update set (switched, verified and restored per request); the plan names the portals that use each changed
  component, which are reprocessed as a Studio save would. Components of another app and React Portal's own app are
  refused.
- **The component stage** (`rpf dev` in a component workspace, `/__rpf/stage`): a component picker, an options form
  generated from `options.schema.json` (or JSON), URL params and context (table, record with a picker, view, query,
  extra `q` pairs), the theme of any portal (rendered under that portal's slug) or any theme, light / dark, and
  phone / tablet / laptop / full / custom widths, with real data and staged `server.js`. Settings persist in
  `stage.json` (committed, never pushed).
- MCP: `workspace_pull` takes `app` + `components`; new `dev_stage` tool.
- **`rpf forge`: a "Components" start** in the new-project wizard (app, update set or a new one, existing components
  to pull and / or a new one to scaffold); a component project's Preview is the component stage, which stacks its
  panel above the frame in narrow panes.

### Fixed

- A push from a component workspace no longer stops after writing while it rebases the local base (it looked for a
  portal.mjs).
- MCP `read_doc` accepts a heading with its leading `#`s, as its own headings list prints them (it returned 404).
- `rpf forge`: a Claude turn's API-equivalent cost is that turn's, not the session's running total; a BYOK turn
  resumed after an approval keeps its start time and sums every segment's usage; a run that fails (also right after
  an approval answer) stores its error on the message instead of leaving an empty reply.

### Changed

- MCP `search_docs` drops template docs unless asked for, and when the query names a camelCase option
  (`layoutOptions`) also searches its words, so the page that owns the option is listed. (React Portal 1.73.1 also
  ranks this on the instance.)
- MCP `dev_open` / `dev_act` return server calls and record watch as counts plus failures by default (`verbose` for
  the full lists). `dev_inspect find` (`text=…` or a CSS selector, across shadow roots) reports each match's
  visibility, rect and the hiding element; `dev_eval` says the portal renders in shadow roots.
- `rpf forge`: the agent's rules gained a where-to-look map (page header options, header slots, finding a page),
  focused reads, batched edits, the visibility rule (text in the DOM is not proof it is visible), `workspace_check`
  in place of a separate push dry run, and an end-of-turn summary. Claude turns get one shell (PowerShell on
  Windows, Bash elsewhere), rpf instructions without the remote-authoring workflow, and `dev_open`, `read_doc` and
  `workspace_check` loaded without a tool search.

## 0.3.1 (2026-11-28)

### Fixed

- **`rpf forge` new-project wizard crashed on the portal step against a real instance** (React error #31). The
  instance sends each portal's app as an object; the wizard was built against its development mock. Every wizard read
  is now normalized in one place on Forge's server, the mock answers in the real shapes, and a test runs the wizard's
  data layer against a fake instance serving them.
- The wizard no longer offers a new update set in React Portal itself (the instance refuses it), the Pull review shows
  the update set's name, and React Portal's ownership warning is no longer shown twice.

## 0.3.0 (2026-11-28)

Needs Node 24+. Adds `rpf forge`, a local AI builder for workspaces, plus fixes found by real use.

### Added

- **`rpf forge [dir]`**: a local app (localhost, behind a run key) for building React Portal workspaces with an AI agent.
  - **Chat:** an agent that reads and edits the workspace's files, runs shell commands (with approvals), previews
    the portal live through `rpf dev`, drives its own browser to check its work, and uses rpf's tools (docs, API
    lookup, component and page reads, workspace status, check and dry-run push).
  - **Providers:** bring your own key through the AI SDK (z.ai GLM 5.3 / 5.3 Flash / 5.3 FlashX, Anthropic, OpenAI,
    Google), or your Claude subscription through the Claude Agent SDK (installed with rpf, loaded only when used).
  - **Push:** the agent only ever dry-runs. You review the plan (creates, updates, compiles, warnings, overwritten
    instance changes) and push from the push dialog, with stale-plan refusal, force push with the slug typed back,
    progress per chunk and recovery after a failed chunk.
  - **Workspace tools:** per-file tabs on a full editor with syntax highlighting, a file tree, line comments sent to
    the agent, autosave with conflict detection, a diff tab, undo / redo / rewind of every edit, terminals, a
    problems tab and a push plan tab.
  - **Composer:** `@` files, `$` skills and `/` commands with chips; model and reasoning picker; context and cost
    chips; compaction.
  - **Settings:** providers and models, prices, instances and sign-in (the same profiles as `rpf auth`), projects,
    keybindings, diffs, Doctor, Skills, About with update, open-source licenses.
  - **New project wizard** (new, pull or copy a portal, with the instance's dry-run plan before anything is created)
    and a first-run welcome page.
  - **Usage:** tokens and cost per chat, project and model, with a usage page.
- **Request cost:** prompt caching per provider, screenshots sent only to models that can see them, rarely used tools
  loaded on demand, trimmed tool output. A real 25-step task went from 2.27M to 444k input tokens.

### Fixed

- **Packaging:** the bundled Forge server no longer imports a package rpf doesn't install (`ws`). `check:pack` now
  refuses undeclared imports, and the release check starts `rpf forge` from the packed tarball.
- **After an update with a tab open,** a missing app file returns 404 and the page reloads once instead of failing.
- **Approvals survive a restart,** and a chat whose tool call never got a result heals on the next message.

## 0.2.0 (2026-11-27)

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
