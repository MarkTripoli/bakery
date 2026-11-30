import type { Meta, StoryObj } from "@storybook/react-vite";
import { PageSkeleton, Stack } from "@bakery/ui";

const meta = {
  title: "Bakery/Organisms/PageSkeleton",
  parameters: { catalogId: "ui.pageSkeleton", requiredCases: ["contract"] },
} satisfies Meta;
export default meta;

export const Contract: StoryObj = {
  render: () => (
    <Stack gap="spacious">
      <PageSkeleton
        data-testid="skeleton-table"
        label="Loading"
        variant="table"
      />
      <PageSkeleton
        data-testid="skeleton-detail"
        label="Loading"
        variant="detail"
      />
      <PageSkeleton
        data-testid="skeleton-settings"
        label="Loading"
        variant="settings"
      />
      <PageSkeleton
        data-testid="skeleton-task"
        label="Loading"
        variant="task"
      />
    </Stack>
  ),
};
