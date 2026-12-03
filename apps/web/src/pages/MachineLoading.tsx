import * as UI from "@bakery/ui";
import { LoadingArea } from "../shell/offline-read.tsx";

export function MachineLoading({ label }: { label: string }) {
  return (
    <LoadingArea>
      <UI.Stack gap="compact" role="status" aria-label={label}>
        <UI.Skeleton shape="row" />
        <UI.Skeleton shape="row" />
        <UI.Skeleton shape="row" />
      </UI.Stack>
    </LoadingArea>
  );
}
