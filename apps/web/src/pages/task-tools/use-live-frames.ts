import { useEffect, useRef, useState } from "react";
import { screenshotUrlOf } from "./task-simulator-state.ts";

const FRAME_GAP_MILLISECONDS = 150;
const FRAME_DEADLINE_MILLISECONDS = 2000;

function tabIsVisible(): boolean {
  return globalThis.document.visibilityState === "visible";
}

function useTabVisible(): boolean {
  const [visible, setVisible] = useState(tabIsVisible);
  useEffect(() => {
    const change = () => setVisible(tabIsVisible());
    globalThis.document.addEventListener("visibilitychange", change);
    return () => {
      globalThis.document.removeEventListener("visibilitychange", change);
    };
  }, []);
  return visible;
}

export type LiveFrames = {
  readonly src: string | null;
  readonly shownAt: Date | null;
  readonly stalled: boolean;
  readonly onLoad: () => void;
  readonly onError: () => void;
  readonly restart: () => void;
};

export function useLiveFrames(
  previewUrl: string | null,
  running: boolean,
): LiveFrames {
  const visible = useTabVisible();
  const [frame, setFrame] = useState(0);
  const [shownAt, setShownAt] = useState<Date | null>(null);
  const [stalled, setStalled] = useState(false);
  const next = useRef<ReturnType<typeof setTimeout> | null>(null);
  const live = previewUrl !== null && running && visible;
  const advance = () => setFrame((current) => current + 1);

  useEffect(() => {
    if (!live) return;
    const deadline = setTimeout(() => {
      setStalled(true);
      advance();
    }, FRAME_DEADLINE_MILLISECONDS);
    return () => clearTimeout(deadline);
  }, [live, frame, shownAt]);

  const hasShown = useRef(false);
  useEffect(() => {
    hasShown.current = shownAt !== null;
  }, [shownAt]);
  useEffect(() => {
    if (live && hasShown.current) advance();
  }, [live]);

  useEffect(() => () => {
    if (next.current !== null) clearTimeout(next.current);
  }, []);

  const onLoad = () => {
    setStalled(false);
    setShownAt(new Date());
    if (next.current !== null) clearTimeout(next.current);
    next.current = setTimeout(advance, FRAME_GAP_MILLISECONDS);
  };
  const onError = () => {
    if (next.current !== null) clearTimeout(next.current);
  };
  const restart = () => {
    setStalled(false);
    advance();
  };
  return {
    src: previewUrl === null ? null : screenshotUrlOf(previewUrl, frame),
    shownAt,
    stalled,
    onLoad,
    onError,
    restart,
  };
}
