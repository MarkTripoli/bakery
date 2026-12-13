import { type ReactNode } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  Stack,
  type TaskComposerFiles,
  TaskComposerForm,
  type TaskComposerIssues,
  type TaskComposerPrompt,
  type TaskComposerSourceChoice,
  type TaskComposerSetupReason,
  type TaskComposerSubmitState,
  type TaskComposerValues,
  type TaskComposerView,
  Text,
} from "@bakery/ui";
import {
  composerLabels,
  setupReasons,
  storyTranslator,
} from "../fixtures/task-session.ts";

const meta = {
  title: "Bakery/Organisms/TaskComposerForm",
  parameters: {
    catalogId: "ui.taskComposerForm",
    requiredCases: ["contract"],
  },
} satisfies Meta;
export default meta;

const repositories = [
  { id: "repo-1", label: "bakery/bakery" },
  { id: "repo-2", label: "example/web" },
];

const filled: TaskComposerValues = {
  repositoryId: "repo-1",
  presetId: "",
  taskType: "feature",
  description: "Choose a repository and check the worker toolchain.",
  budget: "5.00",
};

const attached: TaskComposerFiles = {
  items: [{
    key: "one",
    name: "sign-in-overlap.png",
    detail: "182 KB",
    removeLabel: "Remove sign-in-overlap.png",
    onRemove: () => {},
  }, {
    key: "two",
    name: "browser-console.log",
    detail: "4 KB",
    problem: "The upload stopped.",
    removeLabel: "Remove browser-console.log",
    onRemove: () => {},
    retryLabel: "Retry browser-console.log",
    onRetry: () => {},
  }],
  onAdd: () => {},
  onBrowse: () => {},
};

const issueRows = [{
  key: "one",
  reference: "#88",
  title: "Dates show in UTC instead of the reader's time zone",
  detail: "acme/field-notes",
  useLabel: "Use this issue",
  onUse: () => {},
}, {
  key: "two",
  reference: "#91",
  title: "Export all notes as one Markdown file " +
    "and keep every heading ".repeat(4),
  detail: "acme/field-notes",
  useLabel: "Use this issue",
  onUse: () => {},
}];

const issueList = (
  state: TaskComposerIssues["state"],
  message?: string,
  more = false,
): TaskComposerIssues => ({
  searchLabel: "Search open issues",
  clearSearchLabel: "Clear search",
  searchPlaceholder: "Search open issues",
  query: "",
  onQuery: () => {},
  listLabel: "Open issues",
  items: state === "ready" ? issueRows : [],
  state,
  message,
  more: more ? { label: "Show more issues", onMore: () => {} } : undefined,
  footer: "Issues come from the GitHub repositories Bakery reads.",
});

const worstCase: TaskComposerValues = {
  ...filled,
  description: "A".repeat(40) + " " + "unbroken".repeat(24) + "\n" +
    "Every line of this description is long on purpose. ".repeat(6),
};

const promptWithSkill: TaskComposerPrompt = {
  chips: [{
    key: "write-tests",
    type: "skill",
    label: "/write-tests",
    name: "Skill Write tests, version 3",
    glyph: "book",
    mono: true,
  }],
  triggers: ["/"],
  hint: "Type / to add a skill",
  menu: () => null,
  onChange: () => {},
};

