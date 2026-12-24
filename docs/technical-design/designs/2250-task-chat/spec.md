# Task chat as a real agent chat (#2250)

Design only. The owner approves these mocks before any build. Refs #2250.

Open `index.html` for every state. All data is made up.

## Purpose, audience, tone

- **Purpose:** follow what the agent is doing, and answer or steer it.
- **Audience:** people who started or share a task. They know the task, not the
  run engine.
- **Tone:** calm, plain, legible.

## Type, spacing, theme

| Size / line | Use |
| --- | --- |
| 20/28 | full page and index title |
| 16/24 | plan, document and task titles; phone text fields |
| 14/20 | messages, rows, controls |
| 13/20 | composer buttons |
| 12/16 and 12/18 | row state, meta, monospace targets and output |

Gaps and padding sit on a 4 px base. Radius is 4 for code, 6 for rows and
buttons, 8 for cards and the composer, 12 for a person's message. Colors follow
the redesign tokens in `DESIGN.md`, with one light and one dark set chosen by
`prefers-color-scheme`. Each mock adapts at 760 px. Targets are at least 44 px
on phone.

The mocks name Geist first with a system fallback and load nothing. `DESIGN.md`
says the redesign moves to Inter. The build uses whatever `--font-ui` is then;
the mocks do not ask for a font change.

## Layout components

| Part | Built from | Note |
| --- | --- | --- |
| Frame: header, stream, composer | `TaskFrame` | Stream becomes bottom-anchored |
| Task brief, first message | `TaskBrief` | |
| Person and agent messages | `TranscriptMessage` | Name and avatar only with more than two participants |
| Decision line | `TranscriptMessage`, system variant | One quiet line |
| Reasoning | shadcn `Collapsible` | New `ReasoningBlock`: no component shows reasoning today |
| Tool call row | shadcn `Collapsible`, `Skeleton`, `Button` | New `ToolCallRow`: `TurnStatus` shows a loader only |
| Subagent row | `Button` as a link | New `SubagentRow`: opens a thread, not a disclosure |
| Subagent thread | `TaskFrame` stream with a back header | No composer |
| Jump to latest | `Button` | |
| Question and approval cards | `RequestsForYou`, `QuestionAnswer`, `MessageProposals` | Placed where the agent asked |
| Run status line | `NowLineOutlet`, `RunDockOutlet` | One line, "View run", "Stop" |
| Composer | `Composer`, `ModelPicker`, `ToggleGroup` | Plan mode moves here from `TaskMenu` |
| Panel | `ToolPanel` (`Tabs`, `Sheet`) | Adds a Plan tab; keeps the icon tabs |
| Notices | `Notice` | |

The mocks draw panel tabs as words and icons as text characters so the files
stay self-contained. The build keeps the lucide icon tabs and icons.

## Behaviour

### Pinning

- The chat opens at the newest turn. A short thread sits at the bottom.
- The stream follows new output only while the person is at the bottom (within
  48 px).
- Scrolling up releases it. Nothing moves under the reader.
- "Jump to latest" appears, and counts updates that arrived since. Pressing it,
  or scrolling to the bottom, pins again.
- Sending a message pins again.
- Expanding a row keeps that row in place.
- Loading earlier messages keeps the reader's position.

### Reasoning, tool calls, subagents

- "Thought for N seconds" is closed by default. Click, Enter and Space open and
  close it. Over six lines, it shows "Show all reasoning".
- Each tool call is one row: name, short target, state. Click, Enter and Space
  open and close it. Open shows Input and Output. Long output shows the last
  lines and "Show all output". Input and output load when first opened.
- State is always an icon and a word, never color alone.
- Calls are not grouped. Every call is a row, as the owner asked.
- A subagent row shows its task and status, and opens that subagent's messages
  in the chat column with "Back to task chat". The panel stays for task tools.
  Browser Back returns and restores the scroll position. The subagent thread
  pins the same way.

### Questions

A card goes open, selected, sending, then one line that states the answer. A
send error keeps the choice.

An approval card (`question-approval`) has "Read the plan", a note, "Approve"
and "Ask for changes". It collapses to the same one line, such as "You approved
the plan · 10:21". Workflow proposal cards (`MessageProposals`) keep their
current content and actions, placed under the message that made them; they are
not redrawn here.

### Panel

- State is in the `tool` and `item` search parameters. The path stays
  `/tasks/:taskId`. Browser Back closes the item.
