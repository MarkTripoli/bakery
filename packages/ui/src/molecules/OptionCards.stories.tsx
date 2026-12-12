import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { IconGlyph, LogoMark, OptionCards } from "@bakery/ui";

const meta = {
  title: "Bakery/Molecules/OptionCards",
  parameters: { catalogId: "ui.optionCards", requiredCases: ["contract"] },
} satisfies Meta;
export default meta;

const OPTIONS = [
  {
    value: "blank",
    title: "Blank workflow",
    description: "One agent step that does what you write.",
    icon: <LogoMark variant="tile" />,
    meta: "Start from scratch",
  },
  {
    value: "coding",
    title: "Fixed coding",
    description: "Write the task brief, then run the coding agent once.",
    icon: <IconGlyph name="code" />,
    meta: "Built-in",
  },
  {
    value: "review",
    title: "Coding with independent review",
    description:
      "Write the task brief and run the coding agent, then check and independently review the result, fixing it a limited number of times.",
    icon: <IconGlyph name="shield" />,
    meta: "Built-in",
  },
];

export const Contract: StoryObj = {
  render: () => {
    const [value, setValue] = useState<string | null>("blank");
    return (
      <>
        <OptionCards
          label="Start with"
          onValueChange={setValue}
          options={OPTIONS}
          value={value}
        />
        <OptionCards
          label="Start with, loading"
          loadingCount={2}
          onValueChange={setValue}
          options={OPTIONS.slice(0, 1)}
          value={value}
        />
        <OptionCards
          disabled
          label="Start with, disabled"
          onValueChange={setValue}
          options={OPTIONS}
          value={value}
        />
      </>
    );
  },
};
