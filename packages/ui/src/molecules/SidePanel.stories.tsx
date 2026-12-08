import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { type PaneSize, SidePanel, Text } from "@bakery/ui";
import "./panel-ground.stories.css";

const meta = {
  title: "Bakery/Molecules/SidePanel",
  parameters: { catalogId: "ui.sidePanel", requiredCases: ["contract"] },
} satisfies Meta;
export default meta;

function Example(
  { name, start, needsYou }: {
    name: string;
    start?: PaneSize;
    needsYou?: string;
  },
) {
  const [size, setSize] = useState(start);
  return (
    <SidePanel
      heading={name}
      labels={{
        panel: name,
        resize: `Resize ${name}. Arrow keys change the width, Enter minimizes`,
        minimize: `Minimize ${name}`,
        show: `Show ${name}`,
      }}
      needsYou={needsYou}
      onSizeChange={setSize}
      pane="panels"
      size={size}
    >
      <Text>Retry the payment webhook after a timeout</Text>
      <Text variant="hint">Plan revision 3 needs your approval.</Text>
    </SidePanel>
  );
}

export const Contract: StoryObj = {
  render: () => (
    <div className="ui-story-ground">
      <div className="ui-story-panes">
        <Example name="Task details" />
        <Example name="Narrowest" start={{ width: 18, minimized: false }} />
        <Example name="Widest" start={{ width: 64, minimized: false }} />
        <Example
          name="Approval"
          needsYou="Needs you"
          start={{ width: 23, minimized: true }}
        />
      </div>
    </div>
  ),
};
