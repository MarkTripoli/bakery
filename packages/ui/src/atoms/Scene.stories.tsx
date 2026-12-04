import type { Meta, StoryObj } from "@storybook/react-vite";
import { Scene, Stack } from "@bakery/ui";

const meta = {
  title: "Bakery/Atoms/Scene",
  parameters: {
    catalogId: "ui.scene",
    requiredCases: ["contract"],
    layout: "padded",
  },
} satisfies Meta;
export default meta;

export const Contract: StoryObj = {
  render: () => (
    <Stack>
      <Scene data-testid="scene-area" scene="empty-tasks" />
      <Scene data-testid="scene-page" scene="not-found" size="page" />
      <Scene data-testid="scene-named" decorative={false} scene="offline" />
    </Stack>
  ),
};
