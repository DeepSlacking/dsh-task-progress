# dsh-task-progress · Session Task Progress

[中文](README.md) · English

An **enhanced work-steps and progress view** for the current DeepSeek Harness (DSH) turn: it keeps the progress strip and semantic nodes, and uses real events to show what the model did, what it is doing and what comes next.

![dsh-task-progress](https://img.shields.io/badge/DSH-0.3.0--rc.2-4176e6) ![license](https://img.shields.io/badge/license-MIT-green)

## Positioning and scope

The plugin turns the current turn into a reviewable progress and work-steps view: the strip, nodes and durations answer "how far"; the Progress, Enhanced steps, Evidence and Raw steps views answer "what happened and why". A todo plan gives verified progress from an evidence ledger; when you need to check the evaluator, off-by-default local diagnostics show its basis and token use.

- **In scope**: the current turn's progress strip, node rail and session/reply entry points; the four Nodes-sidebar views; stable todo IDs, plan versions, acceptance conditions and verified-versus-estimated progress; simple tasks, appearance settings, off-by-default local diagnostics and the token budget; the Settings changelog.
- **Out of scope**: cross-turn goals or project milestone management; hiding, disabling or taking over DSH's standard/detailed work steps; treating a model estimate as verified acceptance or a local token estimate as billing evidence. Nodes, evidence, statistics and diagnostics all belong to the current turn only.

## Scene previews

Two illustrations of a fictional task (no real conversation content).

**In progress:** several completed nodes and one current node on the bar; hovering a node opens its detail card, and the node list is expanded below.

![In-progress node rail, node card and expanded list](https://raw.githubusercontent.com/DeepSlacking/dsh-task-progress/main/docs/images/scene-progress.png)

**Completed:** after the reply is final, the gray node glyph in the reply footer (after the context action, before the branch) opens the Right Sidebar, which lists every node as a card in time order.

![Completed-task footer glyph and right-sidebar node cards](https://raw.githubusercontent.com/DeepSlacking/dsh-task-progress/main/docs/images/scene-completed.png)

## Features

| Where | What it shows |
| --- | --- |
| Above the composer (`conversation.input.dock`) | Two rows: the first has the bar, the percentage and this turn's nodes; the second has the phase, current node, next step and estimated time range range left. Width follows the chat content area (the host's `--dsh-chat-content-width`) and tracks resizing |
| On the session row (`sidebar.session.row.trailing`) | A small ring and percentage next to the timestamp, colored like the bar; shown only for a running, non-empty, non-subagent session that has an estimate |
| In a completed reply's footer (`conversation.chat.assistant-actions`) | After the model's reply is final, a gray progress glyph after the context action and before the branch action; only on the latest completed turn |
| Right Sidebar (`sidebar.right.pane.tab`) | Clicking that glyph opens a **Nodes** card page: every node of the task in time order, with durations |

It appears only while a session runs and lingers briefly after it ends; history and idle sessions show nothing. A turn that ends early (aborted by the user, timed out, or failed) keeps its last percentage and is labelled **Ended early** instead of jumping to 100%; the finished node panel carries the same label. The large percentage is always **this turn's** 0–100% and never accumulates across turns.

### Nodes for the current turn

Nodes belong to the current turn only and do not record earlier turns:

- Whenever model self-report or the side-channel evaluator names a new "current node", the previous node counts as finished and leaves a **filled node** at the percentage where it was last seen. An identical label updates the open node. A changed label closes history only when the current node is already beyond completed history and the new observation advances it again; equal, catch-up or downward estimates only update current activity. The Host asks again after new turn activity (a tool call, tool result or assistant output); an idle turn reuses its last estimate.
- The current node is an **outlined node** at the bar's current percentage.
- The running node carries a slow pulse ripple (disabled by the system's reduced-motion preference).
- Hovering any node opens a detail card: which node, finished / in progress, its **final percentage**, label and phase; finished nodes show the completion time and how long that segment took (from appearing to being replaced), the current node shows elapsed time and the *next step*.
- Nodes are Tab-focusable and show the same detail on focus.
- Up to **500** nodes are kept per turn; the strip folds nodes by its real pixel width — close nodes share one counted node on a short strip and return to their own positions when it grows.
- A normally completed turn always closes its last node at **100%** and records the correction, matching the large percentage and Sidebar completion state. Early-ended turns keep their last real percentage. This scope is the current turn only, never the overall goal of a cross-turn conversation.
- A counted cluster's hover card shows each member's label in **bold primary text** between its number and percentage.
- Nodes are numbered from **0**: the first finished node is "Node 0", with the current node next. Node 0 is always 0%: it covers the time before any work was recorded, when only the task description was known (on a normally completed turn it closes at 100% if it is the only node). Completed percentages never drop, and inversions in older completed history are repaired with a correction record. The open node keeps the newest real estimate, including a drop below the previous completed node, so history rescaling cannot lose that estimate.
- Node numbers come from the Host's stable `seq`: they keep counting after the retained window (500 nodes) instead of restarting at 0; a counted node's hover card lists its members.
- Subagent sessions record a rail too: the Host samples every 4 s and keeps finished sessions' rails (bounded to 400), so opening a finished subagent still shows its nodes.
- Close nodes fold into a counted node on a short strip and unfold as the strip grows, so none is pushed outside the rail.
- Completed nodes stay on the rail at the percentage recorded when they closed — never spread evenly by node count. When the newest node's percentage does not rise above the previous one (≤), the Host attaches the turn's node list to its next side-channel evaluation and asks the model for the share of the current plan already completed (an anchor); the completed nodes are then rescaled onto it proportionally. Without an anchor the rail falls back to the local monotonic hold, so nodes never invert. Positions stay clamped to the bar and the current fill. The correction costs no extra request: it rides on the existing evaluator call, and only the request that detected a drop carries the node list.

The rail is maintained in the host's evaluator memory (it observes the effective node every 4 seconds), so nodes survive a page reload and reset on the next turn. When a turn ends, the last node is closed at `turn/end` and stays visible briefly.

### Node list

The leftmost control on the second row is a **Nodes** button with a count badge. Opening it expands the turn's full node list:

- the current node first (`Node N [In progress]: detail · phase · elapsed`);
- below a separator, every completed node in time order (`Node 0 [Done]: final percentage · detail · phase · duration · finished at`), numbered from 0; the list shows the final, corrected percentage only;
- the list has a **fixed 180px height** and scrolls inside itself; click the button again to collapse it. The badge is the total number of nodes this turn.

The list and the rail carry the same completed nodes.

### Simple tasks

A turn with no tool call, no `report_progress` call, and short text and duration counts as a **simple task** (defaults: at most 30 seconds, at most 1200 characters combined):

- the Host skips the side-channel evaluator: no evaluation tokens and no node rail;
- the strip shows one quiet line, `✓ Simple task, no evaluation needed`, only after the model has started answering (or the turn ends) — a slow first token no longer flashes it before switching to the progress bar;
- the sidebar ring, the footer glyph and the Nodes page stay hidden;
- a later tool call switches the turn back to normal progress automatically.

The switch and both thresholds live in **Settings → Task progress → Simple tasks**. Disabling the side-channel judge does not disable simple-task mode; the client uses the same thresholds as a fallback until the Host flag arrives or when the request fails.

### Enhanced steps and raw fallback

The progress bar and current-turn semantic nodes remain. The Nodes sidebar now offers four views:

- **Progress**: existing percentages, nodes, durations, corrections and local token totals;
- **Enhanced steps**: expand a semantic node to inspect its linked raw actions, outcomes and original event details;
- **Evidence**: stable node IDs, acceptance conditions, state transitions and evidence details;
- **Raw steps**: a chronological list of current-turn DSH events, including unknown events and their original objects.

With a todo plan, content receives a stable ID: reordering preserves it, while edits change the plan version. Completed items deterministically produce the verified percentage alongside the model estimate. Evidence-backed turns skip the side-channel evaluator entirely; turns without a plan retain the estimate fallback. Normal completion stays at 100%, while incomplete acceptance remains visible in Evidence.

Facts always come from the committed DSH event log; evaluation never rewrites them. This change does not hide or disable DSH's standard/detailed work steps. Enable Local diagnostics in Settings to access the Raw steps fallback. Scope remains the current turn only. See [docs/STATUS.md](docs/STATUS.md) for scope and implementation status.

### Local token diagnostics (temporary)

For local evaluation and testing, still scoped to the current turn only. It is off by default and enabled explicitly in Settings. The Nodes header shows total side-channel tokens and calls; each node card shows its own tokens. Expanding a node exposes the submitted system + user prompt, raw report and parsed progress for each evaluation.

Complete provider usage is labelled **provider usage**; otherwise the total is a **local estimate**, not billing evidence. Prompts may contain task text and tool results. They stay only in local Host and page memory and are not written to the session log. This temporary capability is now explicitly opt-in; disabling it hides tokens, prompts, reports and raw tool events.

The row setting `tokenBudget` limits side-channel evaluation per turn (default 90,000). Reaching the estimated budget stops model calls while deterministic local progress continues.

### Completed-task entry

Once the reply is final and this is the latest turn, the completed message's action row (`conversation.chat.assistant-actions`) shows a **gray** progress glyph after the context action and before the branch action. It is not repeated on older turns; only the latest completed turn carries it. Clicking it:

- opens the Right Sidebar on a tab named **Nodes** with the same glyph in its title;
- shows every node of `rails[sessionId]` as a card in time order: number, **percentage badge** (an in-progress card says so instead), label, phase, duration and finish time; the header carries the node count and the task's total duration using only the units actually used (e.g. `14分51秒`); expanding a completed card shows its correction history — "无需矫正" when nothing moved it, otherwise "已矫正 N 次" and one "第 X 次矫正，校正前 A%，矫正后 B%" line per rescale;
- the Host keeps the completed turn's rail until the next turn's first observation, and the client marks the last node done as soon as `taskProgress.done` arrives, even before the next Host sweep.

The plugin icon (the one shown under Settings → Plugins) is `icon.svg`; the **Task progress** icon in the Settings navigation is registered through the `settings.section.icon` slot (same id as `settings.section`), so the Settings page shows the same glyph too.



## Where the number comes from

The evaluator is always **the session's own model**, through two channels:

1. **In-session tool `report_progress`** (preferred): `percent`, `phase` (plan / execute / verify / deliver), `milestone`, optional `next`, `eta_min`, `revised`. The tool description pins a scale: 0 not started, 25 plan settled, 50 half the work done, 75 verifying, 100 delivered and verified.
2. **Side-channel evaluator** (fallback): models often ignore such "telemetry" tools, so while a turn is open and the last self-report is stale, the host sends one short request on the session's current model route. The input is a compressed digest of **this turn only** (user request, plan, todos, last 4 tool calls, per-tool counts, the last 4 tool results including failures, last assistant output, minutes elapsed), capped at ~1.1k tokens; input and output use compact JSON fields; the exact submitted content is inspectable in local diagnostics. The cadence adapts to turn age: about 60 s for the first three minutes, then `judgeIntervalMs` (default 180 s); the evaluator is only asked again after new turn activity. Results live in memory and the page reads them every 2 seconds from a read-only route. Node rails are returned only for sessions with an active subscription, rather than polling every retained session in full.

Merge priority: **fresh model self-report (within 3 minutes) > side-channel evaluation > todo ratio > nothing**. When none exists the bar shows "evaluating" and elapsed time instead of inventing a number. The node rail uses the same priority to pick the node on display.

## Install

Option 1 (npm, recommended — the Plugins page then offers version updates):

```text
Plugins -> Add plugin -> @deepslacker/dsh-task-progress -> pick a version -> install -> restart DSH
```

or from the profile directory:

```bash
cd C:/Users/<you>/.dsh/profiles/desktop
pnpm add @deepslacker/dsh-task-progress@latest
```

Option 2 (local directory, for development):

```text
plugin_manager action=install_bundle target=D:\DSH-workspace\dsh-task-progress
```

Option 3 (manual, in the profile directory):

```bash
cd C:/Users/<you>/.dsh/profiles/desktop
npm install "file:D:/DSH-workspace/dsh-task-progress"
# then add "@deepslacker/dsh-task-progress" to dsh.profile.bundles in package.json,
# and add a row to cordis.patch.yml:
#   - insert:
#       - id: task-progress
#         name: @deepslacker/dsh-task-progress
```

Restart the DSH desktop app afterwards to load the plugin.

### Update

When the Plugins page shows "N plugin updates available", open this plugin -> version section -> pick the new version -> update, then restart DSH. Only bundles installed from a registry get that notice; a `link:` install never does.

## Appearance

**Settings → Task progress** offers these options, applied immediately and stored in the browser's localStorage:

- Bar height: 2–24 px, default 6
- Bar color: any CSS color (`#hex`, `rgb()`, `var(--x)`); empty follows the theme accent. Also used by the sidebar ring and the nodes
- Caption font size: 9–24 px, default 12
- Node list font size: 9–24 px, default 11 (the composer's expanded list); the Right Sidebar node cards carry no fixed size and inherit the Harness theme font and size
- Node size: 4–16 px, default 6; nodes stay vertically centered and sit inside the rail when smaller than the bar
- Node colors: finished edge/center and running edge/center (four settings); the finished center and running edge default to the bar color (shown as a swatch next to the control), while the others follow the background
- Simple tasks: switch, max duration, max characters (see above)

Precedence: **settings page > row config > theme default**. Row config lives in the profile's `cordis.patch.yml`:

```yaml
- id: task-progress
  name: dsh-task-progress
  config:
    barHeight: 8
    barColor: '#7c5cff'
    textFontSize: 14
    simpleMode: auto
    simpleSeconds: 30
    simpleChars: 1200
    rescore: auto
    rescoreIntervalMs: 120000
    tokenBudget: 90000
```

Other fields: `enableTool`, `minStep`, `todoBaseline`, `judge`, `judgeIntervalMs`, `simpleMode`, `simpleSeconds`, `simpleChars`, `rescore`, `rescoreIntervalMs`, `tokenBudget` (reload the plugin after changing them); appearance can also be set in row config as `barHeight` / `barColor` / `textFontSize` / `listFontSize`. You can also set the CSS variables `--dtp-bar-height` / `--dtp-bar-color` / `--dtp-font-size` / `--dtp-list-font-size`. The section ends with a live preview (one completed node and the current node): hovering the bar grows it, and hovering a node opens its detail card.

## Layout

```text
dsh-task-progress/
├─ package.json       dsh manifest: bundle patch + client platform/injection order
├─ cordis.patch.yml   a single insert host row
├─ index.js           Host half: projection, side-channel evaluator, node observation, read-only route
├─ lib/progress.js    progress merging and the todo fallback
├─ lib/agent-tools.js local per-Agent tool registry for the current ctx.tools.include()
├─ lib/judge.js       evaluator digest and JSON contract
├─ lib/steps.js       node rail reducer (latest 500 nodes per turn)
├─ lib/worksteps.js   current-turn raw-event normalization and fact preservation
├─ lib/evidence.js    stable todo IDs, evidence ledger and verified progress
├─ lib/telemetry.js   local token usage/estimation and aggregation
├─ client.js          browser half: bar, nodes, sidebar ring, settings page
├─ locale/{zh,en}.json titles/descriptions shown by the plugin manager
├─ docs/              design and implementation notes
└─ test/              node --test unit tests
```

## Cost and limits

- Tool schema is about 150–200 tokens per request (`minStep` can raise it).
- Each side-channel evaluation: ~700–1100 input tokens, output capped at 1.2k (usually a few dozen); the cadence adapts to turn age (about 60 s for the first three minutes, then `judgeIntervalMs`, default 180 s) and only runs after new turn activity, and it is skipped entirely while a model self-report is fresh. Consecutive failures back off per session (from 60 s, doubling, capped at 15 minutes) and never pause other sessions.
- The percentage is the model's judgement, not a measurement, and may be optimistic; the scale, `revised` and the side-channel check only mitigate that. The evaluator sees this turn's digest only, not the code.

## Releases

Version history lives in [CHANGELOG.md](CHANGELOG.md) (English, used for releases) and [CHANGELOG.zh.md](CHANGELOG.zh.md) (Chinese, shown by Settings in Chinese locales). GitHub Releases are created by `.github/workflows/release.yml` when `main` is pushed:

1. Set the new version in `package.json`'s `version`.
2. Add a `## [x.y.z] - YYYY-MM-DD` section at the top of `CHANGELOG.md`, with `### Added` / `### Changed` / `### Fixed` as needed.
3. Add the matching Chinese section at the top of `CHANGELOG.zh.md` for the Settings changelog in Chinese DSH locales.
4. Commit and push to `main`. When the version has no `vx.y.z` release yet, the workflow creates the tag and Release from that CHANGELOG section; an unchanged version is skipped.

Manual: `gh release create vx.y.z --target <commit> --title vx.y.z --notes-file <(node scripts/changelog-section.mjs x.y.z)`.

Releases: https://github.com/DeepSlacking/dsh-task-progress/releases

## License

MIT License, Copyright (c) 2026 dsh-task-progress contributors.

Free to use, modify and redistribute under the MIT license; see [LICENSE](LICENSE) for the full text.
