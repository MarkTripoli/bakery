import {
  cloneElement,
  createContext,
  type ReactElement,
  type ReactNode,
  type Ref,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { createPortal } from "react-dom";

export type RunDockPlace =
  | "status"
  | "actions"
  | "startFields"
  | "live"
  | "panel"
  | "checks"
  | "related";

type Targets = Readonly<Record<RunDockPlace, HTMLElement | null>>;

type RunDock = Readonly<{
  targets: Targets;
  setTarget: (place: RunDockPlace, element: HTMLElement | null) => void;
  starting: boolean;
  setStarting: (starting: boolean) => void;
  startOffered: boolean;
  offerStart: (offered: boolean) => void;
  arrivedToReply: boolean;
  openPanel: () => void;
  openStart: () => void;
}>;

const NO_TARGETS: Targets = {
  status: null,
  actions: null,
  startFields: null,
  live: null,
  panel: null,
  checks: null,
  related: null,
};

export const RUN_START_HEADING_ID = "task-run-start";

const RunDockContext = createContext<RunDock | null>(null);

export function RunDockProvider(
  { arrivedToReply = false, children, onOpenPanel, onOpenStart }: Readonly<{
    arrivedToReply?: boolean;
    children: ReactNode;
    onOpenPanel: () => void;
    onOpenStart?: () => void;
  }>,
) {
  const [replying, setReplying] = useState(arrivedToReply);
  if (arrivedToReply && !replying) setReplying(true);
  const [targets, setTargets] = useState<Targets>(NO_TARGETS);
  const [starting, setStarting] = useState(false);
  const [offers, setOffers] = useState(0);
  const setTarget = useCallback(
    (place: RunDockPlace, element: HTMLElement | null) =>
      setTargets((current) =>
        current[place] === element ? current : { ...current, [place]: element }
      ),
    [],
  );
  const offerStart = useCallback(
    (offered: boolean) =>
      setOffers((count) => Math.max(0, count + (offered ? 1 : -1))),
    [],
  );
  const openStart = useCallback(() => {
    setStarting(true);
    onOpenStart?.();
  }, [onOpenStart]);
  const dock = useMemo<RunDock>(
    () => ({
      targets,
      setTarget,
      starting,
      setStarting,
      startOffered: offers > 0,
      offerStart,
      arrivedToReply: replying,
      openPanel: onOpenPanel,
      openStart,
    }),
    [
      targets,
      setTarget,
      starting,
      offers,
      offerStart,
      replying,
      onOpenPanel,
      openStart,
    ],
  );
  return (
    <RunDockContext.Provider value={dock}>{children}</RunDockContext.Provider>
  );
}

export function useRunDock(): RunDock | null {
  return useContext(RunDockContext);
}

export function RunDockOutlet(
  { place, children }: Readonly<{
    place: RunDockPlace;
    children: ReactElement<
      { ref?: Ref<HTMLDivElement>; "data-run-dock"?: RunDockPlace }
    >;
  }>,
) {
  return cloneElement(children, useRunDockOutlet(place));
}

export function useRunDockOutlet(place: RunDockPlace) {
  const dock = useContext(RunDockContext);
  const setTarget = dock?.setTarget;
  const ref = useCallback(
    (element: HTMLDivElement | null) => setTarget?.(place, element),
    [place, setTarget],
  );
  return { ref, "data-run-dock": place } as const;
}

export function InRunDock(
  { place, children, fallback = "inline" }: Readonly<{
    place: RunDockPlace;
    children: ReactNode;
    fallback?: "inline" | "nothing" | "hidden";
  }>,
) {
  const dock = useContext(RunDockContext);
  if (dock === null) return fallback === "inline" ? <>{children}</> : null;
  const target = dock.targets[place];
  if (target !== null) return createPortal(children, target);
  return fallback === "hidden" ? <div hidden>{children}</div> : null;
}

export function useOfferStartRun(offered: boolean) {
  const dock = useContext(RunDockContext);
  const offerStart = dock?.offerStart;
  useEffect(() => {
    if (!offered || offerStart === undefined) return;
    offerStart(true);
    return () => offerStart(false);
  }, [offered, offerStart]);
}
