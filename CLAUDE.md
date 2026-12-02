# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

ClayScorer Pro — a static, offline-capable Progressive Web App for scoring CPSA clay pigeon shooting rounds across four disciplines: English Sporting (ESP), Sportrap (STR), Compak Sporting (CSP), and English Skeet (ESK). No build system, no package manager, no tests. Deployed as a Docker Compose stack: one Node server (`server/server.js`) serves the static app and stores signed-in users' rounds in SQLite. Its only npm dependency is `@anthropic-ai/sdk` (pinned in `server/package.json`, installed by the Dockerfile with `npm ci`), used for scorecard photo reading and the deck's Write with AI. See `SELF_HOSTING.md`.

## Running / developing

- Open `index.html` directly in a browser, or serve the directory (`python3 -m http.server`) for service-worker + PWA install testing (SW requires http://localhost, not `file://`). With a plain static server the app runs local-only (sync panel says server sync isn't available).
- Full stack locally: `PORT=8080 DATA_DIR=./data ADMIN_USERNAME=admin ADMIN_PASSWORD=… node server/server.js` (Node 24+, uses built-in `node:sqlite`), or `docker compose up -d --build`.
- No install / build / lint / test commands exist. There is no CI.
- Third-party browser libs are vendored under `assets/vendor/` so the app shell is deterministic and installable offline after first load:
  - Tailwind (`assets/vendor/tailwindcss-3.4.17.js`) — utility CSS
  - Lucide (`assets/vendor/lucide-0.468.0.min.js`) — icons, initialised via `lucide.createIcons()` after every `render()`
  - html2canvas (`assets/vendor/html2canvas-1.4.1.min.js`) — used only by `shareAsImage()`
  - Fonts (`assets/vendor/fonts/*.woff2`, OFL licences alongside) — Oswald 600/700 + DM Sans 400/700, used only by the Presentation deck. The server's static `TYPES` map includes `.woff2`.
- **Server sync** (`assets/server-sync.js`, loaded by each discipline page) is offline-first: rounds always save to `localStorage`; when a user is signed in, round history mirrors to the server. It listens for the scorer's `clayscorer:history-written` event (fired by `writeHistory()`), debounces, and diffs history against `${storageKey}:synced` (`{ roundKey: updatedAt }` last agreed with the server) to push upserts and deletes — so renames, deletes and delete-all need no extra hooks. It pulls on open, sign-in, `online`, and when the page becomes visible again. Conflicts resolve by newest `_updatedAt`; server deletes are tombstones (`rounds.deleted = 1`). Because of this, `syncHistory()` only re-stamps `_updatedAt` when round content actually changed, and `makeDefaultState()` returns an already-normalised state — don't break either or reopening a round will look like an edit and override other devices.
- **Server API** (`server/server.js`): `/api/login`, `/api/logout`, `/api/me`, `/api/me/password`, `/api/rounds/:discipline[/:roundKey]` (GET list incl. tombstones, PUT upsert-if-newer, DELETE tombstone), `/api/regulars` (GET / PUT-if-newer the user's whole regular-shooters list, table `regulars`), `/api/users[/:id]` (admin), `/api/scorecards/status` (`{available, signedIn}`) and `/api/scorecards/read` (signed in; `{discipline, images:[{media_type, data(base64)}]}` → `{cards, notes, model}`; per-user hourly limit `SCORECARD_READS_PER_HOUR`, 40 MB body). Mutating requests must send `X-ClayScorer: 1` (CSRF guard). Sessions are random tokens stored as SHA-256 in `sessions`, sent as an HttpOnly `cs_session` cookie. Passwords are scrypt. The first admin comes from `ADMIN_USERNAME`/`ADMIN_PASSWORD` when the users table is empty. Static serving blocks `server/`, `data/`, `_archive/`, dotfiles and unknown extensions.
- **Scorecard photo import** (`import.html` + `assets/import.js`, server side `server/scorecards.js`): pick discipline, add photos (downscaled in the browser to ≤2000 px JPEG), POST to `/api/scorecards/read`, which sends them to Claude (`claude-opus-5-5`, override with `SCORECARD_MODEL`; structured JSON output; server-side fallbacks beta on) and returns per-card, per-stand `H`/`M`/`-` marks, written scores and ambiguous marks. Needs `ANTHROPIC_API_KEY`; `SCORECARD_READER_MOCK=1` returns deterministic made-up cards (tests, docs generator). The review screen matches card names to regulars (exact, initial+surname, unique surname/first name), lets marks be edited, compares counts with written scores. "Create round" writes `localStorage['clayscorer:pending-import']` = `{discipline, ground, event, date, standClays:[n per stand], shooters:[{name, cpsa, class, gun, cartridges, stands:[[true|false|null]]}]}` and opens `${discipline}.html`, whose `applyPendingImport()` (after the first `render()`) builds the round: ESP stand targets = highest count on any card (odd → `extraClay`), fixed disciplines keep their stands, ESK marks beyond a station's targets become the option, then it is written to history and loaded. **Into mode** (`import.html?discipline=…&into=1`, linked by `#import-into-link` under the squad and "Import photos into this round" on its own line under Import CSV / + New round in History, both only while the live round has no scores and isn't locked): the import page reads the live round from the discipline's `storageKey` (keys listed in `import.js` `DISCIPLINES`), shows it instead of the ground/date/event fields, and offers its named shooters first in each card's shooter list; the payload adds `into: { key: roundKey }` and `roundShooterId` on cards matched to round shooters. `applyImportIntoCurrent()` refuses if the key changed, the round is locked or has scores; otherwise it keeps the round's details and `clayMeta` (resized with `normalizeClayMeta`), sets ESP stand targets/extraClay from `standClays` (stands beyond the cards unchanged), keeps matched shooters' objects/ids, keeps named round shooters without a card (no scores), drops untouched `Shooter N` placeholders, rebuilds hits and saves.
- **Presentation "Write with AI"** (`server/presentation.js`, `/api/presentation/status` + `/api/presentation/write`, signed in, `PRESENTATION_WRITES_PER_HOUR`): the deck sends `deckFacts(m)` (numbers/names/weather/notes/awards it already shows) and a tone (`gentle`/`cheeky`/`savage`); Claude (`PRESENTATION_MODEL`, default `claude-sonnet-5-5`, effort medium, JSON schema, server-side fallbacks) returns every humour slot (titles, cover, weather, per-shooter roasts and streak verdicts, slide verdicts, stories, award names by `base`; there is no closing slide, so no `notes`/`closing` slots); a second call (`CHECK_SYSTEM`, effort high) fact-checks every line against the facts and the server removes failing lines (`removed` in the response, logged). Facts carry pre-computed comparisons so the model never counts: `podium.winningMarginTargets` / `…PercentagePoints`, `shooters[].targetsBehindWinner`, contrast `gapTargets`, `kit.identicalCartridgeGroups` / `identicalGunGroups` / `gunMakes` (`kitFacts`). A "point" is a target: margins are said in targets when shot counts match (`scoreGap` / `podiumGap`, also used by the built-in lines), else "percentage points"; `checkAi` drops "N points" unless N is a real target gap. The picker stores it via the bridge as `state.deckAi = { key, tone, model, at, text, use? }` (`key` = hash of the facts; `deckTone` stored only when not the default `cheeky`). `activeAi(m)` uses it only if the key still matches and `use !== false`; `checkAi()` drops any line with a number not in the facts, a percentage not among the facts' percentages, or a stand that doesn't exist, and each dropped/missing slot falls back to the pools (`say(slot, fallback)` in `buildSlides`). `PRESENTATION_WRITER_MOCK=1` returns canned `[tone]` lines (tests, docs generator).
- `users.html` + `assets/users.js` — account page (change own password) and admin user management (add, edit username/display name/role/password, delete; server enforces last-admin and no-self-delete).
- **Keep `docs/` in step with the app — the user wants both kept up to date:**
  - **Any user-visible change** (new/changed feature, control, label, default, behaviour): update `docs/USER_GUIDE.md` in the same change, and regenerate its screenshots (`docs/tools/generate-docs.sh guide`) if the UI they show changed. If a new feature deserves a screenshot, add it to `docs/tools/generate-guide-screenshots.js`.
  - **Any output change** (PDF print view, scorecard/presentations images, `generateExportGrid`, `exportPresentationsHtml`, clay descriptions, `#capture-*` / print CSS): regenerate `docs/example-outputs.pdf` (`docs/tools/generate-docs.sh examples`).
  - `docs/tools/generate-docs.sh` with no argument does both. Needs Docker only (~3–4 min); look at the results before committing.
- **When you change what's cached, bump `CACHE_NAME` in `service_worker.js`** (currently `clayscorer-v65`) so installed PWAs pick up the new bundle instead of serving stale cache. The `activate` handler deletes old cache names. `scorer.js` also logs a `SCORER_BUILD` banner on load — bumping that string when you ship changes gives you a quick DevTools signal that the page is running the new code (not a stale SW-cached copy).
- The SW pre-caches same-origin files with `cache.addAll`. If you add new app shell assets, put them in `LOCAL_ASSETS`.

## Architecture

Multi-page static PWA. The landing page (`index.html`) shows discipline tiles; each discipline is its own named page (`sporting.html`, `sportrap.html`, `compak.html`, `skeet.html`) that can be opened directly. All discipline pages are thin shells that set a `window.DISCIPLINE` config object and load a shared engine (`assets/scorer.js` + `assets/scorer.css`), so scoring/leaderboard/export logic lives in exactly one place.

### Discipline config (`window.DISCIPLINE`)

Each discipline HTML declares its config inline. Shape:

```js
{
  id, name, code,                     // 'sporting', 'English Sporting', 'ESP'
  storageKey,                         // per-discipline localStorage key — DO NOT collide across pages
  standLabel,                         // 'Stand' (ESP/STR/CSP) or 'Station' (ESK)
  maxShooters, showFirstUpRotation,   // ESK sets rotation false — single shooter shoots the whole round
  scrollScoreRows,                    // default true: on phones (<640px) H/M stacks scroll sideways, ~3 pairs in view; ESK + STR set false
  editable: { standCount, targetsPerStand, extraClay },   // ESP true; STR/CSP/ESK all false
  defaults: { standCount, targetsPerStand },              // only when standCount editable
  targetOptions: [4, 6, 8, 10],                           // pair-count buttons for ESP
  fixedStands: [{ id, targets, labels? }] | null          // null for variable ESP; array for fixed disciplines
}
```

Notable per-discipline choices:
- **ESP** uses `fixedStands: null` + `defaults/targetOptions`, so setup lets the user pick stand count (1–20, default 10) and per-stand pair count (2–6 pairs, default 3) plus toggle a +1 extra clay per stand.
- **STR / CSP** hard-code 5 stands × 5 targets = 25.
- **ESK** hard-codes 7 stations × the standard 25-target CPSA sequence with per-target `labels` (`H`, `L`, `H+L`, `L+H`) that the engine renders under each score button.

### State model (`state` in `assets/scorer.js`)

One `state` object per page — populated from `localStorage[D.storageKey]` on load. Every mutating action still follows the original pattern: mutate `state` → call `render()` → call `save()`.

```
state = {
  ground, date, event, notes,
  registered?,         // true for a CPSA registered competition (only stored when set) — cover line "100 Registered Sporting" (`registeredLine`), ground checked against the CPSA list
  shooters: [{ id, name, cpsa, class, gun?, cartridges? }],   // gear only stored when set
  deckTitle?,          // last Presentation title chosen (only stored once chosen)
  weather?,            // { place?: { name, lat, lon } (last used = default for new entries), entries: [{ id, time 'HH:MM', place?, conditions, tempC, windMph, windDir, gustMph, source }] }  (pre-mph entries have windKmh/gustKmh; weather.js norm() converts on read) — only stored once added
  stands:   [{ id, targets, extraClay, description, labels? }],
  hits:     { [shooterId]: { [standId]: [true|false|null, ...] } },
  activeIdx,
  isLocked,
  _roundKey            // last computed round key (used to detect renames)
}
```

- Total targets on a stand = `standTargets(stand) = stand.targets + (stand.extraClay ? 1 : 0)`. Use this helper everywhere; a raw `stand.targets` will miss the ESP extra clay.
- `stand.description` is a legacy free-text presentation note, superseded by `clayMeta` below. Nothing in the UI edits it any more (`updateStandDescription` is unused) and it is not shown in the PDF/PNG, but it still round-trips through CSV as a `Descriptions` line (only emitted when at least one stand has one); `parseCSV` reads it positionally against `Stands`.
- `stand.clayMeta` is a per-clay array (`presentation`, `direction[]`, `starting`, `travelling`, `claySize`, `clayFace`, `clayVisibility`, `colour`, and `distance` — a metre band in `CLAY_DISTANCE_GROUPS` (Close/Medium/Far), stored **only once set** so older rounds keep their shape and don't look edited to sync) edited in the clay presentation dialog (`renderClayMetaControls`, fields in `CLAY_META_FIELDS`). An untouched clay (all fields empty) shows `CLAY_META_DEFAULTS` pre-selected and stores them on its first edit, so existing rounds aren't rewritten. Direction is two exclusive groups (L→R / R→L and Away / Towards); one from each reads as quartering. `clayMetaDescription()` turns it into natural-language text ("Crosser quartering away left to right, starting low and rising. Orange standard clay showing its full belly.") for the dialog summary (wraps to show it all) and the PDF/PNG exports, where `exportPresentationsHtml()` lists them on a separate page as a per-stand bulleted list; the dialog itself is a centred modal with a backdrop. On ESP the clay buttons sit in a collapsible `#clay-meta-panel` (open state is a per-device `localStorage` preference, `${storageKey}:presentation-open`); CSV keeps the raw JSON (`Clay Metadata` line). Legacy `Batue` is read as `Battue`.
- `hits[shId][stId]` is an array sized to `standTargets`. When targets change (setBirds, setExtraClay), `ensureHitsArray()` resizes preserving existing values.
- The outer `history` variable (in `scorer.js`) is a one-level **undo snapshot** of `state.hits`, cleared on each hit toggle — one-step by design. Not to be confused with the persisted round-history dict below (which is only ever read/written via `readHistory()` / `writeHistory()`).

### Round history

Every discipline keeps a per-page history dict at `localStorage[${D.storageKey}:history]`, shape `{ [roundKey]: fullState }`. It's driven by `syncHistory()` inside `save()`:

- `roundKey(state) = ${ground.trim().toLowerCase()}|${date}|${event.trim().toLowerCase()}` — trimming + lowercasing so typos and casing don't fork the same shoot. `date` is the ISO date the input holds.
- A round is **named** when either ground or event is non-empty. Only named rounds are written to history.
- On save: if `state._roundKey` is set, differs from the new key, and the new state is still named, the old entry is deleted (rename). Then the current state is written to `history[newKey]` with `_updatedAt = Date.now()`. Finally `state._roundKey` is updated to the new key (or `null` if now unnamed). Un-naming a previously named round keeps the old entry as an archive rather than deleting it.
- `state._roundKey` lives inside `state`, so it survives reload and the rename detection continues across sessions.

Actions exposed on `window`:
- `newRound()` — snapshot current, reset to defaults, save.
- `loadRound(key)` — snapshot current, replace state from `history[key]`, save under the same key.
- `deleteRound(key)` — remove the entry; if it was the active round, reset to defaults.
- `resetAll()` — **destructive**: removes both `${storageKey}` and `${storageKey}:history`. Used by the leaderboard's Reset button; `newRound()` is the everyday equivalent that keeps history.

UI: `renderHistory()` populates `#history-section` (between setup and squad), sorted by shoot date desc then `_updatedAt` desc. Rows use `data-history-action` / `data-history-key` and a single click delegate attached once in DOMContentLoaded — safe against innerHTML rewrites.

### Save paths and when history is written

Two persistence entry points, both defined in `scorer.js`:
- `saveStateOnly()` — writes only `${storageKey}` (the live snapshot). No history rename.
- `save()` — calls `syncHistory()` first (rename + write into `${storageKey}:history` if named), then `saveStateOnly()`.

Ground/event `oninput` (per-keystroke) routes through `updateField` → `saveStateOnly()`. This avoids a rename per keystroke while typing "West Wycombe" (which would otherwise produce and delete 12 history keys). Ground/event/date `onchange` (blur / date-picker commit) routes through `commitField` → `save()`, which is the deliberate history write. Other mutations — hit toggle, shooter add/remove, birds, extra clay, nav, notes typing, lock — all still go through `save()`, so history stays in sync with gameplay data as it changes.

On DOMContentLoaded, after `load()`, we call `save()` if the restored state is named. This backfills the history dict for a state that was last edited under the old always-write behaviour but whose history entry may not exist yet.

### Render loop

`render()` is a full re-render of dynamic sections (squad, stand nav, scoring area, leaderboard) from `state`. Static inputs (ground, date, event, notes, stand-count select) are mounted **once** by `mountSkeleton()` and only have their `.value` set inside `render()` — this preserves focus while the user types (`oninput` handlers don't trigger render; `onchange` fires on blur).

Page layout (top to bottom): header (history / cloud / export / lock), collapsible **Round setup** `<details id="setup-panel">` (fields, squad, and for STR/CSP the Stand setup), sticky stand nav (`top: var(--header-h)`, kept in sync by a `ResizeObserver` on the header; each button shows a partial/done marker from `standProgress()`), option-target status (ESK), STR/CSP Presentations panel, lock banner, scoring card, leaderboard + legend, notes, and a fixed bottom Prev/Next bar. `render()` auto-collapses setup (and the Presentations panel) the first time any target is recorded and re-opens it for a fresh round, tracked by `lastAnyShot`; otherwise the user's own open/close choice is left alone. Locking shows `#lock-banner`, dims only the scoring area, and disables Prev/Next.

Non-blocking outcomes (import errors/results) use `notify(message, tone)` → `#toast`; `confirm()` is kept for destructive actions (delete round/history, remove a shooter who has scores, overwrite on import).

### Scoring UI conventions

- Targets are grouped by how they're thrown via `shotGroups(stand, formatMap)`: each group is one `.pair-stack` with its H/M buttons side by side. ESP pairs consecutive targets (captioned `Pair N`) and leaves the +1 extra clay single; labelled stands (ESK) pair the doubles (`H+L` / `L+H` / `H/L`) and keep `H` / `L` single; STR/CSP follow the per-stand format map (`single` / `report` / `sim`). Stacks `flex-wrap` on narrow screens.
- Extra-clay pair-stacks get `.pair-extra` for the orange tint.
- **Phone score strips** (`scrollScoreRows`, ESP + CSP): each shooter's stacks sit in a `.score-strip` that scrolls sideways under 640px, sized so three pairs fill the row (CSS uses the per-stack `--shots` var). `positionScoreStrips()` keeps each strip's scroll across `render()`, opens a new stand on the shooter's first unfinished group, and smooth-scrolls the next group into view when a tap completes one; `fade-left` / `fade-right` mask the edges that have more to scroll.
- **Shooting order**: `state.shooters` order is the starting order. Squad › **Order** (`toggleSquadOrder`, a UI-only `squadOrdering` flag) swaps the squad rows for up/down buttons (`moveShooter(i, dir)`, ids and scores move with each shooter). Outputs (grid, CSV, Presentation) and the leaderboard order by total instead.
- **First up vs Shooting**: with rotation (ESP), the "First up" shooter is `state.shooters[state.activeIdx % n]` and the scoring area rotates order so they're at the top (neutral outlined pill). Separately, the orange pulse + "Shooting" pill marks the first shooter in order who hasn't completed the stand; no one is highlighted once the whole squad is done. ESK/STR/CSP don't rotate.
- **Hits tri-state**: `true` = hit, `false` = miss, `null` = not shot. Tapping the same button again clears it back to `null`. Unselected H/M buttons are tinted (`.score-btn-hit` / `.score-btn-miss`); build them with `scoreBtnClass()`.
- **Shared class strings**: `LABEL`, `FIELD`, `CARD`, `SECTION_HEAD`, `BTN_SCORE`, `BTN_SMALL`, `MENU_ITEM` near the top of `scorer.js`. Use them (and keep text ≥ 11px) rather than inventing new tiny arbitrary sizes — the app is used outdoors on phones.
- **Escape user text**: shooter names, ground, event go through `escapeHtml()` whenever interpolated into HTML (including `value="…"`).
- **Target labels** (`stand.labels`) — only ESK sets these currently; the engine renders them as a caption row beneath each pair. Any discipline can opt in.

### Registered competitions and the CPSA grounds list

Round setup › **Registered competition** (`setRegistered`). While set, `#field-ground` uses the `#cpsa-grounds` datalist and `commitField('ground')` runs `checkCpsaGround()`: it loads `assets/cpsa-grounds.json` (`[{ name, county? }]`, pre-cached by the SW), matches with `groundKey()` (lowercased, punctuation and generic words like "shooting ground"/"school"/"club" removed; exact key, else a unique contains-match), and replaces the typed name with the list's spelling (toast), or warns when there's no match. An empty or missing list leaves the name alone. The list (338 grounds, `cpsa: true` on those the directory marks CPSA affiliated; matching uses all of them) is built from the clayshooting.co.uk directory by `docs/tools/update-cpsa-grounds.py` — rerun it to refresh, then bump `CACHE_NAME`.

### Regular shooters

A saved list of people (name, CPSA no., class, gun, cartridges) at `localStorage['clayscorer:regulars']` = `{ items, updatedAt }`, shared by every discipline page. Squad rows have a ☆ (`saveShooterAsRegular`, matched by case-insensitive name; filled = identical, half = differs), a `#regular-picker` select above the squad (`addRegularToSquad` fills an untouched "Shooter N" placeholder first), a per-row "change to a regular" select (`setShooterToRegular` — swaps the details but keeps the shooter `id`, so hits/option/stand assignments stay), and a **Regulars** manager window (`openRegulars`). Writes fire `clayscorer:regulars-written`; `server-sync.js` syncs the whole list per user (newest `updatedAt` wins, `clayscorer:regulars:synced` remembers the last agreed version) via the `getRegularsStore` / `replaceRegulars` bridge.

### Presentation deck (`assets/presentation.js`)

Export › Presentation. `scorer.js` exposes a read-only `window.ClayScorerDeck.getData()` (per-shooter, per-stand hits in card order with each group's kind — pair / report pair / sim pair / double / single / +1 single — following each shooter's own stand format on STR/CSP, plus the ESK option) and `setDeckTitle()`. `presentation.js` does everything else: `analyse()` computes all stats from that data (per-stand, cumulative, barrels/doubles/blanks from 2-target groups only, streaks in card order with the option at the end of its station, milestones = running score after the first 60/80/100/120/150 clays in card order, only for counts shorter than the card (the Milestones slide is the table plus a hit-rate `lineChart` whose points sit under the table columns via its `xs` option and whose y axis sits on the Shooter column's right edge via `left`, with the key indented to sit under the plot; no callout text), stand stories, awards); `titleSuggestions(m, roll)` builds 3 titles (no date: older saved `YYYYMMDD …` titles are shown without it via `plainTitle()`, on the cover and the footer; file names keep the date via `filenameStem`) that name the ground/event and mix in squad hit rate, podium result (winner surname, photo finish / walkover / dead heat) and weather (`weatherWords`); the picker's **More ideas** bumps `roll`. All humour lines come from pools chosen by `pick(m, key, pool[, usedKey])`, a hash of the round plus the chosen title (`m.seed`, set in `buildSlides`), so viewer/PDF/print match and a new title re-rolls; `usedKey` stops repeats within a slide. Award names have pools too (`AWARD_NAMES`). The kit / Milestones / Barrel by barrel / Stand stories / Awards slides each carry one overall line (`slideRoast` + `kitRoast`, `milestoneRoast`, `barrelRoast`, `storiesOverall`, `awardsRoast`). There is no Streaks slide: each shooter's streak verdict (`streakRoast`, or the AI's `streakVerdicts`) is the quote on their Shooter profile card. Round notes (`getData().notes`) feed in without interpretation: `noteAbout()` quotes a notes sentence naming a shooter after their squad roast (short names like "Jo" only when capitalised), (there is no closing slide any more); with more than 6 shooters those tables use `dk-tight`; `buildSlides()` renders 1920×1080 HTML slides with SVG charts and data-driven humour (never invented facts) plus speaker notes. `getData()` also passes each clay's described presentation/distance (`stands[].clays[]`, from `clayMeta`: ESP pair position or +1, STR/CSP via `getStandPresentationMap` of the shooter's stand, ESK per target) and `weatherEntries` (normalised via `ClayWeather.norm`); these drive the Clay types slide, the Specialist / Nemesis awards and weather / clay-type roast lines (`weatherFacts`, `weatherExcuse`, `typeExtremes`). `lineChart` spreads series that share a value at a point a few pixels apart. Guns/cartridges stay on the squad slide (no separate kit slide; `kitRoast` is that slide's overall line, long text wraps, `dk-tight` for big squads); name cells use `.dk-nowrap` with a `max-content` column. `fitSlides()` renders each slide off-screen (after fonts load) and, only if it overflows, steps the `.dk-grid` font down via `data-fit` / `--fit`. Cartridges have no length limit (no `maxlength`; the server's regulars PUT stores them untruncated). Slide order: cover (kicker without the discipline code, no squad list or scores, gag in the roast colour `#92400e` like every joke line; `idLine()` = `#cpsa · Class X`), **Final standings** (tiles + ranked rows with gap via `scoreGap` + class winners from `cls`), squad (clays, CPSA no., class, gun, cartridges, roast; kit line on top), Milestones, **Stand by stand** (shooters as rows, stands as fixed 80–118px columns, up to 15 stands a slide, cells shaded with `heat()`, `heatLegend()` beside the subtitle; shooter cells hits with a smaller `/n` (`.dk-hn-of`), squad row + Total column with %; `grid-template-rows` share ~690px between the rows but `rowH ≤ colW` (no taller-than-wide cells) and `--hn` scales the figures; text tables (`.dk-grid:not(.dk-sbs)`, `.dk-standings`) get column rules from a 2px `column-gap` over a grey grid background, so cells need the slide background), **Shooter profiles** (per-shooter `columnChart` cards, ≤6 per slide, stands at/above the squad average in `blue()` shades, below it red, verdict quote, clean stands via `cleanStands()`, `halves()`), **Hit rate per stand** (line chart whose height is whatever is left after the keys, and the squad `columnChart` — best green, worst red, the rest `blue()` by rate, ≤8 shooters — whose bars sit at the line chart's x positions (`centers`/`barW`);  no text labels on the chart, just the red/green bands (`lineChart` still supports `top` notes, stacked with leader lines when closer than `LABEL_W`); `lineChart` uses tighter margins under 460px), **Stand stories** (2×2: best, worst, closest together — `level`/`callouts` from the stand-by-stand block — and the contrast; name lists in two columns), other line charts, …, **Score check** (up to 15 stands a page, balanced; `Birds` column, a rule between shooters, compact rows; every mark per stand from `rawStands[si].hits`, gaps between groups, option last; paged by shooters to fit width and by 14 stands). Slides use a light theme matching the web pages: one soft light grey background (`#eceef1`) on every slide and white cards (real `border`s, not box-shadow outlines, which html2canvas drops), navy/blue headings and figures, brown kickers/roast lines, green/red only for good/bad (hits, best/worst, clean stands); the 10 shooter `COLOURS` are mid tones that avoid pure green/red. Text on slides is ≥24px, except the explanatory notes under tables/charts (`.dk-note`, `.dk-footnote`, `.dk-callouts`, 22px `#7b8794`, kept deliberately quiet); colour is never the only signal (percentages always shown, marker shapes per shooter). UI: a title picker (`#deck-picker`), a scaled slideshow (`#deck-viewer`, swipe/arrows/Notes/PDF) and printing via `body.print-deck` + `#deck-print` with `@page deck` (16:9, one slide per page). The engine's print CSS styles `table`/`th`/`td`, so the deck uses CSS-grid divs, not tables. Shooters' optional **Gun** / **Cartridges** fields (squad rows in Round setup) only appear on the deck.

### Export paths

Export flows share `generateExportGrid(tid)`, which uses `standTargets()` for column counts (so extra clays get their own pair column, headed e.g. `STA 3+1`). Rows are ordered by total, highest first (`shootersByTotal()`, ties keep squad order); the CSV and the Presentation data use the same order. No signature or "Generated by" footer on any output. A `<colgroup>` keeps the name column narrow (11%) and splits the remaining width evenly between stands, whatever their pair count. Cells are colour only (green hit, red miss) — no `/` / `O` marks — and multi-word shooter names are split one word per line (`nameLines`):
- `exportToPDF()` — fills `#p-grid` inside `#print-view`, then `window.print()`. Print styles in `assets/scorer.css` (`@media print`) do the visual work. `document.title` is temporarily set to `filenameStem()` so the print dialog's default filename matches the CSV/PNG stem; an `afterprint` listener restores the original title.
- `shareAsImage()` — `buildScorecardImages()` renders off-screen `#capture-container` (and `#capture-presentations` when any clay is described, as a second `…_presentations.png`) via `captureToBlob()`, which briefly moves each to `position: fixed; left:0; z-index:-1` for html2canvas measurement — preserve that position dance. `shareOrDownload()` then uses `navigator.share({ files })` on mobile or downloads each file.
- **Export menu**: Show scorecard, Show PDF, Show presentation, Download CSV. The first three open viewers with **Share** and **Print**:
  - `showScorecard()` / `showPdf()` share the full-screen `#scorecard-viewer` (`openViewer(kind)`, title in `#doc-viewer-title`). Scorecard = the PNGs from `buildScorecardImages()`; Share sends them, Print uses `printImages()` (`body.print-images` + `#image-print`, one per page). PDF = `buildPdfPages()`: the filled `#print-view` cloned into off-screen A4-landscape pages styled by `.print-sim` (a screen copy of the `@media print` rules — keep them in step), presentations paginated by stand block, rendered with html2canvas; Share wraps the page images in a real PDF via `pdfFromCanvases()` (tiny built-in JPEG-per-page PDF writer), Print calls `exportToPDF()` for the vector print.
  - Presentation viewer: Share renders each slide with html2canvas into a 16:9 PDF (`shareDeck`), Print is `printDeck`.
  - **Save** (computers only: `.desktop-only` / `.dkv-desktop`, shown under `@media (hover: hover) and (pointer: fine)`) downloads the same files Share would send — `saveFromViewer()` / `downloadFiles()` in the scorer, `shareDeck(m, title, btn, true)` via the bridge's `saveFiles` for the deck.
  - Every print path clears the other print-mode body classes first (`afterprint` isn't reliable everywhere).
  - `shareAsImage()` has no menu item any more but is kept (the docs generator uses it).
- Presentations are on their own page in both outputs: `exportPresentationsHtml()` adds a page-broken section to the PDF (`#p-presentations`, after the notes) and the second PNG; neither appears when nothing is described.
- `downloadCSV()` — header block `Discipline / Date / Ground / Event / Stands` (Date as `YYYYMMDD`, `Stands` is a comma-separated list of `targets[+1]` specs), then a per-stand columns + totals block, then a `Details` block (`Shooter,Stand,Shots`) whose shot strings use `H` = hit, `M` = miss, `.` = not shot. The `Stands` line + `Details` block make CSVs fully round-trippable through `importCSV`.

Every export shares the same filename stem (Show PDF › Share adds `.pdf`, the deck `_presentation.pdf`) — `YYYYMMDD_${D.id}[_ground-slug][_event-slug]` — built by `filenameStem()`. Empty parts are skipped, so an unnamed round yields `YYYYMMDD_${D.id}`. Ground and event are lowercased and non-alphanumerics collapse to single dashes. The PDF/PNG header blocks show ground + date (yyyymmdd) + discipline unconditionally and an italic EVENT row directly below (`#p-event-row` / `#cap-event-row`) that stays hidden unless `state.event` is set.

### CSV import

`parseCSV(text)` returns `{ meta, stands, shooters, totals, details }` and accepts both the current export and legacy exports (no `Stands` line, no `Details` block). Missing `Stands` falls back to `D.defaults.targetsPerStand` for ESP or `D.fixedStands[i].targets` for the fixed disciplines. Missing `Details` reconstructs hits as `hitCount` `true`s followed by the remaining `false`s so per-stand totals still line up in the leaderboard. `csvEscape` / `csvParseLine` handle RFC-4180 quoting, so commas in ground/event/shooter names round-trip. `parseDateField` accepts YYYYMMDD, YYMMDD, or ISO.

`window.importCSV(file)` reads the file, refuses cross-discipline imports (aborts if the CSV's `Discipline` doesn't match `D.name` / `D.code`) and refuses stand-structure mismatches on fixed disciplines (STR/CSP/ESK), then writes the reconstructed state into `history[roundKey]` and offers to load it as the current round. Round must be named (ground or event) to have an identity — unnamed imports are refused. UI: a hidden `<input type="file">` sits inside an "Import CSV" `<label>` in the history section header; `handleImportChange(input)` resets the input value (so re-importing the same file works) and routes to `importCSV`.

## Files

- `index.html` — landing page with 4 discipline tiles. Each tile carries `data-storage-key` and shows a "Continue: …" line when that discipline's live round has scores.
- `sporting.html`, `sportrap.html`, `compak.html`, `skeet.html` — thin per-discipline shells that set `window.DISCIPLINE` and load the shared engine.
- `assets/scorer.js` — shared scoring engine (state, mount, render, exports). All global `window.*` handlers used by inline `onclick`s are defined here.
- `assets/scorer.css` — shared styles including print media, capture container, pair-stack, first-up glow, and discipline tiles.
- `assets/icons.js` — original SVG icons (`clay`, `sporting`, `sportrap`, `compak`, `skeet`), loaded on every page before the app scripts. `ClayIcons.svg(name, cls)` returns markup (the scorer header uses `D.id`); elements with `data-clay-icon="name"` are filled on load (home/account headers, home tiles). Favicons/app icons are a separate design — an orange clay seen from above (fluted rim, ridge rings, domed centre) on the navy tile — with `assets/clay-icon.svg` as the master: `favicon.ico` (16/32/48 PNG-in-ICO), `assets/clay-icon.svg`, `assets/clay-180.png` (apple-touch), `assets/clay-192.png` / `clay-512.png` (manifest).
- `assets/weather.js` — Round notes › Weather: the `#weather-section` list (rendered by `render()` via `ClayWeather.sectionHtml`) and the add/edit dialog. Location from `navigator.geolocation` (needs a secure context — https or localhost) or Open-Meteo's geocoding search (defaults to the ground name); "Get weather" calls Open-Meteo (live `current` within ±45 min of now today, hourly forecast API for recent/upcoming dates, archive API for >85 days ago; °C and mph (`wind_speed_unit=mph`), WMO codes → conditions, `is_day` for Sunny vs Clear). Reads/writes the round only via `window.ClayScorerWeatherHost` (`get`/`set`/`round`). Each entry stores its own `place` (older entries fall back to `weather.place`, and are stamped with it on the next save so a new place doesn't relabel them); the heading/summary show one shared place, or each entry's place when they differ. `ClayWeather.summary()` feeds the PDF `WEATHER:` row (`#p-weather-row`), the CSV `Weather` header line (JSON, re-imported by `parseCSV`) and the Presentation cover.
- `assets/presentation.js` — the Presentation slide deck (see above). Loaded by each discipline page after `server-sync.js`.
- `assets/server-sync.js` — sign-in panel (`#cloud-sync-panel`) and round sync. The scorer exposes a narrow `window.ClayScorerCloud` bridge (`getDiscipline`, `getCurrentState`, `getHistory`, `replaceHistory`, `refreshCurrentRoundFromHistory`, `saveCurrent`; sync adds `isSignedIn`); keep server-specific code out of the core scorer.
- `users.html`, `assets/users.js` — account & user management page.
- `server/presentation.js` — Write with AI for the Presentation deck (see above).
- `import.html`, `assets/import.js`, `server/scorecards.js` — scorecard photo import (see above). `index.html` links to it; each discipline's History panel links only to into mode.
- `migrate.html`, `assets/firebase-migrate.js`, `assets/firebase-config.js` — one-off import of a user's rounds from the old Firebase sync (Firestore `clayScorerUsers/{uid}/rounds`) into their server account. Removable once everyone has migrated (also drop `migrate.html` from the `Dockerfile` COPY line).
- `server/server.js` — Node HTTP server: static files + JSON API + SQLite (`DATA_DIR/clayscorer.db`).
- `Dockerfile`, `docker-compose.yml`, `.env.example`, `.dockerignore` — container build and stack; `./data` is bind-mounted to `/data`. `SELF_HOSTING.md` has deployment notes.
- `service_worker.js` — service worker: cache-first for the listed assets, network fallback for everything else. On activate, deletes any cache whose name isn't the current `CACHE_NAME`.
- `manifest.json` — PWA install metadata. `start_url` is the landing page.
- `docs/USER_GUIDE.md` + `docs/guide/*.png` — end-user guide with iPhone screenshots (fictitious data). Screenshots come from `docs/tools/generate-guide-screenshots.js`. Keep each `<img width="300">` on its own line between paragraphs — no `align`/float, so text doesn't wrap beside images (readers use it on iPhones).
- `docs/example-outputs.pdf` — sample scorecard image + Print/PDF output for every discipline (fictitious data), from `docs/tools/generate-examples.js`.
- `docs/tools/update-cpsa-grounds.py [saved.html]` — rebuilds `assets/cpsa-grounds.json` (Registered competition ground lookup) from https://www.clayshooting.co.uk/directory.
- `docs/tools/generate-docs.sh [all|examples|guide]` — rebuilds the generated docs from the working tree: throwaway app container (in-memory DB) + Playwright image on a private Docker network, cleaned up afterwards.
- `_archive/indexv1.html`, `_archive/indexv2.html`, `_archive/indexv3.html` — historical snapshots of the original sporting-only single-file app. Not linked from anywhere; ignore unless the user explicitly refers to them.

## Adding a new discipline

1. Create `<id>.html` mirroring an existing discipline shell.
2. Set `window.DISCIPLINE` with a unique `id`, `code`, and `storageKey` (mirroring an existing one will overwrite its data).
3. Add a tile to `index.html`.
4. Add the page path to the `LOCAL_ASSETS` list in `service_worker.js` and bump `CACHE_NAME`.
5. Add the page to the `COPY` line in `Dockerfile`, and the discipline `id` to `DISCIPLINES` in `server/server.js` (the API rejects unknown disciplines).

If the new discipline needs behaviour the shared engine doesn't yet support (e.g. a new scoring shape), extend `assets/scorer.js` gated by a new config flag rather than forking the engine.

## Future cleanup

Deferred tasks — not urgent, do them only when asked.

- **Remove the Firebase import tool** (the Firebase → server migration was completed 2026-11-13):
  - Delete `migrate.html`, `assets/firebase-migrate.js`, `assets/firebase-config.js`.
  - Drop `migrate.html` from the `COPY` line in `Dockerfile`, then rebuild (`docker compose up -d --build`).
  - Remove the "From the old Firebase cloud sync" paragraph under *Moving existing rounds* in `SELF_HOSTING.md`, and the `migrate.html` entry under *Files* above.
  - Outside the repo: in the Firebase console (Authentication › Settings › Authorized domains), remove any domain added just for the migration.
  - Don't confuse this with `migrateFromStandId` / `migrateFromIndex` in `skeet.html` / `scorer.js` — that's the ESK option-target handling and must stay.
