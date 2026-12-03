import type { Meta, StoryObj } from "@storybook/react-vite";
import { Inline, Text, VideoPoster } from "@bakery/ui";

const meta = {
  title: "Bakery/Atoms/VideoPoster",
  parameters: { catalogId: "ui.videoPoster", requiredCases: ["contract"] },
} satisfies Meta;
export default meta;

export const Contract: StoryObj = {
  render: () => (
    <Inline gap="compact">
      <VideoPoster label="Cut 2" />
      <Text variant="caption">0:30</Text>
    </Inline>
  ),
};
