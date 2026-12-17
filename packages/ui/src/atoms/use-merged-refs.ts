import { type Ref, type RefCallback, useCallback } from "react";

function assignRef<Element>(
  ref: Ref<Element> | undefined,
  element: Element,
): () => void {
  if (typeof ref === "function") {
    const cleanup = ref(element);
    return typeof cleanup === "function" ? cleanup : () => {
      ref(null);
    };
  }
  if (ref) {
    ref.current = element;
    return () => {
      ref.current = null;
    };
  }
  return () => {};
}

export function useMergedRefs<Element>(
  own: Ref<Element>,
  caller: Ref<Element> | undefined,
): RefCallback<Element> {
  return useCallback((element: Element) => {
    const releaseOwn = assignRef(own, element);
    const releaseCaller = assignRef(caller, element);
    return () => {
      releaseOwn();
      releaseCaller();
    };
  }, [own, caller]);
}
