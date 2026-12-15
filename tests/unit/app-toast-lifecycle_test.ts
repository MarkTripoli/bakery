import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  type AppToastTone,
  presentToast,
  type ToastPort,
} from "../../apps/web/src/components/app-toast-lifecycle.ts";

type Shown = { id: string; duration: number; onAutoClose: () => void };

function recordingPort() {
  const shown: Shown[] = [];
  const dismissed: string[] = [];
  const port: ToastPort<string> = {
    custom: (_render, options) => shown.push(options),
    dismiss: (id) => dismissed.push(id),
  };
  return { port, shown, dismissed };
}

function present(
  port: ToastPort<string>,
  tone: AppToastTone,
  hasAction = false,
  onDismiss: () => void = () => undefined,
) {
  return presentToast(port, {
    id: "toast-1",
    tone,
    hasAction,
    render: () => "content",
    onDismiss,
  });
}

test("a toast that closes on its own tells its owner it was dismissed", () => {
  const { port, shown } = recordingPort();
  let dismissals = 0;
  present(port, "success", false, () => {
    dismissals += 1;
  });
  assertEquals(shown.length, 1);
  assertEquals(shown[0]?.id, "toast-1");
  assertEquals(shown[0]?.duration, 6000);
  shown[0]?.onAutoClose();
  assertEquals(dismissals, 1);
});

test("success and information toasts close after six seconds, ten with an action", () => {
  const { port, shown } = recordingPort();
  present(port, "information");
  present(port, "success", true);
  assertEquals(shown.map((toast) => toast.duration), [6000, 10000]);
});

test("warning and error toasts stay until the person dismisses them", () => {
  const { port, shown } = recordingPort();
  present(port, "warning");
  present(port, "error");
  assertEquals(shown.map((toast) => toast.duration), [
    Number.POSITIVE_INFINITY,
    Number.POSITIVE_INFINITY,
  ]);
});

test("clearing a presented toast dismisses that toast and no other", () => {
  const { port, dismissed } = recordingPort();
  const clear = present(port, "error");
  assertEquals(dismissed, []);
  clear();
  assertEquals(dismissed, ["toast-1"]);
});
