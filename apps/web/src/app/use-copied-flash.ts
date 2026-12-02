import { useEffect, useState } from "react";

const COPIED_MS = 2_000;

export function useCopiedFlash() {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = globalThis.setTimeout(() => setCopied(false), COPIED_MS);
    return () => globalThis.clearTimeout(timer);
  }, [copied]);
  return [copied, setCopied] as const;
}
