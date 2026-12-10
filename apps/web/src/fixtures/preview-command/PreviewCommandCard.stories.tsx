import { PreviewCommandCard } from "../../pages/projects/PreviewCommandCard.tsx";
import { CheckHostsStoryFrame } from "../check-hosts/CheckHostsStoryFrame.tsx";
import { storyRepository } from "../check-hosts/check-hosts-story-data.ts";
import {
  previewCommandApi,
  type PreviewCommandStoryScenario,
} from "./preview-command-story-data.ts";

const meta = { title: "Bakery/Pages/Repository/PreviewCommandCard" };
export default meta;

const card = (
  scenario: PreviewCommandStoryScenario,
  options: Readonly<{ archived?: boolean; canManage?: boolean }> = {},
) => ({
  render: () => (
    <CheckHostsStoryFrame
      api={previewCommandApi(scenario)}
      online={scenario !== "offline"}
    >
      <PreviewCommandCard
        repository={storyRepository(options.archived)}
        canManage={options.canManage ?? true}
      />
    </CheckHostsStoryFrame>
  ),
});

export const DefaultCommand = card("default");
export const CustomCommand = card("custom");
export const NoCommand = card("none");
export const Unreadable = card("unreadable");
export const NotReadYet = card("unseen");
export const LoadError = card("error");
export const Offline = card("offline");
export const Archived = card("default", { archived: true });
export const NonAdmin = card("default", { canManage: false });
