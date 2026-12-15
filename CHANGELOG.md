# Changelog

All notable changes to `dsh-task-progress` are documented here. GitHub Releases are created from the matching section of this file by the `Release` workflow.

## [0.10.2] - 2026-12-15

This is the first npm release after 0.8.2 and rolls up all changes from the unpublished 0.9.0, 0.10.1 and 0.10.2 builds. Task Progress is now more than a percentage strip: it is a current-turn enhanced work-steps and progress view. DSH's standard work steps still record what the model executed, while the progress strip and semantic nodes explain what those actions advanced and why; local diagnostics can be opened when you want to inspect the evaluator.

<!-- summary:start -->
- More trustworthy progress: todo plans get stable IDs and an evidence ledger that computes Verified progress deterministically beside the estimate. Reordering no longer invents nodes, and evidence-backed plans skip side-channel evaluation.
- Steadier node evaluation: only identical milestones merge and completed nodes never move backwards. Normal completion closes at 100%; early endings keep the real value; unusable evaluations retry and failures back off per session.
- Lower token use: prompts and inputs are compressed and the output cap is 200 tokens. Evaluation runs only after new activity and the adaptive interval; the default 90,000-token turn budget pauses side-channel calls while local progress continues.
- Local diagnostics are off by default. When enabled, inspect per-turn and per-node tokens and calls, actual prompts, raw reports, parsed results and raw tool events, with provider usage separated from local estimates. Diagnostics stay in local memory.
- The Nodes sidebar has Progress / Enhanced steps / Evidence / Raw steps views; real and unknown DSH events are preserved. Long turns keep up to 500 nodes and fold them by real pixel width.
- Theme-clipped node cards, 0% fill, node collisions and resize issues are fixed, and DSH 0.3.0-rc.2 is supported. The Settings changelog starts collapsed and follows the DSH locale (Chinese or English).
<!-- summary:end -->

### Added

- Enhanced steps and raw fallback: the Nodes sidebar offers Progress / Enhanced steps / Evidence / Raw steps. Expand a semantic node to see the real DSH actions, results and event details behind it. Raw steps keep the original event objects for the current turn, including DSH event types the plugin does not recognize yet, so no fact is lost. DSH's standard and detailed work steps stay available; they are not hidden or taken over.
- Evidence ledger and stable IDs: when a todo list exists, each todo gets a stable evidence ID and the plan gets a version. Reordering changes neither; adding, removing or editing items creates a new version, and removed items keep their history but no longer count toward completion. Each evidence item has a title, acceptance condition, pending / in_progress / done / removed status, transition history, and linked tool calls, tool results and DSH steps. Failed evidence records the fact but never adds progress.
- Verified versus estimated progress: with a todo plan, the bar first shows a verified percentage computed deterministically from completed todos and keeps the model's estimated percentage beside it for comparison. Normal completion still reaches 100% and is not pulled back by unfinished evidence; early endings keep the real percentage. Only turns without a plan fall back to the model estimate, never presenting a guess as exact acceptance.
- Evidence plans skip side-channel evaluation: when a deterministic todo evidence plan exists, the current node, next step and percentage come directly from the local ledger and no side-channel model call is made. Raw events, the node rail and local diagnostics keep working. Turns without a plan use self-reports, side-channel evaluation or the todo fallback.
- Local diagnostics (Settings → Task progress → Local diagnostics): off by default. While hidden, the UI omits per-turn and per-node tokens and call counts, prompts, raw reports, parsed results, raw tool events and raw JSON, and hides the Raw steps tab; Enhanced steps and Evidence are unaffected. When enabled, the turn summary shows side-channel token totals and call counts, including submitted calls that failed or returned an unusable report, and each node gets its own token total and call count. Expanding a node lists each call's actual system + user prompt, raw report, parsed percent / phase / milestone / next / etaMin / anchor, status and error, and input/output/total tokens; long prompts use their own collapsible area. Complete provider usage is labelled "provider usage"; missing usage is labelled "local estimate" and never presented as billing data. Diagnostics stay in local Host and page memory, are never written to the session log, and are filtered to the requested session.
- Token tuning: the system prompt and task, plan, tool-argument, tool-result and todo inputs are length-capped; a normal evaluation input is about 0.7–1.1k tokens. The evaluator accepts short output fields p / ph / m / n / eta / a (legacy long names still work), and the output cap drops from 1200 to 200 tokens. The compact digest carries the current plan, per-tool call counts and the last four tool results (including failures) instead of unnecessary full history. Evaluations run only after new activity and the adaptive interval (about 60 s for the first three minutes, then the default 180 s), so idle turns make no repeated calls; failures back off per session from 60 s, doubling to at most 15 minutes, without slowing other sessions. Each turn has a default tokenBudget of 90000; when it is exhausted, side-channel evaluation pauses while deterministic local progress and the rail continue, and the sidebar shows the pause.
- Long rails: up to 500 nodes are kept per turn with continuous stable seq numbers. Folding uses the strip's real pixel width: close nodes share one counted node on a narrow strip, return to their percentage positions when it grows, and fold again when it shrinks. In a cluster's hover card, each member's label appears in bold primary text between its number and percentage.
- Changelog: the Settings changelog starts collapsed and expands only on "Show changelog / Hide changelog". Its language follows the active DSH locale: Chinese in Chinese locales, English in English and every other locale.

