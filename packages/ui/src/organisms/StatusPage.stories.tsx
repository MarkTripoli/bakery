import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button, StatusPage } from "@bakery/ui";

const meta = {
  title: "Bakery/Organisms/StatusPage",
  parameters: {
    catalogId: "ui.statusPage",
    requiredCases: ["contract"],
    layout: "fullscreen",
  },
} satisfies Meta;
export default meta;

export const Contract: StoryObj = {
  render: () => (
    <StatusPage
      action={<Button>Go to Work</Button>}
      data-testid="status-page"
      description="The link may be old, or the page has moved."
      scene="not-found"
      title="That page isn't here"
    />
  ),
};
