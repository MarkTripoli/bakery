import { Badge } from "@/components/ui/badge";
import { NothingHereState } from "@/components/states";
import { useI18n } from "../i18n/I18nProvider.tsx";

export function OrganizationFixture() {
  const { translate } = useI18n();
  return (
    <div data-testid="synthetic-fixture" className="flex flex-col gap-6">
      <Badge variant="secondary" className="self-start">
        {translate("shell.states.fixtureLabel")}
      </Badge>
      <h1
        tabIndex={-1}
        className="m-0 text-2xl font-semibold tracking-tight text-foreground"
      >
        {translate("shell.states.organizationTitle")}
      </h1>
      <NothingHereState
        description={translate("shell.states.emptyDescription")}
        title={translate("shell.states.emptyTitle")}
      />
    </div>
  );
}
