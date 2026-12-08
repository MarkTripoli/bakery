import type { Meta, StoryObj } from "@storybook/react-vite";
import { FolderCards, Link } from "@bakery/ui";
import "./panel-ground.stories.css";

const meta = {
  title: "Bakery/Molecules/FolderCards",
  parameters: { catalogId: "ui.folderCards", requiredCases: ["contract"] },
} satisfies Meta;
export default meta;

export const Contract: StoryObj = {
  render: () => (
    <div className="ui-story-ground">
      <FolderCards
        items={[
          {
            id: "yours",
            title: <Link href="#yours" variant="quiet">Your files</Link>,
            note: "Only you can see these.",
            meta: "Updated Dec 7, 2026",
          },
          {
            id: "organization",
            title: (
              <Link href="#organization" variant="quiet">Organization</Link>
            ),
            note: "Everyone in the organization can see these.",
            meta: "Updated Dec 6, 2026",
            current: true,
          },
        ]}
        label="Folders"
      />
    </div>
  ),
};
