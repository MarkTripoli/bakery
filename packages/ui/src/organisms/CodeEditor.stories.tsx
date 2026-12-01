import type { Meta, StoryObj } from "@storybook/react-vite";
import { CodeEditor, Stack } from "@bakery/ui";
import { scriptSource, skillSource, workflowSource } from "../fixtures/code.ts";

const workflowProblems = [
  {
    id: "retries",
    line: 3,
    column: 10,
    endColumn: 11,
    tone: "danger",
    where: "Line 3, column 10",
    sentence: "Retries must be a whole number of at least 3.",
  },
  {
    id: "branch",
    line: 5,
    column: 9,
    endColumn: 15,
    tone: "warning",
    where: "Line 5, column 9",
    sentence: "This branch is not in the repository.",
  },
] as const;

const meta = {
  title: "Bakery/Organisms/CodeEditor",
  parameters: { catalogId: "ui.codeEditor", requiredCases: ["contract"] },
} satisfies Meta;
export default meta;

export const Contract: StoryObj = {
  render: () => (
    <Stack>
      <CodeEditor
        aria-label="Workflow file"
        data-testid="code-yaml"
        initialText={workflowSource}
        language="yaml"
      />
      <CodeEditor
        aria-label="Skill instructions"
        data-testid="code-markdown"
        initialText={skillSource}
        language="markdown"
      />
      <CodeEditor
        aria-label="Script, read only"
        data-testid="code-shell"
        initialText={scriptSource}
        language="shell"
        readOnly
      />
    </Stack>
  ),
};

export const Problems: StoryObj = {
  render: () => (
    <CodeEditor
      aria-label="Workflow file with problems"
      data-testid="code-problems"
      initialText={workflowSource}
      language="yaml"
      problems={workflowProblems}
    />
  ),
};