export const Contract: StoryObj = {
  render: (_args, context) => {
    const t = storyTranslator(context.globals);
    const labels = composerLabels(t);
    const form = (
      key: string,
      options: {
        view?: TaskComposerView;
        submitState?: TaskComposerSubmitState;
        setupReasons?: readonly TaskComposerSetupReason[];
        values?: TaskComposerValues;
        planFirst?: boolean;
        approval?: boolean;
        files?: TaskComposerFiles;
        moreOpen?: boolean;
        source?: TaskComposerSourceChoice;
        issues?: TaskComposerIssues;
        linked?: boolean;
        branches?: boolean;
        prompt?: boolean;
      } = {},
    ): ReactNode => (
      <div data-case={key} key={key}>
        <TaskComposerForm
          approval={options.approval === undefined ? undefined : {
            label: t("tasks.composer.approval"),
            hint: t("tasks.composer.approvalHint"),
            checked: options.approval,
            onChange: () => {},
          }}
          branch="main"
          branchChoice={options.branches
            ? {
              label: t("tasks.composer.branch"),
              options: [
                {
                  value: "",
                  label: t("tasks.composer.branch.default", { name: "main" }),
                },
                { value: "feature/start-here", label: "feature/start-here" },
                { value: "release/1.4", label: "release/1.4" },
              ],
              value: "",
              onChange: () => {},
            }
            : undefined}
          agent={{
            label: t("tasks.composer.agent"),
            options: [
              { value: "", label: t("tasks.composer.agent.default") },
              { value: "codex", label: "Codex" },
              {
                value: "claude",
                label: t("tasks.composer.agent.turnedOff", { name: "Claude" }),
                disabled: true,
              },
            ],
            value: "",
            onChange: () => {},
          }}
          machine={{
            label: t("tasks.composer.machine"),
            options: [
              { value: "", label: t("tasks.composer.machine.any") },
              {
                value: "build-01",
                label: t("tasks.composer.machine.signedIn", {
                  name: "build-linux-01",
                  agents: "Claude Code",
                }),
              },
              {
                value: "spare",
                label: t("tasks.composer.machine.offlineSince", {
                  name: "spare-mac",
                  time: "Dec 24, 9:30 AM",
                }),
                disabled: true,
              },
            ],
            value: "",
            onChange: () => {},
          }}
          prompt={options.prompt ? promptWithSkill : undefined}
          issues={options.issues}
          linkedIssue={options.linked
            ? {
              label: "Linked issue",
              reference: "#88",
              title: "Dates show in UTC instead of the reader's time zone",
              removeLabel: "Unlink the issue",
              onRemove: () => {},
            }
            : undefined}
          source={options.source === undefined ? undefined : {
            label: "How to start the task",
            describe: "Describe it",
            issue: "Start from an issue",
            value: options.source,
            onChange: () => {},
          }}
          budgeted
          files={options.files ?? {
            items: [],
            onAdd: () => {},
            onBrowse: () => {},
          }}
          labels={{
            ...labels,
            form: `${labels.form} (${key})`,
            heading: `${labels.heading} (${key})`,
          }}
          moreOpen={options.moreOpen ?? options.approval !== undefined}
          onChange={() => {}}
          onDiscard={() => {}}
          onRetry={() => {}}
          onSubmit={() => {}}
          planFirst={{
            label: t("tasks.composer.planFirst"),
            hint: t("tasks.composer.planFirstHint"),
            checked: options.planFirst === true,
            onChange: () => {},
          }}
          workflow="fixed-coding"
          workflows={[{
            value: "fixed-coding",
            label: t("tasks.composer.workflow.single"),
          }]}
          repositories={repositories}
          setupReasons={options.setupReasons}
          submitState={options.submitState}
          values={options.values ?? filled}
          view={options.view}
        />
      </div>
    );
    return (
      <Stack>
        <Text data-testid="text-specimen-copy" variant="caption">
          {t("tasks.composer.unknown")}
        </Text>
        {form("idle")}
        {form("more options open", { moreOpen: true })}
        {form("branch picker", { branches: true })}
        {form("skill chip in the prompt", {
          prompt: true,
          values: {
            ...filled,
            description: "Add a refund field, then [ref:1] for the new field.",
          },
        })}
        {form("files attached", { files: attached })}
        {form("files dragged over", {
          files: { ...attached, items: [], dragging: true },
        })}
        {setupReasons.map((reason) =>
          form(`setup ${reason}`, { setupReasons: [reason] })
        )}
        {form("setup all reasons", { setupReasons })}
        {form("setup unknown reason", {
          setupReasons: ["future_reason" as TaskComposerSetupReason],
        })}
        {form("no repository chosen", {
          values: { ...filled, repositoryId: "" },
        })}
        {form("submitting", { submitState: "submitting" })}
        {form("unknown", { submitState: "unknown" })}
        {form("conflict", { submitState: "conflict" })}
        {form("forbidden", { submitState: "forbidden" })}
        {form("error", { submitState: "error" })}
        {form("loading", { view: "loading" })}
        {form("empty", { view: "empty" })}
        {form("offline", { view: "offline" })}
        {form("reconnecting", { view: "reconnecting" })}
        {form("approval ticked", { approval: true })}
        {form("approval cleared", { approval: false })}
        {form("approval while submitting", {
          approval: true,
          submitState: "submitting",
        })}
        {form("plan first", { planFirst: true })}
        {form("plan first with unmet setup", {
          planFirst: true,
          setupReasons: ["no_active_profile"],
        })}
        {form("describe tab", { source: "describe" })}
        {form("issue linked", { source: "describe", linked: true })}
        {form("issue list", { source: "issue", issues: issueList("ready") })}
        {form("issue list more", {
          source: "issue",
          issues: issueList("ready", undefined, true),
        })}
        {form("issue list loading", {
          source: "issue",
          issues: issueList("loading", "Loading the open issues"),
        })}
        {form("issue list empty", {
          source: "issue",
          issues: issueList("empty", "No open issues yet."),
        })}
        {form("issue list error", {
          source: "issue",
          issues: issueList("error", "Can't load the open issues."),
        })}
        {form("worst case", { values: worstCase })}
      </Stack>
    );
  },
};
