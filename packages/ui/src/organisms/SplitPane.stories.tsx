import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { SplitPane, Text } from "@bakery/ui";

const meta = {
  title: "Bakery/Organisms/SplitPane",
  parameters: { catalogId: "ui.splitPane", requiredCases: ["contract"] },
} satisfies Meta;
export default meta;

export const Contract: StoryObj = {
  render: () => {
    const [wide, setWide] = useState(false);
    return (
      <>
        <SplitPane
          list={
            <Text>
              {wide ? "The list, beside the viewer" : "The list alone"}
            </Text>
          }
          viewer={<Text>The open file</Text>}
          onWideChange={setWide}
          handleLabel="Resize the file viewer"
          handleTitle="Drag, or use the arrow keys. Double-click to reset."
          valueText={(width) => `File viewer, ${width} pixels wide`}
          chipText={(width) => `${width} px`}
        />
        <SplitPane
          list={<Text>The list with nothing open</Text>}
          viewer={null}
          handleLabel="Resize the file viewer"
          handleTitle="Drag, or use the arrow keys. Double-click to reset."
          valueText={(width) => `File viewer, ${width} pixels wide`}
          chipText={(width) => `${width} px`}
        />
      </>
    );
  },
};
