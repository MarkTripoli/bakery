import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button, Hero } from "@bakery/ui";
import "./panel-ground.stories.css";

const meta = {
  title: "Bakery/Molecules/Hero",
  parameters: { catalogId: "ui.hero", requiredCases: ["contract"] },
} satisfies Meta;
export default meta;

export const Contract: StoryObj = {
  render: () => (
    <div className="ui-story-ground">
      <Hero
        actions={<Button variant="secondary">Start a batch</Button>}
        description="3 issues can start now. 1 is waiting for you."
        title="Issues"
      />
      <Hero
        description="On a phone the app bar already shows this title."
        phoneTitle="hidden"
        title="Delivery"
      />
    </div>
  ),
};
