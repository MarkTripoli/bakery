import type { Meta, StoryObj } from "@storybook/react-vite";
import { AccessSettings, AlertBanner, Button, Text } from "@bakery/ui";

const meta = {
  title: "Bakery/Templates/AccessSettings",
  parameters: {
    catalogId: "template.accessSettings",
    requiredCases: ["contract"],
  },
} satisfies Meta;
export default meta;

export const Contract: StoryObj = {
  render: () => (
    <AccessSettings
      title="Activity log"
      description="Changes to members, roles and settings in Acme Bakeries, newest first."
      actions={<Button>Export</Button>}
      notice={
        <AlertBanner tone="information">
          Only an organization Admin can read this log.
        </AlertBanner>
      }
    >
      <Text>Nothing has been recorded yet.</Text>
    </AccessSettings>
  ),
};
