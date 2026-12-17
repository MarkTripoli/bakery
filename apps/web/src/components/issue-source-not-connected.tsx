import { PlugIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
} from "@/components/ui/empty";
import { useI18n } from "../i18n/I18nProvider.tsx";

export function IssueSourceNotConnectedState(
  { isAdmin, onConnect, ...rest }: Readonly<{
    isAdmin: boolean;
    onConnect: () => void;
    "data-testid"?: string;
  }>,
) {
  const { translate } = useI18n();
  return (
    <Empty
      data-state="empty"
      data-slot="github-not-connected"
      className="gap-4 rounded-lg border p-8 font-sans text-foreground md:p-8"
      {...rest}
    >
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <PlugIcon aria-hidden="true" />
        </EmptyMedia>
        <h2 className="text-lg font-medium tracking-tight text-foreground">
          {translate("issues.notConnected.title")}
        </h2>
        <EmptyDescription>
          {translate("issues.notConnected.description")}
        </EmptyDescription>
        {isAdmin
          ? null
          : (
            <EmptyDescription data-testid="github-not-connected-ask-admin">
              {translate("issues.notConnected.askAdmin")}
            </EmptyDescription>
          )}
      </EmptyHeader>
      {isAdmin
        ? (
          <EmptyContent>
            <Button
              type="button"
              className="pointer-coarse:h-11"
              onClick={onConnect}
            >
              {translate("issues.notConnected.connect")}
            </Button>
          </EmptyContent>
        )
        : null}
    </Empty>
  );
}
