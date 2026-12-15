import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button, Link, RunArtifactSummary, Stack } from "@bakery/ui";
const meta = {
  title: "Bakery/Organisms/RunArtifactSummary",
  parameters: {
    catalogId: "ui.runArtifactSummary",
    requiredCases: ["contract"],
  },
} satisfies Meta;
export default meta;
export const Contract: StoryObj = {
  render: () => (
    <Stack>
      <RunArtifactSummary
        title="Artifacts"
        name="delivery-notes.md"
        revision="Version 3"
        size="12.8 KiB"
        detail="A saved version never changes."
        actions={
          <>
            <Link variant="button" href="#artifact">Open artifact</Link>
            <Button variant="secondary">Download</Button>
          </>
        }
      />
      <RunArtifactSummary
        title="Artifacts"
        name="Unavailable version"
        detail="Couldn't load this file's details."
        state="unknown"
        actions={
          <>
            <Link variant="button" href="#artifact">Open artifact</Link>
            <Button variant="secondary">Try again</Button>
          </>
        }
      />
    </Stack>
  ),
};
