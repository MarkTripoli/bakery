import type { Meta, StoryObj } from "@storybook/react-vite";
import { ProblemList, Stack } from "@bakery/ui";
import { useState } from "react";

const meta = {
  title: "Bakery/Molecules/ProblemList",
  parameters: { catalogId: "ui.problemList", requiredCases: ["contract"] },
} satisfies Meta;
export default meta;

function Examples() {
  const [open, setOpen] = useState(true);
  const [jumped, setJumped] = useState("");
  return (
    <Stack>
      <ProblemList
        data-testid="problems-open"
        groups={[
          {
            id: "errors",
            title: "Fix before publishing",
            tone: "danger",
            rows: [
              {
                id: "name",
                where: "SKILL.md · line 2",
                sentence: "Use only lowercase letters, numbers and hyphens.",
                onSelect: () => setJumped("line 2"),
                fix: {
                  label: "Use release-notes",
                  onPress: () => setJumped("fixed"),
                },
              },
              {
                id: "licence",
                where: "Skill settings",
                sentence: "Licence: add one before publishing.",
              },
            ],
          },
          {
            id: "warnings",
            title: "Warnings · publishing still works",
            tone: "warning",
            rows: [{
              id: "owner",
              where: "SKILL.md · line 4",
              sentence: "owner is not a standard field.",
              onSelect: () => setJumped("line 4"),
            }],
          },
        ]}
        status="Fix 2 problems to publish."
        toggle={{
          open,
          showLabel: "Show all (3)",
          hideLabel: "Hide list",
          onOpenChange: setOpen,
        }}
        tone="danger"
      />
      <output data-testid="problems-jumped">{jumped}</output>
      <ProblemList
        groups={[
          {
            id: "warnings",
            title: "Warnings · publishing still works",
            tone: "warning",
            rows: [{
              id: "owner",
              where: "SKILL.md · line 4",
              sentence: "owner is not a standard field.",
            }],
          },
        ]}
        status="1 warning."
        toggle={{
          open: false,
          showLabel: "Show all (1)",
          hideLabel: "Hide list",
          onOpenChange: () => undefined,
        }}
        tone="warning"
      />
      <ProblemList status="Ready to publish." tone="success" />
    </Stack>
  );
}

export const Contract: StoryObj = { render: () => <Examples /> };
