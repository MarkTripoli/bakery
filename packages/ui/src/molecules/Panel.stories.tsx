import type { Meta, StoryObj } from "@storybook/react-vite";
import { ListRow, Panel, PanelHead, Text } from "@bakery/ui";
import "./panel-ground.stories.css";

const meta = {
  title: "Bakery/Molecules/Panel",
  parameters: { catalogId: "ui.panel", requiredCases: ["contract"] },
} satisfies Meta;
export default meta;

export const Contract: StoryObj = {
  render: () => (
    <div className="ui-story-ground">
      <Panel aria-label="Waiting for you">
        <PanelHead title="Waiting for you" />
        <Text>Retry the payment webhook after a timeout</Text>
        <Text variant="hint">Plan revision 3 needs your approval.</Text>
      </Panel>
      <Panel aria-label="Recent runs" padding="flush">
        <PanelHead divided title="Recent runs" />
        <ListRow detail="Passed · 4 min" title="northwind/payments" />
        <ListRow detail="Waiting for approval" title="northwind/storefront" />
      </Panel>
    </div>
  ),
};
