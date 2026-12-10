import { useSyncExternalStore } from "react";
import * as UI from "@bakery/ui";
import { previewCommandNotice } from "./preview-command-notice.ts";

export function PreviewCommandToast() {
  const message = useSyncExternalStore(
    previewCommandNotice.subscribe,
    previewCommandNotice.get,
  );
  if (message === null) return null;
  return (
    <UI.Toast
      data-testid="preview-command-toast"
      tone="success"
      onDismiss={() => previewCommandNotice.set(null)}
    >
      {message}
    </UI.Toast>
  );
}
