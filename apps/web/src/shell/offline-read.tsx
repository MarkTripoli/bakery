import * as UI from "@bakery/ui";

export const waitsForConnection = (
  read: Readonly<{ isPending: boolean; isPaused: boolean }>,
) => read.isPending && read.isPaused;

export function OfflineRead({ message }: { readonly message: string }) {
  return <UI.Text role="status" variant="muted">{message}</UI.Text>;
}