- Every open item has "Open full page". It is the only control on an open item
  that leaves the task page. The full page is `panel-full.html`.
- Links to machines, Library, repositories and issues open a new tab and say so.
- On phone the panel is a full-width sheet. The composer stays at the bottom of
  the chat behind it.

## States and copy

| Area | State | Copy | Mock |
| --- | --- | --- | --- |
| Thread | empty | "No messages yet" / "Say what you want done. The agent replies here and shows each step as it works." | `thread-empty` |
| Thread | loading | "Loading the chat…" / "You can write once the chat loads" | `thread-loading` |
| Thread | error | "The chat didn’t load" / "Nothing was lost. Check your connection and try again." / "Try again" | `thread-load-error` |
| Thread | no access | "You can’t see this chat" / "Ask a person who manages this task to add you to it." | `thread-no-access` |
| Thread | earlier | "Loading earlier messages…" | `thread-loading-earlier` |
| Thread | offline | "You’re offline. You can read what has loaded. Your draft is kept." / "Send is off until you’re back online." | `thread-offline` |
| Thread | reconnecting | "Reconnecting… New steps appear when the connection is back." | `thread-reconnecting` |
| Thread | stale | "This chat may be out of date. The last refresh failed." / "Refresh" | `thread-stale` |
| Scroll | pinned | "Agent is working…" | `scroll-pinned` |
| Scroll | released | "Jump to latest" | `scroll-released` |
| Scroll | new activity | "3 new updates · Jump to latest" | `scroll-new-activity` |
| Reasoning | closed, open, long | "Thought for N seconds" / "Show all reasoning" | `reasoning-*` |
| Tool | states | "Running · 14 s", "Done", "Failed · exit 1", "Canceled", "Stopped before it finished." | `tool-running`, `-done`, `-failed`, `-canceled` |
| Tool | detail | "Input", "Output", "Showing the last 10 of 1,204 lines", "Show all output" | `tool-expanded`, `-long-output` |
| Tool | output loading, unavailable, empty | "Loading output…" / "This output couldn’t be loaded." / "This call returned no output." | `tool-output-*` |
| Subagent | states | "Starting", "Working · 3 tool calls", "Waiting for your answer", "Done · 1 min 12 s", "Failed: the preview didn’t start" | `subagent-starting` to `-failed` |
| Subagent | messages | "Back to task chat" / "You’re reading a subagent’s messages. Go back to send a message to the agent." | `subagent-open` |
| Subagent | loading, empty, error | "Loading the subagent’s messages…" / "Nothing from this subagent yet" / "These messages didn’t load" | `subagent-open-*` |
| Question | disabled | "Choose an answer to send." | `question-open` |
| Question | selected, sending | "Send answer" / "Sending…" | `question-selected`, `-sending` |
| Question | error | "Your answer wasn’t sent. Your choice is kept." / "Send again" | `question-send-error` |
| Question | answered | "You answered “…” to “…”" | `question-answered` |
| Question | expired | "This question expired before anyone answered. Send a message if it still matters." | `question-expired` |
| Question | not permitted | "Only the plan approver, Sam, can decide this." | `question-not-permitted` |
| Composer | Agent | "The agent reads this and replies here." | `composer-agent` |
| Composer | Team note | "Only people on this task see this. The agent does not reply." / "No model for notes" / "Post note" | `composer-team-note` |
| Composer | New run | "Starts a new run on this task with your message." / "Start run" | `composer-new-run` |
| Composer | Plan mode | "Plan mode: the agent plans and changes nothing." | `composer-plan-mode` |
| Composer | sending, failed | "Sending…" / "Your message wasn’t sent. It’s still here." | `composer-sending`, `-send-failed` |
| Composer | disabled | "You can read this chat but not send messages. Ask an admin for edit access." | `composer-disabled` |
| Composer | run status | "Building · step 2 of 4 · 3 min" / "View run" / "Stop" | `composer-run-status` |
| Panel | empty | "No files yet" / "Files the agent makes, and files you give it, appear here." | `panel-artifacts-empty` |
| Panel | loading | "Loading…" | `panel-item-loading` |
| Panel | missing | "This item is no longer here" / "It may have been removed or replaced." | `panel-item-missing` |
| Panel | forbidden | "You can’t see this item" / "Ask the person who shared it for access." | `panel-item-forbidden` |

