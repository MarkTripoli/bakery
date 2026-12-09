import { CheckHostsCard } from "../../pages/projects/CheckHostsCard.tsx";
import { CheckHostsStoryFrame } from "./CheckHostsStoryFrame.tsx";
import {
  type HostsStoryScenario,
  storyApi,
  storyRepository,
} from "./check-hosts-story-data.ts";

const meta = { title: "Bakery/Pages/Repository/CheckHostsCard" };
export default meta;

const card = (
  scenario: HostsStoryScenario,
  options: Readonly<{ archived?: boolean; canManage?: boolean }> = {},
) => ({
  render: () => (
    <CheckHostsStoryFrame
      api={storyApi(scenario)}
      online={scenario !== "offline"}
    >
      <CheckHostsCard
        repository={storyRepository(options.archived)}
        canManage={options.canManage ?? true}
        allow={null}
        onAllowHandled={() => undefined}
      />
    </CheckHostsStoryFrame>
  ),
});

export const Ready = card("ready");
export const Empty = card("empty");
export const Unreadable = card("unreadable");
export const LoadError = card("error");
export const Offline = card("offline");
export const Archived = card("ready", { archived: true });
export const NonAdmin = card("ready", { canManage: false });
