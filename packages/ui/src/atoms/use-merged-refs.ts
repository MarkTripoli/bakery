import { type Ref, type RefCallback, useCallback } from "react";

function assignRef<Element>(
  ref: Ref<Element> | undefined,
  element: Element | null,
) {
  if (typeof ref === "function") ref(element);
  else if (ref) ref.current = element;
}

export function useMergedRefs<Element>(
  own: Ref<Element>,
  caller: Ref<Element> | undefined,
): RefCallback<Element> {
  return useCallback((element: Element | null) => {
    assignRef(own, element);
    assignRef(caller, element);
  }, [own, caller]);
}
