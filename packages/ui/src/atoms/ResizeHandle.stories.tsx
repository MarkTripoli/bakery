import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { ResizeHandle, Text } from "@bakery/ui";

const meta = {
  title: "Bakery/Atoms/ResizeHandle",
  parameters: { catalogId: "ui.resizeHandle", requiredCases: ["contract"] },
} satisfies Meta;
export default meta;

export const Contract: StoryObj = {
  render: () => {
    const [width, setWidth] = useState(544);
    return (
      <div>
        <ResizeHandle
          label="Resize the tool panel"
          edge="left"
          title="Drag, or use the arrow keys. Double-click to reset."
          valueText={`${width} pixels`}
          chipText={`${width} px`}
          min={320}
          max={720}
          value={width}
          onResize={setWidth}
          onReset={() => setWidth(544)}
        />
        <Text>{width}</Text>
        <div>
          <ResizeHandle
            label="Resize the tool panel while dragging"
            edge="right"
            state="dragging"
            title="Drag, or use the arrow keys. Double-click to reset."
            valueText={`${width} pixels`}
            chipText={`${width} px`}
            min={320}
            max={720}
            value={width}
            onResize={setWidth}
            onReset={() => setWidth(544)}
          />
          <Text>{width}</Text>
        </div>
      </div>
    );
  },
};
