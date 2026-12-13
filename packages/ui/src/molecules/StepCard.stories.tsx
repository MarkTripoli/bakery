import type { Meta, StoryObj } from "@storybook/react-vite";
import { IconGlyph, StepCard } from "@bakery/ui";

const meta = {
  title: "Bakery/Molecules/StepCard",
  parameters: { catalogId: "ui.stepCard", requiredCases: ["contract"] },
} satisfies Meta;
export default meta;

export const Contract: StoryObj = {
  render: () => (
    <div style={{ display: "grid", gap: "16px", maxWidth: "360px" }}>
      <StepCard
        icon={<IconGlyph name="terminal" size="small" />}
        title="Implement"
        summary="A coding agent makes the change in the repository."
      />
      <StepCard
        icon={<IconGlyph name="shield" size="small" />}
        title="Review"
        summary="A separate agent reviews the changes and lists what it found."
        selected
      />
      <StepCard
        icon={<IconGlyph name="info" size="small" />}
        title="Unknown step"
        needsSetup
        needsSetupLabel="Needs setup"
        writtenInCode="Written in code as parallel"
      />
      <StepCard
        icon={<IconGlyph name="check" size="small" />}
        title="Run checks"
        summary="Runs the repository's lint, tests and build."
      />
    </div>
  ),
};
