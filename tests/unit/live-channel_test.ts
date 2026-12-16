import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  joinChannel,
  type LiveListener,
  type LiveScope,
  type LiveState,
} from "../../apps/web/src/api/live-channel.ts";

type Sent = { requestId: string; scopes: LiveScope[] };

class FakeSocket {
  static opened: FakeSocket[] = [];
  readonly sent: Sent[] = [];
  closed = false;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readonly url: string;
  constructor(url: string) {
    this.url = url;
    FakeSocket.opened.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data) as Sent);
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.onclose?.();
  }
  receive(frame: Record<string, unknown>) {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
  requestFor(id: string) {
    return this.sent.find((entry) => entry.scopes[0].id === id)?.requestId ??
      "";
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

function listenerOf(scopes: LiveScope[], states: LiveState[]): LiveListener {
  return {
    scopes,
    onActivity: () => {},
    onState: (state) => states.push(state),
  };
}

const TASK = "11111111-1111-4111-8111-111111111111";
const MISSING = "22222222-2222-4222-8222-222222222222";

const HELLO = {
  type: "hello",
  protocolVersion: 1,
  connectionId: "44444444-4444-4444-8444-444444444444",
  highwater: "0",
  retainedFrom: "0",
};

function cursor(requestId: string) {
  return { type: "cursor", requestId, cursor: "1", highwater: "1" };
}

test("a refused scope fails alone; the live task and a later inbox stay live (#1848)", async () => {
  const original = globalThis.WebSocket;
  globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
  globalThis.addEventListener ??= () => {};
  globalThis.removeEventListener ??= () => {};
  try {
    const taskStates: LiveState[] = [];
    const missingStates: LiveState[] = [];
    const inboxStates: LiveState[] = [];
    const url = "ws://test/one-refused-scope";
    const task = joinChannel(
      url,
      listenerOf([{ type: "task", id: TASK }], taskStates),
    );
    await settle();
    const first = FakeSocket.opened.at(-1)!;
    first.receive(HELLO);
    first.receive(cursor(first.requestFor(TASK)));
    assertEquals(taskStates.at(-1), "live");

    const missing = joinChannel(
      url,
      listenerOf([{ type: "task", id: MISSING }], missingStates),
    );
    await settle();
    const refused = first.requestFor(MISSING);
    assertEquals(refused === "" || refused === first.requestFor(TASK), false);
    first.receive({
      type: "problem",
      requestId: refused,
      problem: {
        type: "about:blank",
        title: "Not found",
        status: 404,
        code: "RESOURCE_NOT_FOUND",
        detail: "The task was not found.",
        instance: "https://bakery.test/tasks",
        requestId: refused,
        traceId: "trace",
        retryable: false,
      },
    });
    await settle();
    const second = FakeSocket.opened.at(-1)!;
    assertEquals(second === first, false);
    second.receive(HELLO);
    assertEquals(second.sent.map((entry) => entry.scopes[0].id), [TASK]);
    second.receive(cursor(second.requestFor(TASK)));
    assertEquals(taskStates.at(-1), "live");
    assertEquals(missingStates.at(-1), "lost");

    const inbox = joinChannel(
      url,
      listenerOf([{ type: "inbox", id: "org" }], inboxStates),
    );
    await settle();
    const inboxRequest = second.requestFor("org");
    assertEquals(inboxRequest === "", false);
    second.receive(cursor(inboxRequest));
    assertEquals(inbox.state, "live");
    assertEquals(taskStates.at(-1), "live");
    assertEquals(second.closed, false);
    task.leave();
    missing.leave();
    inbox.leave();
    await settle();
  } finally {
    globalThis.WebSocket = original;
  }
});
