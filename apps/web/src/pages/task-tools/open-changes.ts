import { createContext, useContext } from "react";

export const OpenChangesInPanel = createContext<(() => void) | null>(null);

export function useOpenChangesInPanel() {
  return useContext(OpenChangesInPanel);
}
