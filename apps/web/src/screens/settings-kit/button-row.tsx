import type { ReactNode } from "react";

export function ButtonRow({ children }: Readonly<{ children: ReactNode }>) {
  return <div className="flex flex-wrap items-center gap-2">{children}</div>;
}
