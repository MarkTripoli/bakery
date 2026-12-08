import type { Meta, StoryObj } from "@storybook/react-vite";
import { Link, Panel, PanelHead } from "@bakery/ui";
import "./panel-ground.stories.css";

const meta = {
  title: "Bakery/Molecules/PanelHead",
  parameters: { catalogId: "ui.panelHead", requiredCases: ["contract"] },
} satisfies Meta;
export default meta;

export const Contract: StoryObj = {
  render: () => (
    <div className="ui-story-ground">
      <Panel>
        <PanelHead
          action={<Link href="#runs">View all runs</Link>}
          title="Recent runs"
        />
      </Panel>
      <Panel>
        <PanelHead
          divided
          level={3}
          title="Repositories this workflow can read and change"
        />
      </Panel>
    </div>
  ),
};
