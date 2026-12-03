import { createContext, useContext } from "react";

export const fieldErrorId = createContext<string | undefined>(undefined);

export function useDescribedBy(
  describedBy: string | undefined,
): string | undefined {
  const errorId = useContext(fieldErrorId);
  return [describedBy, errorId].filter(Boolean).join(" ") || undefined;
}
