import { createContext } from "react";

export const ToastRegionContext = createContext<HTMLElement | null | undefined>(
  undefined,
);
