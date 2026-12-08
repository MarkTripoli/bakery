import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button, DropZone } from "@bakery/ui";
import "./panel-ground.stories.css";

const meta = {
  title: "Bakery/Molecules/DropZone",
  parameters: { catalogId: "ui.dropZone", requiredCases: ["contract"] },
} satisfies Meta;
export default meta;

export const Contract: StoryObj = {
  render: () => (
    <div className="ui-story-ground">
      <DropZone
        hint="They are saved into web-app."
        title="Drop files here or paste them"
      />
      <DropZone
        action={<Button variant="primary">Upload</Button>}
        hint="Drop files here or paste them, or choose Upload."
        title="This folder is empty"
        variant="large"
      />
    </div>
  ),
};