### Changed

- Node evaluation rules: only identical milestone labels merge into one node; a new historical node must strictly exceed completed progress, while equal, catch-up or downward estimates only update current activity and add no duplicate node. The open node may dip below completed history to request a history rescale, while completed percentages never move backwards; inverted rails from older builds are repaired with a correction record. Milestones with a numeric prefix or a one-character difference still count as different work.
- Completion and early ending: a normal completion closes the last node at 100%, matching the large percentage and the Nodes page; early ending or a genuine downward revision keeps the real percentage. An early-ended turn keeps its newest model checkpoint, real fill ceiling and sole-node percentage; max-tokens alone no longer marks it early-ended. Progress precedence is "verified evidence > fresh self-report within 3 minutes > side-channel evaluation > todo fallback"; when no trustworthy source exists, "Evaluating" is shown instead of an invented number.
- Smarter evaluation cadence: the digest includes the turn's first plan, per-tool call counts and the last four tool results (including failures), so estimates rely on what tools actually returned. A nearly unchanged percentage with a related milestone only updates the open node; a new node needs new activity plus a clearly different milestone; idle turns reuse the last estimate. Consecutive failures back off for that session only from 60 s, doubling to a 15-minute cap.
- Simple-task mode: the Host alone decides whether a turn is simple (no tool call, no progress report, short text and duration). It still works with the side-channel judge disabled; while the Host flag is pending or the request fails, the Client uses the same thresholds as a local fallback. Quick questions spend no evaluation tokens and do not flash a progress rail. Projection stateVersion advances to 5 so replaying older session logs recovers early-ending state correctly.
- Only the session you are viewing is refreshed: the judgements route returns rails, diagnostics and evidence only for explicitly subscribed sessions. After switching from session A to B, a late response from A is discarded and cannot overwrite B. When a new projection arrives before the Host catches up, the previous rail, raw steps and diagnostics hide until it does; historical sessions without a projection can still open their retained rail.
- Ready for DSH 0.3.0-rc.2: after upgrading DSH, the old connection check and { when } tool registration no longer worked, blocking the data routes and potentially losing report_progress's per-turn, per-step visibility. This release declares engines.dsh as ^0.3.0-rc.2, uses the current WebServer auth: 'required' plus an owner-Peer check for the judgements and settings routes, and includes a per-Agent tool registry through ctx.tools.include() so report_progress appears in the turns and steps where it belongs and still honors minStep.

### Fixed

- Real tool results can move evaluation forward: real Host tool results carrying turn/step could be ignored, leaving evaluation stuck on old activity or counting an unusable evaluation as successful. They now count as new activity, and unusable evaluations retry.
- Node cards read clearly in light and dark themes: cards could be clipped by theme containers or show the wrong colors after a theme switch. They now render in a viewport-level layer and read the active theme around the node on every hover, so both light and dark cards are readable. The v0.8.0 overlay/border-l1 palette, original shadow and unblurred texture are restored; the Settings preview uses the same path, and tooltips reposition when content changes.
- Fill and node positions are accurate: a 0% turn no longer paints a 2% minimum fill, and the fill always equals the current percentage. The current node sits centered at the fill head, edge nodes stay inside the rail, and track hover grows only vertically. ResizeObserver now follows the bar's actual mount lifecycle when layout changes, keeping node collisions and endpoint positions corrected.

## [0.8.2] - 2026-11-26

### Changed

- The plugin detail document that DSH's Plugins page shows is refreshed for 0.8.x — node appearance, stable numbers, clustering, correction history, subagent rails and the remaining-time range are all covered.
- Both detail documents now embed the two preview images with paths relative to the package (`images/scene-progress.png` and `images/scene-completed.png`), so the detail page can render them from the installed plugin or from the npm CDN copy.
- The scene mockup page in `docs/mockups` is regenerated from the same CSS scenes used for the preview images.

## [0.8.1] - 2026-11-26

### Fixed

- The node-count badge on the expanded-list button (and the Right Sidebar header) now shows the turn's true node total from the stable `seq`; the retained rail's 100-node limit no longer caps the number.

### Changed

