import type { Meta, StoryObj } from "@storybook/react-vite";
import { DeviceScreen, Stack, Text } from "@bakery/ui";

const meta = {
  title: "Bakery/Molecules/DeviceScreen",
  parameters: { catalogId: "ui.deviceScreen", requiredCases: ["contract"] },
} satisfies Meta;
export default meta;

const screen = "data:image/svg+xml;charset=utf-8," +
  encodeURIComponent(
    "<svg xmlns='http://www.w3.org/2000/svg' width='360' height='780'><rect width='360' height='780' fill='white'/><text x='24' y='80' font-family='sans-serif' font-size='28'>Notes</text></svg>",
  );

export const Contract: StoryObj = {
  render: () => (
    <Stack gap="standard">
      <Text>A phone screenshot in its frame</Text>
      <DeviceScreen alt="Screen of the emulator" src={screen} />
      <Text>The same frame dimmed while the emulator stops</Text>
      <DeviceScreen
        alt="Screen of the emulator, stopping"
        src={screen}
        state="dimmed"
      />
      <Text>The frame while the screenshot loads</Text>
      <DeviceScreen alt="Screen of the emulator" src={null} />
      <Text>
        The next frame loading over the last one keeps the frame behind its
        skeleton
      </Text>
      <DeviceScreen alt="Screen of the emulator" loading src={screen} />
      <Text>A screen that takes taps and keys</Text>
      <DeviceScreen
        alt="Screen of the emulator, taking input"
        onTap={() => undefined}
        src={screen}
        tabIndex={0}
      />
    </Stack>
  ),
};
