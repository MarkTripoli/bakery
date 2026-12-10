import type { Meta, StoryObj } from "@storybook/react-vite";
import { IconGlyph, PresetTiles } from "@bakery/ui";

const meta = {
  title: "Bakery/Molecules/PresetTiles",
  parameters: { catalogId: "ui.presetTiles", requiredCases: ["contract"] },
} satisfies Meta;
export default meta;

export const Contract: StoryObj = {
  render: () => (
    <nav aria-label="Built-in workflows">
      <PresetTiles
        aria-label="Built-in workflows"
        tiles={[
          {
            id: "plan",
            description: "Planner writes the plan, Developer builds it",
            flag: "Locked",
            href: "#plan",
            icon: <IconGlyph name="plan" />,
            title: "Plan and build",
          },
          {
            id: "review",
            description: "Independent review, never edits code",
            flag: "Locked",
            href: "#review",
            icon: <IconGlyph name="shield" />,
            title: "Review a pull request",
          },
          {
            id: "bug",
            description: "Reproduce, fix, independent review",
            flag: "Locked",
            href: "#bug",
            icon: <IconGlyph name="issue" />,
            title: "Fix a bug",
          },
          {
            id: "research",
            description: "Planner writes a report, nothing changes in code",
            flag: "Locked",
            href: "#research",
            icon: <IconGlyph name="document" />,
            title: "Research only",
          },
        ]}
      />
    </nav>
  ),
};
