import type { Meta, StoryObj } from "@storybook/react-vite";
import { WorkspaceSwitcher } from "@bakery/ui";

const meta = {
  title: "Bakery/Molecules/WorkspaceSwitcher",
  parameters: {
    catalogId: "ui.workspaceSwitcher",
    requiredCases: ["contract"],
  },
} satisfies Meta;
export default meta;

const options = [
  { id: "alex", name: "Alex’s workspace", note: "Admin", selected: true },
  { id: "example", name: "Example team", note: "Developer" },
];

export const Contract: StoryObj = {
  render: () => (
    <div className="gallery-stack-example">
      <WorkspaceSwitcher
        label="Switch workspace"
        options={options}
        product="Bakery"
        workspace="Alex’s workspace"
      />
      <WorkspaceSwitcher
        label="Switch workspace, compact"
        options={options}
        variant="compact"
        workspace="Alex’s workspace"
      />
      <WorkspaceSwitcher
        label="Switch workspace, open"
        more={{ id: "all", label: "All organizations" }}
        options={options}
        state="open"
        workspace="Example team"
      />
    </div>
  ),
};
