import type { Meta, StoryObj } from "@storybook/react-vite";
import { PreviewFrame, Stack, Text } from "@bakery/ui";

const meta = {
  title: "Bakery/Organisms/PreviewFrame",
  parameters: { catalogId: "ui.previewFrame", requiredCases: ["contract"] },
} satisfies Meta;
export default meta;

const pageNamed = (label: string) =>
  "data:text/html;charset=utf-8," +
  encodeURIComponent(
    `<!doctype html><title>Field Notes</title><body style='font-family:sans-serif;margin:16px'><main aria-label='${label}'><h1>Notes</h1><p>12 notes, newest first</p></main></body>`,
  );

export const Contract: StoryObj = {
  render: () => (
    <Stack gap="standard">
      <Text>A running app, fit to the space</Text>
      <div style={{ blockSize: "40dvh", inlineSize: "100%" }}>
        <PreviewFrame
          name="preview-contract-fit"
          src={pageNamed("Fit to the space")}
          title="Preview of Add a notes line to the README"
        />
      </div>
      <Text>The same app laid out at a laptop width</Text>
      <div style={{ blockSize: "40dvh", inlineSize: "100%" }}>
        <PreviewFrame
          deviceWidth={1280}
          name="preview-contract-laptop"
          src={pageNamed("Laptop width")}
          title="Preview of Add a notes line to the README at a laptop width"
        />
      </div>
    </Stack>
  ),
};
