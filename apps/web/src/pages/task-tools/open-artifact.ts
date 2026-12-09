import { createContext, useContext } from "react";

export const OpenArtifactInPanel = createContext<
  ((artifactId: string) => void) | null
>(null);

export function useOpenArtifactInPanel() {
  return useContext(OpenArtifactInPanel);
}
