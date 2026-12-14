export type AppToastTone = "success" | "information" | "warning" | "error";

export type ToastPort<Content> = Readonly<{
  custom: (
    render: () => Content,
    options: { id: string; duration: number; onAutoClose: () => void },
  ) => unknown;
  dismiss: (id: string) => unknown;
}>;

const SHORT_DISPLAY_MS = 6000;
const ACTION_DISPLAY_MS = 10000;

export function displayMs(tone: AppToastTone, hasAction: boolean): number {
  if (hasAction) return ACTION_DISPLAY_MS;
  return tone === "success" || tone === "information"
    ? SHORT_DISPLAY_MS
    : Number.POSITIVE_INFINITY;
}

export function presentToast<Content>(
  port: ToastPort<Content>,
  shown: Readonly<{
    id: string;
    tone: AppToastTone;
    hasAction: boolean;
    render: () => Content;
    onDismiss: () => void;
  }>,
): () => void {
  port.custom(shown.render, {
    id: shown.id,
    duration: displayMs(shown.tone, shown.hasAction),
    onAutoClose: shown.onDismiss,
  });
  return () => {
    port.dismiss(shown.id);
  };
}
