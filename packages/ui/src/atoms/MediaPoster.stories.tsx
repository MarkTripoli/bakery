import type { Meta, StoryObj } from "@storybook/react-vite";
import { Inline, MediaPoster, Text } from "@bakery/ui";

const meta = {
  title: "Bakery/Atoms/MediaPoster",
  parameters: { catalogId: "ui.mediaPoster", requiredCases: ["contract"] },
} satisfies Meta;
export default meta;

export const Contract: StoryObj = {
  render: () => (
    <Inline gap="compact">
      <MediaPoster label="Cut 2" />
      <Text variant="caption">0:30</Text>
      <MediaPoster kind="folder" label="Footage" />
      <MediaPoster kind="file" label="Notes" />
      <MediaPoster kind="image" label="Diagram" />
      <MediaPoster kind="file" label="Notes" size="compact" />
      <MediaPoster
        kind="image"
        label="Picture"
        src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='4' height='4'%3E%3Crect width='4' height='4' fill='%23888'/%3E%3C/svg%3E"
      />
    </Inline>
  ),
};
