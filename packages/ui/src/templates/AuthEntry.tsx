import type { ReactNode } from "react";
import { LogoMark } from "../atoms/LogoMark.tsx";
import { Panel } from "../molecules/Panel.tsx";
import "../navigation.css";

export type AuthEntryProps = {
  status?: ReactNode;
  themeToggle?: ReactNode;
  context?: ReactNode;
  children: ReactNode;
};

export function AuthEntry(
  { children, context, status, themeToggle }: AuthEntryProps,
) {
  return (
    <div
      className="ui-auth-entry"
      data-state="default"
      data-ui-component="authEntry"
      data-variant={context ? "context" : "brand"}
    >
      <header className="ui-auth-entry__header">
        {themeToggle
          ? <div className="ui-auth-entry__theme">{themeToggle}</div>
          : null}
      </header>
      <main className="ui-auth-entry__column">
        <span className="ui-auth-entry__brand">
          <LogoMark variant="rail" />
          <span aria-hidden="true">Bakery</span>
        </span>
        <Panel>
          {context
            ? <aside className="ui-auth-entry__context">{context}</aside>
            : null}
          <div className="ui-auth-entry__status" role="status">
            {status}
          </div>
          {children}
        </Panel>
      </main>
    </div>
  );
}
