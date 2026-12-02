import { createContext, useContext } from "react";

export const FieldErrorContext = createContext<string | undefined>(undefined);

export function useDescribedBy(
  describedBy: string | undefined,
): string | undefined {
  const errorId = useContext(FieldErrorContext);
  return [describedBy, errorId].filter(Boolean).join(" ") || undefined;
}