- The running node now keeps a 1px gap from the rail (a 1px background ring before its glow), so its edge no longer blends into the bar.

## [0.8.0] - 2026-11-25

### Added

- Settings → Task progress: a node-size control (4–16 px) and four node colors — finished node edge and center, running node edge and center.
- The running node carries a slow pulse ripple.
- Node numbers use a stable `seq` from the Host, so they keep counting after the 100-node trim instead of restarting at 0.
- A crowded rail groups nodes that share a narrow percent window into one counted node; hovering it lists the members instead of pushing dots outside the rail.
- Finished sessions keep their rail (bounded cache of 400), so opening a finished subagent still shows the nodes it recorded; the sweep now samples every 4 s and closes a retained rail at the last time that session was seen.
- The Right Sidebar total duration is computed from the rail's own turn clock and only appears when a rail exists, so a completed task keeps a fixed total instead of growing.

### Changed

- Node size now defaults to 6 px (was 8).
- The finished-node center and the running-node edge default to the bar color; their Settings rows show that color as a swatch and say "same as the bar".
- Hovering a node no longer enlarges the strip; the bar grows only when the pointer is on the rail itself.
- Nodes keep their own size and stay centered on the rail, so a node smaller than a tall bar sits inside the bar instead of matching its height.

### Fixed

- The running node's edge no longer follows the finished node's ring color: its border, glow and pulse all use the running-edge color.

## [0.7.0] - 2026-11-24

### Added

- Completed nodes carry their final percentage: in the bar's hover card, in the expanded node list, and on the Right Sidebar cards.
- The Right Sidebar card for a completed node replaces the "Done" badge with its percentage; expanding it shows the correction history — "无需矫正" when nothing was rescaled, or "已矫正 N 次" followed by one "第 X 次矫正，校正前 A%，矫正后 B%" line per rescale.
- The Right Sidebar header shows the task's total duration next to the node count, formatted with only the units actually used (for example "14分51秒" or "1时14分51秒").
- The remaining-time estimate is now a range around the evaluator's estimate (for example `约 4–7 分钟`); the span is capped at twice the range's average.

### Changed

- Node 0 is always shown at 0%: it covers the time before any work was recorded, when only the task description was known.
- The stale hint no longer fades the whole strip: when no checkpoint has arrived for 90 seconds only the text row dims, while the bar and its nodes stay fully opaque.

## [0.6.2] - 2026-11-22

### Changed

- The current/next-step text under the progress strip now uses the Harness `Tooltip` (shown only when the text is actually clipped).
- The session row's progress ring is thicker: 2.25px stroke instead of 1.75px.

### Fixed

- The side-channel evaluator's auxiliary model call now declares its `purpose` (`task-progress-judge`), following the same shape as DSH's own auxiliary model calls, so it is not indistinguishable from an ordinary conversation request on that session.
- Simple-task character tracking stops once a turn calls a tool or reports progress, so a normal task's `taskProgress` projection no longer republishes the session row on every message.

## [0.6.1] - 2026-11-21

### Added

- Hybrid history rescale for the node rail. When the newest milestone's percentage does not rise above the previous one, the Host attaches the turn's node list to its next side-channel evaluation and asks the model for an `anchor` — the share of the revised plan the completed work represents — then proportionally rescales the completed nodes onto it. The ordinary evaluator call is unchanged; only a rescale request carries the extra list, and attempts are rate-limited (`rescore: auto|off`, `rescoreIntervalMs`, default 120s). Without an anchor the rail keeps the local monotonic hold.

### Changed

- Nodes sit at the percentage recorded when their step closed instead of being spread evenly across the rail by node count. When a re-estimate lowers the percentage, the affected nodes hold the highest percentage seen so far and spread toward the next node, so a later node never sits left of an earlier one (the old "node 9 next to the head" symptom cannot return). Positions stay clamped to the bar and the fill head, and a finished turn no longer stretches the rail to 100%.

### Fixed

- The simple-task line no longer flashes at the start of a turn: while the model has not answered yet and has not called a tool, the strip stays hidden instead of showing `✓ 简单任务，无需评估` and then switching to a progress bar when the first token is slow.

## [0.6.0] - 2026-11-20

### Added

- Simple-task mode. A turn with no tool call, no `report_progress`, short text and a short duration is not evaluated and gets no node rail: the strip shows one quiet `✓ 简单任务，无需评估` line, and the sidebar ring, footer glyph and node page stay hidden. The Settings page configures the switch (`auto` / `off`) and both thresholds, and the Host receives them over `POST /api/dsh-task-progress/settings` so its sweep skips the evaluator entirely. A later tool call switches the turn back to normal progress.
- Session icons now use the Harness `Tooltip` from `@deepseek-ai/dsh-client-ui-primitives` (footer glyph, sidebar ring, node-list toggle), with the native title as the fallback.

