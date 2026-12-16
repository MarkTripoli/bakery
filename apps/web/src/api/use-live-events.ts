import { useCallback, useEffect, useRef, useState } from "react";
import {
  type Channel,
  joinChannel,
  type LiveListener,
  type LiveScope,
  type LiveState,
  retry,
  scopeKey,
} from "./live-channel.ts";

export type { LiveScope, LiveState };
import { useBakeryApi } from "./context.tsx";
import { useProtectedScope } from "../app/query-scope-context.tsx";

export function useLiveEvents(
  scopes: readonly LiveScope[],
  onActivity: () => void,
): LiveState {
  return useLiveConnection(scopes, onActivity).state;
}

export function useLiveConnection(
  scopes: readonly LiveScope[],
  onActivity: () => void,
): Readonly<{ state: LiveState; reconnect: () => void }> {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const organizationId = scope.organizationId;
  const key = scopeKey(scopes);
  const [state, setState] = useState<LiveState>("idle");
  const activity = useRef(onActivity);
  activity.current = onActivity;
  const joined = useRef<Channel | null>(null);

  useEffect(() => {
    if (organizationId === null || key === "") {
      setState("idle");
      return;
    }
    const listener: LiveListener = {
      onActivity: () => activity.current(),
      onState: setState,
      scopes: key.split(",").map((entry) => {
        const [type, id] = entry.split(":");
        return { type, id } as LiveScope;
      }),
    };
    const joining = joinChannel(api.output.socketUrl(organizationId), listener);
    joined.current = joining.channel;
    setState(joining.state);
    return () => {
      joined.current = null;
      joining.leave();
    };
  }, [api, key, organizationId]);

  const reconnect = useCallback(() => {
    const channel = joined.current;
    if (channel !== null) retry(channel);
  }, []);

  return { reconnect, state };
}
