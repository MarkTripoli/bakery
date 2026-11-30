import type { Meta, StoryObj } from "@storybook/react-vite";
import { CodeEditor, Stack } from "@bakery/ui";
import { scriptSource, skillSource, workflowSource } from "../fixtures/code.ts";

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
