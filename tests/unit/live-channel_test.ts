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

function problem(requestId: string, retryable: boolean) {
  return {
    type: "problem",
    requestId,
    problem: {
      type: "about:blank",
      title: retryable ? "Unavailable" : "Not found",
      status: retryable ? 503 : 404,
      code: retryable ? "UNAVAILABLE" : "RESOURCE_NOT_FOUND",
      detail: "The scope could not be subscribed.",
      instance: "https://bakery.test/tasks",
      requestId,
      traceId: "trace",
      retryable,
    },
  };
}

async function withFakeSocket(run: () => Promise<void>) {
  const original = {
    WebSocket: globalThis.WebSocket,
    addEventListener: globalThis.addEventListener,
    removeEventListener: globalThis.removeEventListener,
  };
  FakeSocket.opened = [];
  globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
  globalThis.addEventListener = () => {};
  globalThis.removeEventListener = () => {};
  try {
    await run();
  } finally {
    globalThis.WebSocket = original.WebSocket;
    globalThis.addEventListener = original.addEventListener;
    globalThis.removeEventListener = original.removeEventListener;
  }
}

async function liveTask(url: string, states: LiveState[]) {
  const task = joinChannel(
    url,
    listenerOf([{ type: "task", id: TASK }], states),
  );
  await settle();
  const socket = FakeSocket.opened.at(-1)!;
  socket.receive(HELLO);
  socket.receive(cursor(socket.requestFor(TASK)));
  return { task, socket };
}

function cursor(requestId: string) {
  return { type: "cursor", requestId, cursor: "1", highwater: "1" };
}

test("a refused scope fails alone; the live task and a later inbox stay live (#1848)", () =>
  withFakeSocket(async () => {
    const taskStates: LiveState[] = [];
    const missingStates: LiveState[] = [];
    const inboxStates: LiveState[] = [];
    const url = "ws://test/one-refused-scope";
    const { task, socket: first } = await liveTask(url, taskStates);
    assertEquals(taskStates.at(-1), "live");

    const missing = joinChannel(
      url,
      listenerOf([{ type: "task", id: MISSING }], missingStates),
    );
    await settle();
    const refused = first.requestFor(MISSING);
    assertEquals(refused === "" || refused === first.requestFor(TASK), false);
    first.receive(problem(refused, false));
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
  }));

test("a refused scope subscribes again once a surface leaves and rejoins it (#1848)", () =>
  withFakeSocket(async () => {
    const url = "ws://test/rejoin-refused-scope";
    const { task } = await liveTask(url, []);
    const scope: LiveScope = { type: "task", id: MISSING };
    const missing = joinChannel(url, listenerOf([scope], []));
    await settle();
    const first = FakeSocket.opened.at(-1)!;
    first.receive(problem(first.requestFor(MISSING), false));
    await settle();
    const second = FakeSocket.opened.at(-1)!;
    second.receive(HELLO);
    assertEquals(second.requestFor(MISSING), "");
    missing.leave();
    await settle();
    const again = joinChannel(url, listenerOf([scope], []));
    await settle();
    assertEquals(second.requestFor(MISSING) === "", false);
    again.leave();
    task.leave();
    await settle();
  }));

test("a retryable problem does not block its scope (#1848)", () =>
  withFakeSocket(async () => {
    const url = "ws://test/retryable-problem";
    const { task, socket: first } = await liveTask(url, []);
    const missing = joinChannel(
      url,
      listenerOf([{ type: "task", id: MISSING }], []),
    );
    await settle();
    first.receive(problem(first.requestFor(MISSING), true));
    await settle();
    assertEquals(FakeSocket.opened.at(-1), first);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const second = FakeSocket.opened.at(-1)!;
    assertEquals(second === first, false);
    second.receive(HELLO);
    assertEquals(second.requestFor(MISSING) === "", false);
    missing.leave();
    task.leave();
    await settle();
  }));

test("a channel left holding only refused scopes stays the one channel for its url (#1848)", () =>
  withFakeSocket(async () => {
    const url = "ws://test/only-refused-left";
    const { task } = await liveTask(url, []);
    const missing = joinChannel(
      url,
      listenerOf([{ type: "task", id: MISSING }], []),
    );
    await settle();
    const first = FakeSocket.opened.at(-1)!;
    first.receive(problem(first.requestFor(MISSING), false));
    await settle();
    FakeSocket.opened.at(-1)!.receive(HELLO);
    task.leave();
    await settle();
    const before = FakeSocket.opened.length;
    const inbox = joinChannel(
      url,
      listenerOf([{ type: "inbox", id: "org" }], []),
    );
    await settle();
    assertEquals(FakeSocket.opened.length, before + 1);
    assertEquals(inbox.channel, missing.channel);
    inbox.leave();
    missing.leave();
    await settle();
  }));
