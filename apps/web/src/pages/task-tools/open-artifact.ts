import { createContext, useContext } from "react";

export const OpenArtifactInPanel = createContext<
  ((artifactId: string, versionId?: string) => void) | null
>(null);

export const OpenArtifactsInPanel = createContext<(() => void) | null>(null);

export function useOpenArtifactInPanel() {
  return useContext(OpenArtifactInPanel);
}

export function useOpenArtifactsInPanel() {
  return useContext(OpenArtifactsInPanel);
}
