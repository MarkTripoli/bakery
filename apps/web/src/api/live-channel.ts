import { contractSchemas } from "@bakery/contracts/contracts";

export type LiveState = "idle" | "connecting" | "live" | "lost";

export type LiveScope = Readonly<{
  type: "task" | "conversation" | "application" | "memory" | "inbox";
  id: string;
}>;

const MAX_BACKOFF_MS = 15_000;

export type LiveListener = {
  readonly scopes: readonly LiveScope[];
  readonly onActivity: () => void;
  readonly onState: (state: LiveState) => void;
};

export type Channel = {
  readonly socketUrl: string;
  readonly listeners: Set<LiveListener>;
  online: () => void;
  socket: WebSocket | null;
  state: LiveState;
  subscribed: string;
  greeted: boolean;
  requests: Map<string, string>;
  rejected: Set<string>;
  everLive: boolean;
  retries: number;
  timer: ReturnType<typeof setTimeout> | null;
  queued: boolean;
  reconnectAtOnce: boolean;
};

const channels = new Map<string, Channel>();

export const scopeKey = (scopes: readonly LiveScope[]) =>
  scopes.map((scope) => `${scope.type}:${scope.id}`).join(",");

function sharedScopes(channel: Channel): LiveScope[] {
  const shared = new Map<string, LiveScope>();
  for (const listener of channel.listeners) {
    for (const scope of listener.scopes) {
      if (channel.rejected.has(`${scope.type}:${scope.id}`)) continue;
      shared.set(`${scope.type}:${scope.id}`, scope);
    }
  }
  return [...shared.values()];
}

function lostState(channel: Channel): LiveState {
  return channel.everLive ? "lost" : "idle";
}

function listenerState(channel: Channel, listener: LiveListener): LiveState {
  const refused = listener.scopes.every((scope) =>
    channel.rejected.has(`${scope.type}:${scope.id}`)
  );
  return refused ? lostState(channel) : channel.state;
}

function publish(channel: Channel, state: LiveState) {
  if (channel.state === state) return;
  channel.state = state;
  for (const listener of channel.listeners) {
    listener.onState(listenerState(channel, listener));
  }
}

function announceActivity(channel: Channel) {
  for (const listener of channel.listeners) listener.onActivity();
}

function scheduleReconnect(channel: Channel) {
  if (channel.listeners.size === 0) return;
  const delay = channel.reconnectAtOnce
    ? 0
    : Math.min(1000 * 2 ** channel.retries++, MAX_BACKOFF_MS);
  channel.reconnectAtOnce = false;
  if (channel.timer !== null) globalThis.clearTimeout(channel.timer);
  channel.timer = globalThis.setTimeout(() => {
    channel.timer = null;
    connect(channel);
  }, delay);
}

function subscribe(channel: Channel, socket: WebSocket, scopes: LiveScope[]) {
  for (const scope of scopes) {
    const requestId = crypto.randomUUID();
    channel.requests.set(requestId, `${scope.type}:${scope.id}`);
    socket.send(
      JSON.stringify({
        type: "subscribe",
        requestId,
        scopes: [scope],
        after: null,
      }),
    );
  }
}

function connect(channel: Channel) {
  if (channel.listeners.size === 0) return;
  if (sharedScopes(channel).length === 0) return;
  const socket = new WebSocket(channel.socketUrl);
  channel.socket = socket;
  channel.greeted = false;
  channel.requests = new Map();
  publish(channel, "connecting");
  socket.onmessage = (event) => {
    if (channel.socket !== socket) return;
    let value: unknown;
    try {
      value = JSON.parse(String(event.data));
    } catch {
      return;
    }
    const parsed = contractSchemas.WebSocketFrame.safeParse(value);
    if (!parsed.success) return;
    const frame = parsed.data;
    if (frame.type === "hello") {
      const wanted = sharedScopes(channel);
      channel.greeted = true;
      channel.subscribed = scopeKey(wanted);
      subscribe(channel, socket, wanted);
      return;
    }
    const refused = channel.requests.get(frame.requestId ?? "");
    if (frame.type === "problem" && refused !== undefined) {
      if (frame.problem.retryable) {
        socket.close();
        return;
      }
      channel.rejected.add(refused);
      channel.reconnectAtOnce = true;
      socket.close();
      return;
    }
    if (frame.type === "reset_required") {
      socket.close();
      return;
    }
    if (
      (frame.type === "cursor" || frame.type === "events") &&
      channel.requests.has(frame.requestId ?? "")
    ) {
      const caughtUp = frame.type === "cursor" && channel.state === "live";
      if (frame.type === "cursor") {
        channel.everLive = true;
        channel.retries = 0;
        publish(channel, "live");
      }
      if (!caughtUp) announceActivity(channel);
    }
  };
  socket.onclose = () => {
    if (channel.socket !== socket) return;
    channel.socket = null;
    publish(channel, lostState(channel));
    scheduleReconnect(channel);
  };
  socket.onerror = () => socket.close();
}