### Changed

- The right sidebar node cards inherit the Harness theme font family and size instead of a fixed 11px.
- Settings gained a card for simple tasks: the group sits below the live preview under the title **简单任务模式**, with the Harness `Switch` primitive on the title row (black track, white thumb) and inline duration/character fields.
- The Settings heading is larger and shows the running plugin version on the right; the Host reads its own `package.json` and ships the version on the read-only route, so the badge follows every release.
- The progress bar's hover state now scales the whole bar slightly (`scale(1.015)`) instead of only stretching its height; vertical growth is softened (`scaleY(1.9)` → `scaleY(1.5)`) and a layered white glow plus an inner top highlight give the pill more material. The Settings preview mirrors the same effect.

### Fixed

- Node positions stay honest: when a re-estimate makes the recorded percentages out of order, the rail lays the completed nodes out evenly across the filled span (no old node next to the head), a finished turn stretches its rail to the full 100%, and dots are kept inside the rail ends.

## [0.5.13] - 2026-11-19

### Fixed

- The node rail stays in completion order. A downward re-estimate used to place later nodes left of earlier ones, so the last completed node before the head could be an old one (node 9 while node 18 was current) and a node from an earlier, higher estimate vanished. Every completed node now stays on the rail, positions are monotonic and capped at the fill head, and a run lifted by a re-estimate spreads across the space up to the next node.

## [0.5.12] - 2026-11-17

### Changed

- Published as `@deepslacker/dsh-task-progress`. `dsh-task-progress` on npm belongs to an unrelated package, so the plugin now ships under its author's scope; `client.js`'s module id and the `cordis.patch.yml` row name follow the new package name.

### Added

- Registry installs: devices install from npm and the Plugins page offers version updates (`BundleInfo.update === 'registry'`), which a `link:` install never shows.

## [0.5.11] - 2026-11-17

### Changed

- The **Task progress** entry in the DSH Settings navigation now shows the custom progress glyph. It is registered through `settings.section.icon` with the same id as `settings.section`; replacing `icon.svg` alone only changed the plugin-list icon.

## [0.5.10] - 2026-11-17

### Changed

- The completed-task glyph in a reply footer now sits after the context action and before the branch action, instead of after the usage/time. The extra action uses a high slot order so it stays the last extra action.

## [0.5.9] - 2026-11-17

> 0.5.8 was an unreleased internal build; 0.5.9 supersedes it.

### Added

- A gray progress glyph in the footer of the latest completed reply. It opens the **Nodes** tab in the Right Sidebar.
- A Right Sidebar **Nodes** tab that shows every node of the completed task as a card in time order: status, label, phase, duration and finish time.
- New plugin icon (`icon.svg`), using the custom progress glyph.

### Changed

- Completed turn rails are retained until the next turn's first observation (previously deleted 60 seconds after `turn/end`).
- The footer glyph and the Right Sidebar panel mark the last node as completed as soon as `taskProgress.done` arrives, even before the Host's next sweep.

## [0.5.7] - 2026-11-17

### Added

- A **Node list font size** option in Settings → Task progress (9–24 px, default 11), also configurable as `listFontSize` and `--dtp-list-font-size`.

### Changed

- The expanded node list now has a fixed 180 px height and scrolls internally, so it no longer changes the composer's layout as nodes arrive.

## [0.5.6] - 2026-11-17

### Added

- An expandable node list at the left of the second row, with a count badge: the current node first, then every completed node in time order.
- An interactive Settings preview: hovering the bar enlarges it and hovering a sample node opens its detail card.

### Fixed

- Clicking a bar node no longer leaves the bar enlarged after the pointer leaves (removed the sticky `:focus-within` scale and prevented mouse-down focus).

## [0.5.5] - 2026-11-17

### Fixed

- The browser half's `__ModuleLoader__.load` id now equals the package name, so the Host cannot silently skip the client half.
- Install docs and config examples use the public package name `dsh-task-progress`.

## [0.5.4] - 2026-11-16

### Fixed

- Bar nodes are sorted by their last-seen percentage.
- Coincident nodes are nudged apart so each one remains hoverable.

## [0.5.3] - 2026-11-16

### Changed

- Milestones are named nodes in the UI and docs.
- Nodes are numbered from 0 and completed nodes beyond the current fill are hidden until progress catches up.

## [0.5.2] - 2026-11-16

### Fixed

- Step timing starts at the first observation instead of turn start.
- Phase fallback when a judge result omits the phase.

## [0.5.0] - 2026-11-16

### Added

- Per-turn node rail in the composer, progress ring on the session row, the `report_progress` tool, and the side-channel evaluator.
