import type { Meta, StoryObj } from "@storybook/react-vite";
import { LoadingScreen } from "@bakery/ui";

const meta = {
  title: "Bakery/Organisms/LoadingScreen",
  parameters: {
    catalogId: "ui.loadingScreen",
    requiredCases: ["contract"],
    layout: "fullscreen",
  },
} satisfies Meta;
export default meta;

export const Contract: StoryObj = {
  render: () => (
    <LoadingScreen data-testid="loading-screen" message="Loading Bakery…" />
  ),
};