function teardown(channel: Channel) {
  if (channel.timer !== null) {
    globalThis.clearTimeout(channel.timer);
    channel.timer = null;
  }
  const socket = channel.socket;
  channel.socket = null;
  socket?.close();
  globalThis.removeEventListener("online", channel.online);
  for (const [key, candidate] of channels) {
    if (candidate === channel) channels.delete(key);
  }
}

function reconcile(channel: Channel) {
  if (channel.queued) return;
  channel.queued = true;
  queueMicrotask(() => {
    channel.queued = false;
    applyScopes(channel);
  });
}

function forgetUnheldRejections(channel: Channel) {
  const held = new Set(
    [...channel.listeners].flatMap((listener) =>
      listener.scopes.map((scope) => `${scope.type}:${scope.id}`)
    ),
  );
  for (const key of channel.rejected) {
    if (!held.has(key)) channel.rejected.delete(key);
  }
}

function rest(channel: Channel) {
  if (channel.timer !== null) {
    globalThis.clearTimeout(channel.timer);
    channel.timer = null;
  }
  const socket = channel.socket;
  channel.socket = null;
  socket?.close();
}

function applyScopes(channel: Channel) {
  forgetUnheldRejections(channel);
  const next = sharedScopes(channel);
  if (channel.listeners.size === 0) {
    teardown(channel);
    return;
  }
  if (next.length === 0) {
    rest(channel);
    return;
  }
  if (channel.socket === null) {
    if (channel.timer === null) connect(channel);
    return;
  }
  if (!channel.greeted) return;
  const subscribed = scopeKey(next);
  if (channel.subscribed === subscribed) return;
  const nextKeys = new Set(next.map((scope) => `${scope.type}:${scope.id}`));
  const held = channel.subscribed.split(",");
  const dropped = held.some((entry) => entry !== "" && !nextKeys.has(entry));
  if (dropped) {
    channel.reconnectAtOnce = true;
    channel.socket.close();
    return;
  }
  const heldKeys = new Set(held);
  subscribe(
    channel,
    channel.socket,
    next.filter((scope) => !heldKeys.has(`${scope.type}:${scope.id}`)),
  );
  channel.subscribed = subscribed;
}

function channelFor(socketUrl: string): Channel {
  const existing = channels.get(socketUrl);
  if (existing !== undefined) return existing;
  const channel: Channel = {
    everLive: false,
    listeners: new Set(),
    online: () => {},
    queued: false,
    reconnectAtOnce: false,
    retries: 0,
    rejected: new Set(),
    requests: new Map(),
    socket: null,
    socketUrl,
    state: "idle",
    subscribed: "",
    greeted: false,
    timer: null,
  };
  channel.online = () => {
    if (channel.socket !== null) return;
    if (channel.timer !== null) {
      globalThis.clearTimeout(channel.timer);
      channel.timer = null;
    }
    channel.retries = 0;
    connect(channel);
  };
  globalThis.addEventListener("online", channel.online);
  channels.set(socketUrl, channel);
  return channel;
}

export function retry(channel: Channel) {
  if (channel.timer !== null) {
    globalThis.clearTimeout(channel.timer);
    channel.timer = null;
  }
  channel.rejected.clear();
  channel.retries = 0;
  const socket = channel.socket;
  channel.socket = null;
  channel.reconnectAtOnce = true;
  socket?.close();
  if (socket === null) connect(channel);
}

export function joinChannel(socketUrl: string, listener: LiveListener) {
  const channel = channelFor(socketUrl);
  channel.listeners.add(listener);
  reconcile(channel);
  return {
    channel,
    state: listenerState(channel, listener),
    leave: () => {
      channel.listeners.delete(listener);
      reconcile(channel);
    },
  };
}
