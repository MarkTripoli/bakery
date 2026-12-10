import type { JSX } from "react";
import { SetupScreen } from "../../screens/SetupScreen.tsx";

export const setupSpecimens: Readonly<Record<string, () => JSX.Element>> = {
  loading: () => (
    <SetupScreen
      onBackToSignIn={() => {}}
      onContinue={() => {}}
      onRetry={() => {}}
      state="probing"
    />
  ),
  default: () => (
    <SetupScreen
      onBackToSignIn={() => {}}
      onContinue={() => {}}
      onRetry={() => {}}
      state="default"
    />
  ),
  ready: () => (
    <SetupScreen
      onBackToSignIn={() => {}}
      onContinue={() => {}}
      onRetry={() => {}}
      state="ready"
    />
  ),
  unavailable: () => (
    <SetupScreen
      onBackToSignIn={() => {}}
      onContinue={() => {}}
      onRetry={() => {}}
      state="unavailable"
    />
  ),
};
