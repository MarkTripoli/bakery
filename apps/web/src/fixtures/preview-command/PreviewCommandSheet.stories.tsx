import { PreviewCommandSheet } from "../../pages/projects/PreviewCommandSheet.tsx";
import { CheckHostsStoryFrame } from "../check-hosts/CheckHostsStoryFrame.tsx";
import { storyRepository } from "../check-hosts/check-hosts-story-data.ts";
import {
  previewCommandApi,
  type PreviewCommandStoryScenario,
  type PreviewCommandStoryWrite,
  storyPreviewCommand,
} from "./preview-command-story-data.ts";

const meta = { title: "Bakery/Pages/Repository/PreviewCommandSheet" };
export default meta;

const settle = () => new Promise((resolve) => setTimeout(resolve, 80));

const typeInto = async (root: Document, name: string, value: string) => {
  const input = root.querySelector<HTMLInputElement>(`input[name="${name}"]`);
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set;
  if (input === null || setter === undefined) return;
  setter.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await settle();
};

const press = async (root: Document, name: string) => {
  [...root.querySelectorAll("button")].find((button) =>
    button.textContent === name
  )?.click();
  await settle();
};

const sheet = (
  scenario: PreviewCommandStoryScenario,
  options: Readonly<{
    write?: PreviewCommandStoryWrite;
    command?: string;
    port?: string;
    save?: boolean;
  }> = {},
) => {
  const saved = storyPreviewCommand(scenario);
  return {
    render: () => (
      <CheckHostsStoryFrame api={previewCommandApi(scenario, options.write)}>
        <PreviewCommandSheet
          repository={storyRepository()}
          saved={saved}
          onReload={() =>
            Promise.resolve(saved)}
          onClose={() => undefined}
        />
      </CheckHostsStoryFrame>
    ),
    play: async ({ canvasElement }: { canvasElement: HTMLElement }) => {
      await settle();
      const root = canvasElement.ownerDocument;
      if (options.command !== undefined) {
        await typeInto(root, "command", options.command);
      }
      if (options.port !== undefined) {
        await press(root, "Advanced");
        await typeInto(root, "port", options.port);
      }
      if (options.save === true) await press(root, "Save");
    },
  };
};

export const FromDefault = sheet("default");
export const FromCustom = sheet("custom");
export const NoDefault = sheet("none", { save: true });
export const PortError = sheet("default", {
  command: "pnpm dev:web",
  port: "70000",
  save: true,
});
export const Conflict = sheet("default", {
  command: "pnpm dev:web",
  write: "conflict",
  save: true,
});
export const SaveFailed = sheet("default", {
  command: "pnpm dev:web",
  write: "down",
  save: true,
});
