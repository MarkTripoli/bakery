import type { Meta, StoryObj } from "@storybook/react-vite";
import { SearchField, TaskList } from "@bakery/ui";

const meta = {
  title: "Bakery/Organisms/TaskList",
  parameters: { catalogId: "ui.taskList", requiredCases: ["contract"] },
} satisfies Meta;
export default meta;

export const Contract: StoryObj = {
  render: () => (
    <TaskList
      groups={[
        {
          id: "needs_you",
          title: "Needs you",
          count: "2",
          items: [
            {
              id: "answer",
              href: "#answer",
              title: "Fix the sign-in button on small phones",
              repository: "example/storefront",
              startedBy: "Started by you",
              status: "Needs your answer",
              state: "waiting",
              tone: "attention",
              time: "2m ago",
              dateTime: "2026-01-02T10:00:00Z",
            },
            {
              id: "failed",
              href: "#failed",
              title: "Speed up the search page",
              repository: "example/field-notes",
              startedBy: "Priya Nair",
              status: "Failed",
              state: "failed",
              tone: "danger",
              time: "40m ago",
              dateTime: "2026-01-02T09:22:00Z",
            },
          ],
        },
        {
          id: "done",
          title: "Done",
          count: "1",
          items: [
            {
              id: "done",
              href: "#done",
              title: "Add a notes line to the README",
              repository: "example/field-notes",
              startedBy: "Started by you",
              status: "Done",
              state: "done",
              time: "1h ago",
              dateTime: "2026-01-02T09:00:00Z",
            },
          ],
        },
      ]}
      title="Tasks"
      toolbar={
        <SearchField
          clearLabel="Clear search"
          aria-label="Search tasks"
          placeholder="Search tasks"
        />
      }
    />
  ),
};
