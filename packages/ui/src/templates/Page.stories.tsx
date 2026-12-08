import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { Hero, Page, type PaneSize, Panel, PanelHead, Text } from "@bakery/ui";
import "../molecules/panel-ground.stories.css";

const meta = {
  title: "Bakery/Templates/Page",
  parameters: { catalogId: "template.page", requiredCases: ["contract"] },
} satisfies Meta;
export default meta;

function Example() {
  const [size, setSize] = useState<PaneSize | undefined>();
  return (
    <Page
      rail={{
        children: (
          <Panel aria-label="Running batches">
            <PanelHead title="Running batches" />
            <Text variant="hint">Nightly fixes: 2 of 5 merged.</Text>
          </Panel>
        ),
        labels: {
          panel: "Side panel",
          resize:
            "Resize the side panel. Arrow keys change the width, Enter minimizes",
          minimize: "Minimize the side panel",
          show: "Show the side panel",
        },
        onSizeChange: setSize,
        size,
      }}
    >
      <Hero description="3 issues can start now." title="Issues" />
      <Panel aria-label="Issues that can start">
        <Text>Retry the payment webhook after a timeout</Text>
      </Panel>
    </Page>
  );
}

export const Contract: StoryObj = {
  render: () => (
    <div className="ui-story-ground">
      <Example />
    </div>
  ),
};
