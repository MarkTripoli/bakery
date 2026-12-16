import { useEffect, useRef } from "react";
import type { PromptChip } from "@/components/new-task/composer-types";
import type { Translator } from "@bakery/i18n";
import { useBakeryApi } from "../../api/context.tsx";
import type { ResolvedReference } from "../../api/client.ts";
import { answeredChip, lookupBatches } from "./link-chips.ts";

export function useLinkLookup(
  { chips, onChips, organizationId, t }: {
    chips: readonly PromptChip[];
    onChips: (
      update: (now: readonly PromptChip[]) => readonly PromptChip[],
    ) => void;
    organizationId: string | null;
    t: Translator;
  },
): void {
  const api = useBakeryApi();
  const asked = useRef(new Set<string>());
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (organizationId === null) return;
    for (const urls of lookupBatches(chips)) {
      const fresh = urls.filter((url) => !asked.current.has(url));
      if (fresh.length === 0) continue;
      fresh.forEach((url) => asked.current.add(url));
      void api.resolveReferences({ organizationId, urls: fresh }).then(
        (result) => {
          fresh.forEach((url) => asked.current.delete(url));
          if (!alive.current) return;
          const answers = new Map<string, ResolvedReference | null>(
            fresh.map((url) => [url, null]),
          );
          if (result.ok) {
            for (const item of result.data.items) answers.set(item.url, item);
          }
          onChips((now) =>
            now.map((chip) =>
              chip.state === "looking" && chip.source !== undefined &&
                answers.has(chip.source)
                ? answeredChip(chip, answers.get(chip.source) ?? null, t)
                : chip
            )
          );
        },
      );
    }
  }, [api, chips, onChips, organizationId, t]);
}
