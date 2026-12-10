import * as UI from "@bakery/ui";

export function PreviewCommandToast(
  { message, onDismiss }: Readonly<{
    message: string | null;
    onDismiss: () => void;
  }>,
) {
  if (message === null) return null;
  return (
    <UI.Toast
      data-testid="preview-command-toast"
      tone="success"
      onDismiss={onDismiss}
    >
      {message}
    </UI.Toast>
  );
}
