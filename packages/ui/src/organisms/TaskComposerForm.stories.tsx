import { type ReactNode } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  Stack,
  type TaskComposerFiles,
  TaskComposerForm,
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
  title: "",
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

const worstCase: TaskComposerValues = {
  ...filled,
  description: "A".repeat(40) + " " + "unbroken".repeat(24) + "\n" +
    "Every line of this description is long on purpose. ".repeat(6),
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
        {form("worst case", { values: worstCase })}
      </Stack>
    );
  },
};
