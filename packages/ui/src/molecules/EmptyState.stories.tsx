import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button, EmptyState, IconGlyph, Spacer, Stack } from "@bakery/ui";

const meta = {
  title: "Bakery/Molecules/EmptyState",
  parameters: { catalogId: "ui.emptyState", requiredCases: ["contract"] },
} satisfies Meta;
export default meta;

const BaseContract: StoryObj = {
  render: () => (
    <Stack>
      <EmptyState
        action={<Button>New task</Button>}
        title="Start your first task"
        description="New tasks will appear here."
        variant="firstUse"
      />
      <EmptyState
        action={<Button variant="secondary">Clear search</Button>}
        title="No tasks match"
        description="Try a broader search."
        variant="filtered"
      />
      <EmptyState
        action={<Button variant="quiet">Review history</Button>}
        title="Everything is complete"
        description="There is nothing left to review."
        variant="complete"
      />
      <EmptyState
        title="No updates yet"
        description="This card spans the whole column instead of stopping at the content width."
        span="column"
      />
    </Stack>
  ),
};

const CenteredStory: StoryObj = {
  render: () => (
    <EmptyState
      layout="centered"
      icon={<IconGlyph name="chat" size="large" />}
      title="No messages yet. Say what you want done, or ask the agent to plan it."
    />
  ),
};

const StartAlignedStory: StoryObj = {
  render: () => (
    <EmptyState
      layout="centered"
      align="start"
      titleStyle="heading"
      title="This page was not found"
      description="It may not exist, or you may not have access to it."
      action={<Button variant="secondary">Back to work</Button>}
    />
  ),
};

export const Contract: StoryObj = {
  render: (args, context) => (
    <Stack gap="spacious">
      {BaseContract.render?.(args, context)}
      <Spacer />
      {CenteredStory.render?.(args, context)}
      <Spacer />
      {StartAlignedStory.render?.(args, context)}
    </Stack>
  ),
};
