import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button, Inline, Stack, StatusBadge, Text } from "@bakery/ui";

const meta = {
  title: "Bakery/Atoms/Inline",
  parameters: { catalogId: "ui.inline", requiredCases: ["contract"] },
} satisfies Meta;
export default meta;

export const Contract: StoryObj = {
  render: () => (
    <Stack>
      <Inline gap="compact">
        <StatusBadge status="healthy">Healthy</StatusBadge>
        <Text>Compact</Text>
      </Inline>
      <div style={{ inlineSize: "8rem", maxInlineSize: "100%" }}>
        <Inline
          data-semantic-interaction="wrapped"
          gap="standard"
        >
          <StatusBadge status="active">Active</StatusBadge>
          <Text>Standard wrapping</Text>
        </Inline>
      </div>
      <Inline gap="spacious">
        <StatusBadge status="queued">Queued</StatusBadge>
        <Text>Spacious</Text>
      </Inline>
      <Inline variant="split">
        <Text>First column</Text>
        <Text>Second column</Text>
      </Inline>
      <Inline variant="end">
        <Button variant="secondary">Back</Button>
        <Button>Publish</Button>
      </Inline>
      <Inline variant="center">
        <Button variant="secondary">Back</Button>
        <Button variant="secondary">Home</Button>
      </Inline>
      <Inline variant="between">
        <Text>Heading block</Text>
        <Button variant="secondary">Add</Button>
      </Inline>
      <Inline variant="trailing">
        <Text>A row that keeps its action at the end</Text>
        <Button variant="secondary">Update</Button>
      </Inline>
      <Inline variant="thirds">
        <Text>One</Text>
        <Text>Two</Text>
        <Text>Three</Text>
      </Inline>
      <Inline variant="quarters">
        <Text>One</Text>
        <Text>Two</Text>
        <Text>Three</Text>
        <Text>Four</Text>
      </Inline>
      <Inline variant="aside">
        <Text>Pick list</Text>
        <Text>What it picks</Text>
      </Inline>
      <Inline variant="rail">
        <Text>Content</Text>
        <Text>Side panels</Text>
      </Inline>
      <Inline variant="actions">
        <Button variant="secondary">Cancel</Button>
        <Button>Confirm</Button>
      </Inline>
    </Stack>
  ),
};
