import { CheckHostsSheet } from "../../pages/projects/CheckHostsSheet.tsx";
import { CheckHostsStoryFrame } from "./CheckHostsStoryFrame.tsx";
import {
  type HostsStoryWrite,
  manyStoryHosts,
  storyApi,
  storyHosts,
  storyRepository,
} from "./check-hosts-story-data.ts";

const meta = { title: "Bakery/Pages/Repository/CheckHostsSheet" };
export default meta;

const settle = () => new Promise((resolve) => setTimeout(resolve, 80));

const typeHost = async (root: Document, host: string) => {
  const input = root.querySelector<HTMLInputElement>('input[name="host"]');
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set;
  if (input === null || setter === undefined) return;
  setter.call(input, host);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await settle();
  const press = (name: string) =>
    [...root.querySelectorAll("button")].find((button) =>
      button.textContent === name
    )?.click();
  press("Add");
  await settle();
};

const press = async (root: Document, name: string) => {
  [...root.querySelectorAll("button")].find((button) =>
    button.textContent === name
  )?.click();
  await settle();
};

const sheet = (
  options: Readonly<{
    initialHosts?: readonly string[];
    write?: HostsStoryWrite;
    host?: string;
    save?: boolean;
    many?: number;
  }> = {},
) => {
  const saved = options.many === undefined
    ? storyHosts()
    : manyStoryHosts(options.many);
  return {
    render: () => (
      <CheckHostsStoryFrame api={storyApi("ready", options.write, saved)}>
        <CheckHostsSheet
          repository={storyRepository()}
          saved={saved}
          initialHosts={options.initialHosts ?? []}
          onReload={() =>
            Promise.resolve(saved)}
          onClose={() => undefined}
        />
      </CheckHostsStoryFrame>
    ),
    play: async ({ canvasElement }: { canvasElement: HTMLElement }) => {
      await settle();
      const root = canvasElement.ownerDocument;
      if (options.host !== undefined) await typeHost(root, options.host);
      if (options.save === true) await press(root, "Save hosts");
    },
  };
};

export const NewRow = sheet({ initialHosts: ["registry.example.com"] });
export const AlreadyAllowed = sheet({ initialHosts: ["jsr.io"] });
export const ValidationError = sheet({ host: "*.example.com" });
export const Refusal = sheet({
  host: "registry.example.com",
  write: "refused",
  save: true,
});
export const Conflict = sheet({
  host: "registry.example.com",
  write: "conflict",
  save: true,
});
export const ThirtyTwoHosts = sheet({ many: 32 });
