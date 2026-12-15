# Task progress

Shows, in the conversation and the sidebar, how far the running task has got: the bar, the turn's nodes, the current node and next step, the remaining-time range, and the finished node history.

This is an **enhanced work-steps and progress view for the current DSH turn**: real DSH events explain what the model did, is doing and will do next; a todo plan provides verified progress from an evidence ledger, and off-by-default local diagnostics let you check the evaluator's basis and token use. Scope is the current turn only. The plugin neither hides nor takes over DSH's standard work steps, and it is not a cross-turn goal manager.

![In-progress node rail, hover card and node list](images/scene-progress.png)

![Completed-task footer glyph and right-sidebar node cards](images/scene-completed.png)

## Where it appears

- **Above the composer** (`conversation.input.dock`): two rows. The first carries the bar, its percentage and the turn's nodes; the second carries the phase, the current node, the next step and the remaining-time range. It appears only while the session runs and lingers briefly after the turn ends.
- **On the session row** (`sidebar.session.row.trailing`): a small ring and percentage, only for a running, estimated, non-subagent session.
- **In a finished reply** (`conversation.chat.assistant-actions`): after the latest turn finishes, a grey progress glyph sits after the context action and before the branch action; it opens the Right Sidebar.
- **Right Sidebar** (`sidebar.right.pane.tab`): the turn's node cards in time order.

## Where the progress comes from

- The session's own model can call `report_progress` when it finishes a node: percentage, phase, current node, next step, remaining estimate.
- When it does not, the Host scans every 4 s and fills in the missing nodes from a side-channel evaluation of the same model. The cadence adapts to turn age: about 60 s for the first three minutes, then `judgeIntervalMs` (default 180 s); the evaluator is only asked again after new turn activity, and an idle turn reuses its last estimate. The digest includes the plan, per-tool counts and recent tool results (including failures), so estimates can rely on evidence instead of narration.
- While neither has produced a result the strip stays hidden — it never guesses or flashes.

The large percentage is always the **open turn's own 0–100%**; it does not accumulate across turns. A turn that ends early (aborted, timed out or failed) keeps its last percentage and is labelled **Ended early** instead of jumping to 100%.

## Nodes for the turn

- When a new node appears, the previous one leaves a filled node at the last percentage it was seen at; the current node is the outlined node at the current percentage, carrying a slow pulse ripple. An identical label updates the current node. A changed label adds history only after the current node is beyond completed history and the new observation advances it again; equal or downward estimates update current activity only. The current node still keeps its newest real estimate.
- Hovering a node shows its number, final percentage, text, phase, duration (or elapsed time) and finish time.
- Node numbers are assigned by the Host and keep increasing: the rail keeps up to 500 nodes, but numbers never restart. Node 0 is fixed at 0% — it exists before any real work.
- Crowded nodes are grouped into counted nodes by the strip's real pixel width (folded on a short strip, unfolded again as it grows); hovering lists the members, and dots never leave the rail.
- The "节点 N" button on the second row expands the list: the current node first, then the finished nodes in time order (number, percentage, phase, duration, finish time); the list is 180 px tall and scrolls internally.
- Node appearance is configurable in **Settings → Task progress**: node size 4–16 px and four colors — finished edge/center and running edge/center. The finished center and running edge follow the bar color by default.

## History rescales and corrections

- When a new node's percentage is not higher than the previous one, the Host asks the evaluator for an anchor and rescales completed history proportionally (rate-limited to one attempt per 120 s), while preserving the current node's real estimate.
- Each rescale is recorded per node: the original percentage, the correction count, and every "before → after" pair.
- Expanding a finished card in the Right Sidebar shows "无需矫正" when nothing moved it, or "已矫正 N 次" followed by one line per correction.

## Right Sidebar

- Header: node count and the task's total duration. The duration uses only the units actually used (for example `14分51秒`, `1时14分51秒`), comes from the rail's own start/end clock, is fixed once the turn ends, and is hidden when there is no rail.
- Cards: node number, final-percentage badge, duration, text and finish time; expanding a finished card reveals its correction history.
- Card colors and percentage badges share the strip's theme.

## Subagents

- Subagent sessions record a rail too. The Host samples every 4 s and keeps finished sessions' rails (up to 400), so opening a finished subagent still shows the nodes it recorded.

## Simple tasks

A turn with no tool calls, no node reports, and elapsed time and character count below the thresholds is treated as a simple task: no evaluator call and no strip, just one quiet line "简单任务，无需评估" once the model starts answering. The thresholds live in **Settings → Task progress → Simple tasks**.

## Enhanced steps and raw fallback

The Nodes sidebar switches among Progress, Enhanced steps, Evidence and Raw steps. The evidence ledger derives stable IDs and acceptance states from current-turn todos, then computes verified progress deterministically. Reordering preserves the plan version; content edits create a new one. Enhanced steps link current-turn DSH actions and outcomes to each semantic node by time. Raw steps preserve every original event object, including new event types the plugin does not yet recognize. DSH's standard work steps remain available, and scope stays within the current turn.

Local diagnostics are off by default. Enabling them reveals tokens, prompts, reports and raw tool events. Settings also show a short summary of the current version (the full Chinese/English changelogs ship with the npm package and GitHub Release), collapsed by default with an expand/collapse control. It reads the active DSH locale: Chinese locales get the Chinese summary, while English and every other locale get the English summary. See [STATUS.md](STATUS.md) for scope and implementation status.

## Known limits

- Rails live in Host process memory: a page refresh keeps them, but after DSH restarts the nodes of earlier turns are gone.
- Temporary local diagnostics expose per-node and turn-total tokens plus submitted prompts, raw reports and parsed progress. Incomplete provider usage is explicitly labelled as a local estimate. Prompts stay only in local Host and page memory and cover the current turn only.
- A turn keeps up to 500 nodes (stable numbers and the total are unaffected); older nodes are no longer drawn individually. The strip folds or unfolds nodes by its real pixel width.
