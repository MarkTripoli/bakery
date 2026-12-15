import * as UI from "@bakery/ui";
import { LoadingArea } from "../shell/offline-read.tsx";

export function MachineLoading(
  { label, page = false }: { label: string; page?: boolean },
) {
  return (
    <LoadingArea page={page}>
      <UI.Stack gap="compact" role="status" aria-busy="true" aria-label={label}>
        <UI.Skeleton shape="row" />
        <UI.Skeleton shape="row" />
        <UI.Skeleton shape="row" />
      </UI.Stack>
    </LoadingArea>
  );
}
