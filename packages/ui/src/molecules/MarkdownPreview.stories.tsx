import type { Meta, StoryObj } from "@storybook/react-vite";
import { MarkdownPreview, Stack } from "@bakery/ui";
import { markdownGuide, markdownLabels } from "../fixtures/markdown.ts";

const meta = {
  title: "Bakery/Molecules/MarkdownPreview",
  parameters: { catalogId: "ui.markdownPreview", requiredCases: ["contract"] },
} satisfies Meta;
export default meta;

export const Contract: StoryObj = {
  render: () => (
    <Stack>
      <MarkdownPreview labels={markdownLabels} text={markdownGuide} />
      <MarkdownPreview cut labels={markdownLabels} text={markdownGuide} />
    </Stack>
  ),
};
