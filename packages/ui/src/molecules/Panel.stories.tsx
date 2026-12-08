import type { Meta, StoryObj } from "@storybook/react-vite";
import { ListRow, Panel, PanelHead, Stack, Text } from "@bakery/ui";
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
        <ListRow
          detail="Waiting for approval"
          onSelect={() => {}}
          title="northwind/storefront"
        />
      </Panel>
      <Panel aria-label="Audit events" padding="flush">
        <PanelHead divided title="Audit events" />
        <Stack aria-label="Audit events" gap="none" role="list">
          <div role="listitem">
            <ListRow detail="Priya · 2 min ago" title="Plan approved" />
          </div>
          <div role="listitem">
            <ListRow detail="Sam · 1 hour ago" title="Machine linked" />
          </div>
        </Stack>
      </Panel>
      <Panel aria-label="Machines" padding="flush">
        <ListRow detail="Ready" onSelect={() => {}} title="build-01" />
        <ListRow detail="Offline" onSelect={() => {}} title="build-02" />
      </Panel>
      <Panel aria-label="Sessions" padding="flush">
        <Stack aria-label="Sessions" gap="none" role="list">
          <div role="listitem">
            <ListRow detail="Active now" onSelect={() => {}} title="Laptop" />
          </div>
          <div role="listitem">
            <ListRow detail="2 days ago" onSelect={() => {}} title="Phone" />
          </div>
        </Stack>
      </Panel>
    </div>
  ),
};
