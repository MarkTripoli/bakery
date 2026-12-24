# Task page tool panel (#2414)

Design only. Nothing here is implemented or tested. **No build PR merges until
the owner approves these mocks.**

Open [index.html](index.html) for every mock.

## What has not been checked

- The mocks have **not been rendered or screenshotted**. They were written with
  file tools only. Layout, clipping and contrast at 1440×900, 390×844 and the
  320 px minimum panel width are unverified, in both themes.
- **bb and the Codex side panel were not opened.** No network was available, so
  nothing here is claimed from either product. See [Benchmarks](#benchmarks).

## Purpose, audience, tone

- Purpose: use a tool beside a task without leaving its chat.
- Audience: people directing agents, who know the task but not every tool.
- Tone: quiet, plain, steady.

## The cause

The tool list and icons are fixed in `tools.ts`. `ToolPanel.tsx` draws all eight
as one icon-only row and repeats them as header buttons. `TaskConversation.tsx`
picks each body with a chain of conditions. A new tool means editing all three,
and every added icon makes the row more crowded.

## Decisions

| Topic            | Decision                                                                                 | Reason                                                                   |
| ---------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Frame            | Tab row of open tools with an add button, then a header with name and close, then a body | A fixed frame; more tools scroll instead of crowding                     |
| Two close kinds  | A tab has ×. The header has a "panel close" icon                                         | Two identical × buttons would be easy to confuse                         |
| Header buttons   | One "Show tools" button replaces the eight icons                                         | The picker names each tool; icons alone did not                          |
| Picker           | Menu on desktop, bottom sheet on phone                                                   | Room for names, hints and reasons                                        |
| Tools            | All eight current tools                                                                  | The brief names four; dropping the rest would lose features              |
| Names            | `chat`, `changes`, `artifacts` show as Side chat, Diff, Files                            | The brief's words                                                        |
| Body             | Two layouts: rows, and columns that stack below 480 px of panel width                    | Stops clipping at narrow widths and on phones                            |
| Width            | Keep 544 px default, 320 to 720 px, with the resize handle                               | Already in `sidebar-widths.ts`                                           |
| Splits           | One tool visible at a time; a tool may split its own body                                | Two tools beside the chat leave none of the three enough room            |
| Picker open tool | Choosing an open tool focuses its tab                                                    | No duplicate tabs                                                        |
| Colour           | Values from `theme.css`, solid variants                                                  | It is what ships; `DESIGN.md` and `approved.html` list other values      |
| Shell            | 204 px menu as in `approved.html`                                                        | The reference screen. Current code defaults to 244 px and stays as it is |

## Type and spacing

4 px spacing base: 4, 8, 12, 16, 24. Controls are 32 px, and 44 px under 760 px
or on coarse pointers.

| Size / line | Used for                                |
| ----------- | --------------------------------------- |
| 22 / 28     | Mock index title only                   |
| 15 / 21     | Panel header and state titles           |
| 13 / 19     | Body, tabs, buttons                     |
| 12 / 16     | Hints, meta, code                       |
| 16 / 24     | Text fields on phone, so they don't zoom |

Inter and JetBrains Mono are used if installed; the mocks load no fonts.

## Layout components

| Part           | shadcn component                               | Notes                                                |
| -------------- | ---------------------------------------------- | ---------------------------------------------------- |
| Panel          | `aside` on desktop, `Sheet` (full) on phone    | Resize with the existing `ResizeHandle`              |
| Tab row        | `Tabs`, `TabsList variant="line"`              | Scrolls sideways; add button stays pinned            |
| Add button     | `Button` ghost icon                            |                                                      |
| Picker         | `DropdownMenu`; phone: `Sheet side="bottom"`   | Scrolls if taller than the screen                    |
| Header         | Heading and `Button` ghost icon                |                                                      |
| Rows body      | New small layout, `ToolRows`                   | No shadcn part exists; fixed regions and one scroller |
| Columns body   | New small layout, `ToolColumns`                | 176 px list and a flexible pane; container query     |
| States         | `NothingHereState`, `LoadFailedState`, `LoadingRows` | Existing                                       |

Rows: Side chat, Preview, Simulator, Checks, Related. Columns: Diff, Files, Run.

## Registering a tool

| Field          | Meaning                                                  |
| -------------- | -------------------------------------------------------- |
| `id`           | Stable key, unique; plugin ids carry the plugin's prefix |
| `name`         | Translated name                                          |
| `hint`         | Translated one-line description                          |
| `icon`         | 16 px outline icon                                       |
| `body`         | Component drawn inside the frame                         |
| `availability` | Returns available, or a translated reason                |

The frame reads only this list. Built-in tools come first, then plugins by name.
The example is **Release notes**: "Draft notes from this task. Added by the
Northwind plugin." ([mock](release-notes--picker.html)).

## Behaviour

**Close and restore.** The header button closes the panel; the chat widens to
fill the space. "Show tools" reopens it with the same tabs and the last active
tool. Closing the last tab leaves the panel open on "No tool open". The build
should store open tabs and the active tool per person in the browser. With
nothing stored, the first open shows "No tool open". If a stored tool no longer
exists, drop it.

**Keyboard and focus.** Tabs use arrow keys, Home and End. Delete closes the
focused tab. Opening a tool focuses its tab. Closing a tab focuses its
neighbour, or the add button if none. Closing the panel returns focus to "Show
tools". Escape closes the picker first, then the panel on desktop, as today. In
the simulator, Escape first releases typing. Focus ring is 2 px accent.

**Touch.** All targets are at least 44 px on phone. No action depends on hover.

**Status.** Loading uses `role="status"`; load failures use `role="alert"`.

## Frame states and copy

| State              | Mock                                          | Copy                                                                                                 |
| ------------------ | --------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Closed             | [frame--closed](frame--closed.html)           | Button: "Show tools"                                                                                 |
| Reopened           | [frame--reopened](frame--reopened.html)       | Button: "Close tools"; tab button: "Close Diff"                                                      |
| Picker             | [frame--picker](frame--picker.html)           | "Add a tool", then each name and hint                                                                |
| Empty              | [frame--empty](frame--empty.html)             | "No tool open" / "Pick a tool to use beside the chat." / "More tools"                                |
| Loading            | [frame--loading](frame--loading.html)         | "Loading tools"                                                                                      |
| Error              | [frame--error](frame--error.html)             | "{tool} didn't load" / "Your other tools still work. Try again, or pick another tool." / "Try again" |
| Disabled           | [frame--disabled](frame--disabled.html)       | "This task has no repository"; "This task hasn't run yet"                                            |
| Many tabs          | [frame--many-tabs](frame--many-tabs.html)     | Tool names only                                                                                      |

## Tool states and copy

Each tool has `<tool>--ready|empty|loading|error|disabled.html`. A disabled body
shows when an open tool becomes unavailable, such as a restored tab on a task
with no repository.

| Tool      | Empty                                                                                                                                                                                          | Loading                          | Error                                                                                                                      | Disabled                                                                                                                              |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Side chat | "Ask the agent on the side" / "Questions here don't change the task and don't appear in its thread. To give the agent new instructions, use the box under the task." Three suggested questions. | "Loading the chat"               | "Can't load this chat" / "Check your connection, then try again."                                                          | "No agent answers questions here yet" / "Ask an organization administrator to choose one in Settings, Default agents."                |
| Preview   | "No dev server is running for this task", with "Start dev server"                                                                                                                              | "Loading the preview"            | "The dev server stopped" / "pnpm dev stopped on build-01 with exit code 1. The last lines it printed:"                     | "This task has no repository" / "Preview runs the dev server of a repository, so there is nothing to start here."                     |
| Simulator | "No simulator is running for this task", with "Start the Android emulator"                                                                                                                     | "Loading the simulator"          | "The emulator didn't start" / "build-01 doesn't have KVM turned on."                                                       | "The simulator isn't available yet" / "This task hasn't run yet. Start the emulator after its first run."                             |
| Diff      | "No changes yet" / "The agent hasn't saved any changed files for this task. Its changes show up here as it edits."                                                                             | "Reading the changes"            | "Can't read the changes" / "Bakery couldn't read the patch this task saved. Check your connection and try again."          | "This task has no repository" / "Diff compares files in a repository, so there are no changes to show here."                          |
| Files     | "The agent hasn't made any files yet" / "Briefs, documents, patches, screenshots and reports from this task show up here as the agent makes them."                                             | "Loading the files from this task" | "Can't load the files from this task" / "Bakery couldn't read this task's file list. Check your connection and try again." | "You can't read this task's files" / "Ask an organization administrator for access."                                                 |
| Checks    | "No checks have run yet" / "Check results, approvals and delivery for this task show up here once the run reaches them."                                                                       | "Loading checks"                 | "Can't load the checks" / "Check your connection and try again."                                                           | "This task has no checks" / "Its workflow doesn't run any, so there are no results to show."                                          |
| Related   | "Nothing related yet" / "Revisions and other items connected to this task show up here as the run produces them."                                                                              | "Loading related items"          | "Can't load related items" / "Check your connection and try again."                                                        | "You can't see related items" / "Ask an organization administrator for access."                                                       |
| Run       | "No run yet" / "This task has no run yet. Its steps, raw output and details show up here once one starts."                                                                                     | "Loading the run"                | "Can't load the run" / "Check your connection and try again."                                                              | "You can't see this run" / "Ask an organization administrator for access."                                                            |

Ready copy is in each ready mock. The data in the mocks is synthetic.

## Existing sub-states

The drawn layouts hold today's sub-states; their `en.json` copy stays.

- **Side chat.** Pending, stopped, not sent and agent failure are lines or
  notices in the thread. Choosing an answering agent uses the disabled layout
  with a select and "Save and ask again". The composer stays at the bottom.
- **Preview.** No command and port not found use the empty layout with their
  form. Starting uses the loading layout with the log. Exited and failed use the
  error layout. Machine offline and preview not configured use the disabled
  layout. Stopping and grant failure are notices above the frame.
- **Simulator.** Starting uses the loading layout with its step list. Stopped
  uses the empty layout. Needs setup, another task and offline use the disabled
  layout. Connecting, stalled and stopping are the status row above the screen.

## Benchmarks

Neither source was opened, so there is nothing observed to report as taken or
rejected.

| Source                                                            | Opened | Taken | Rejected |
| ----------------------------------------------------------------- | ------ | ----- | -------- |
| bb, <https://getbb.app> and <https://github.com/get-bb/bb>        | No     | None  | None     |
| Codex side panel                                                  | No     | None  | None     |

The brief describes the pattern wanted: panel tabs, splits, a resizable diff, a
tool picker, a header with title and close, and row or column bodies. The design
follows that description, limits splits to one tool's body, and reuses the
existing panel resize. The owner or a reviewer with network access should compare
the mocks with both products before approving.

## Acceptance criteria

| Criterion                                         | Mocks                                                                                                                                                                                  |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Closing widens the chat; opening restores         | [closed](frame--closed.html), [reopened](frame--reopened.html)                                                                                                                         |
| Picker lists side chat, preview, diff and files   | [picker](frame--picker.html)                                                                                                                                                           |
| A registered tool appears with no frame edit      | [release notes](release-notes--picker.html)                                                                                                                                            |
| Shared rows and columns at both sizes and themes  | [diff](diff--ready.html), [files](files--ready.html), [run](run--ready.html), [preview](preview--ready.html); rendering still unverified                                               |
| Build merges only after mock approval             | The gate at the top of this file                                                                                                                                                       |

The issue's test and fix items belong to the build. Its "No visible change" line
conflicts with the request for new mocks, so these mocks do change the panel.

## Open for the owner

- Approve keeping all eight tools, or name which to drop.
- Approve the single "Show tools" button in place of the eight header icons.
