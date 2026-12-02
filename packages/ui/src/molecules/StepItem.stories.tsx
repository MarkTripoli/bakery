import type { Meta, StoryObj } from "@storybook/react-vite";
import { StepItem, StepList } from "@bakery/ui";

const meta = {
  title: "Bakery/Molecules/StepItem",
  parameters: { catalogId: "ui.stepItem", requiredCases: ["contract"] },
} satisfies Meta;
export default meta;

/** Every status of a step: its mark, its words, and how an upcoming step is muted; then the opt-in numbered steps of a definition nothing is running. */
export const Contract: StoryObj = {
  render: () => (
    <>
      <StepList label="Step statuses">
        <StepItem
          status="done"
          statusLabel="Done"
          summary="Finished and passed."
          title="Done"
        />
        <StepItem
          status="failed"
          statusLabel="Failed"
          summary="Finished and did not pass."
          title="Failed"
        />
        <StepItem
          status="running"
          statusLabel="Running"
          summary="In progress."
          title="Running"
        />
        <StepItem
          status="waiting"
          statusLabel="Waiting for you"
          summary="Needs a person to act."
          title="Waiting"
        />
        <StepItem
          status="upcoming"
          statusLabel="Not started"
          summary="Starts after the steps above."
          title="Upcoming"
        />
        <StepItem
          status="unknown"
          statusLabel="Unknown"
          summary="Not reported, so never shown as passed or failed."
          title="Unknown"
        />
      </StepList>
      <StepList label="Workflow steps (numbered, nothing running)">
        <StepItem
          number={1}
          status="upcoming"
          statusLabel="Step 1"
          title="Write the task brief"
        />
        <StepItem
          number={2}
          status="upcoming"
          statusLabel="Step 2"
          summary="Agent: Code writer, version 2"
          title="Run the coding agent"
        />
        <StepItem
          number={3}
          status="upcoming"
          statusLabel="Step 3"
          title="Review the changes"
        />
      </StepList>
      <StepList label="Changed steps (marked, nothing running)">
        <StepItem
          marker="+"
          status="upcoming"
          statusLabel="Not started"
          summary="After “Build the change”"
          title="Review it"
        />
        <StepItem
          marker="~"
          status="upcoming"
          statusLabel="Not started"
          summary="Build it → Build the change"
          title="Build the change"
        />
        <StepItem
          marker="−"
          status="upcoming"
          statusLabel="Not started"
          title="Polish"
        />
      </StepList>
      <StepList label="Grouped steps">
        <StepItem
          status="done"
          statusLabel="Done"
          summary="Approved by Dana Reyes."
          title="Approval"
        />
        <StepItem
          group="After approval"
          status="done"
          statusLabel="Done"
          summary="Pull request #482 is open."
          title="Pull request"
        />
        <StepItem
          status="upcoming"
          statusLabel="Not started"
          summary="Not merged yet."
          title="Merge"
        />
      </StepList>
    </>
  ),
};