Panel tabs other than the ones drawn keep the empty, loading and error states
they have today.

## Issue tables

### Table 1: what the chat keeps

| Item | Mock |
| --- | --- |
| Task brief | `scroll-pinned` (first message) |
| Messages from people and agents | `thread-loading-earlier` |
| Agent reasoning | `reasoning-*` |
| Questions and approval requests | `question-*` |
| Decisions people made | `thread-loading-earlier`, `scroll-pinned` |
| Run status | `composer-run-status` |
| Send modes | `composer-*` |

The 2026-12-24 direction adds tool call rows and subagent rows to this list.

### Table 2: what leaves the main column

| Item | Panel tab | Mock |
| --- | --- | --- |
| Plan card, workflow plan, plan revision | Plan | `panel-plan` |
| Step review | Run | `panel-step-review` |
| Step list, step output, what a step was given | Run | `panel-run` |
| Stage strip of a content task | Run | `panel-run` |
| Run history and run controls | Run | `panel-run` |
| Content draft and video | Artifacts | `panel-artifacts` |
| Files of a task with no run | Artifacts | `panel-artifacts` |
| Attached and given documents | Artifacts, "Given to the agent" | `panel-artifacts` |

### Table 3: links that leave the page today

| Link | Opens instead | Mock |
| --- | --- | --- |
| `/files/versions/:id` | Document view in Artifacts | `panel-document` |
| `/tasks/:id/artifacts/:id` | Document view in Artifacts | `panel-document` |
| `/tasks/:id` of another task | Task summary in Related | `panel-related-task` |
| `/library/workflows/:id` and `/edit` | Read-only workflow in Related | `panel-related-workflow` |
| `/machines*`, `/library`, repository pages, `/tasks/issues` | New browser tab, marked | `panel-external-links`, `panel-run` |

## Benchmarks

No network or screenshots were available to this design step. Every note below
about another product is **from memory and unverified**. The owner should check
them against the live apps before approving.

| App | Taken | Left | Source |
| --- | --- | --- | --- |
| Claude Code | One line per tool call with name and target; output on demand; a subagent as one entry with its own steps | Terminal styling, keyboard shortcut to expand | Memory, unverified |
| Codex | Quiet collapsed activity rows; reasoning tucked above the answer; a side area for diffs | Folding many calls into one summary line, because the owner wants each call | Memory, unverified |
| T3 Chat | Newest at the bottom, a jump button when scrolled up, collapsible reasoning, composer options inside the box | Model-first header; provider branding | Memory, unverified |
| bb (getbb.app) | Only what the owner's direction states: agent work shown as a stream with the tools beside it | Nothing else claimed | Not seen; no claim from the README or screenshots |

## Decisions

| Decision | Why |
| --- | --- |
| Tool calls and subagents sit in the stream | The 2026-12-24 direction is newer than "tools live in the panel". "Tools" there means the task tools: chat, preview, simulator, changes, checks, artifacts, related, run and plan |
| Subagents open in the chat column | A subagent's messages are a chat. The panel stays free for diffs and files beside it |
| No tool grouping | A grouped line hides the thing the owner said was missing |
| Short threads sit at the bottom | The owner asked for the newest message at the bottom |
| One HTML file per state | Each can be reviewed and linked on its own |
| Send stays in the composer box | Matches the three benchmarks as remembered and the approved session screen |

## Data the build needs

- `packages/contracts/src/coordinator-turn.ts` already has reasoning `text` and
  `durationMs`, so the issue's note that the field is missing is out of date.
- `toolsUsed` holds distinct names only. Each call needs an id, order, name,
  short target, state, start and end times, input and output, read on demand
  and size-capped. Secrets must be redacted before storage.
- Each subagent needs an id, parent call, task, status, failure reason and its
  own messages and calls.
- Rows must arrive while the turn runs, not only with the turn's result.
- Cards need the position in the stream where the agent asked.

## Gaps and open points

- The issue text given to this step stops inside acceptance criterion 5
  ("it is the only control t…") and the issue could not be read. The design
  assumes "that leaves the task page". Any later criteria are not covered.
- The mocks were **not rendered or inspected**: this step had no way to run a
  browser. There is no `screenshots/` folder. Clipping, contrast and focus need
  a visual pass at 1440×900 and 390×844 in light and dark before approval.
- The full page for a step, file, check, task or workflow is that item's
  existing route. `panel-full` draws the document case only.
