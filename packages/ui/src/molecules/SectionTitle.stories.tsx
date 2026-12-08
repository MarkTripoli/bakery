import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button, SectionTitle } from "@bakery/ui";
import "./panel-ground.stories.css";

const meta = {
  title: "Bakery/Molecules/SectionTitle",
  parameters: { catalogId: "ui.sectionTitle", requiredCases: ["contract"] },
} satisfies Meta;
export default meta;

export const Contract: StoryObj = {
  render: () => (
    <div className="ui-story-ground">
      <SectionTitle title="Closed issues" />
      <SectionTitle
        actions={<Button variant="quiet">Filter</Button>}
        title="Issues that can start"
      />
    </div>
  ),
};
