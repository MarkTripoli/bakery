import { PlugIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/list-state";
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
    <div data-slot="github-not-connected" data-state="empty" {...rest}>
      <EmptyState
        action={isAdmin
          ? (
            <Button
              className="pointer-coarse:h-11"
              onClick={onConnect}
              type="button"
            >
              {translate("issues.notConnected.connect")}
            </Button>
          )
          : (
            <p
              className="max-w-88 text-sm text-subtle"
              data-testid="github-not-connected-ask-admin"
            >
              {translate("issues.notConnected.askAdmin")}
            </p>
          )}
        body={translate("issues.notConnected.description")}
        icon={<PlugIcon />}
        title={translate("issues.notConnected.title")}
      />
    </div>
  );
}
