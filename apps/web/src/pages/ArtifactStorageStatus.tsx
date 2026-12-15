import { useQuery } from "@tanstack/react-query";
import { CapacityBanner } from "@bakery/ui";
import { Button } from "@/components/ui/button";
import { ArtifactNotice } from "./ArtifactPublish.tsx";
import { useBakeryApi } from "../api/context.tsx";
import {
  artifactStorageQueryOptions,
  effectiveAccessQueryOptions,
} from "../api/query.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";

export function ArtifactStorageStatus() {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate: t } = useI18n();
  const access = useQuery({
    ...effectiveAccessQueryOptions(api, scope),
    enabled: scope.organizationId !== null,
  });
  const admin = !access.isError && access.data?.role === "admin";
  const storage = useQuery({
    ...artifactStorageQueryOptions(api, scope),
    enabled: scope.organizationId !== null && admin,
  });
  if (!admin) return null;
  if (storage.isError) {
    return (
      <ArtifactNotice
        action={
          <Button onClick={() => void storage.refetch()} variant="outline">
            {t("artifact.storage.retry")}
          </Button>
        }
        tone="error"
      >
        {t("artifact.storage.error")}
      </ArtifactNotice>
    );
  }
  if (!storage.data) return null;
  const state = storage.data.state;
  switch (state) {
    case "normal":
    case "unmonitored":
      return null;
    case "warning":
    case "paused":
    case "unavailable":
      return (
        <ArtifactStorageView
          state={state === "warning" ? "warning" : "paused"}
          title={t(`artifact.storage.${state}.title`)}
          description={t(`artifact.storage.${state}.description`)}
          usage={t("artifact.storage.usage", {
            retained: storage.data.retainedBytes,
            pinned: storage.data.pinnedBytes,
          })}
          action={{
            label: t("artifact.storage.retry"),
            onClick: () => void storage.refetch(),
          }}
        />
      );
    default: {
      const unreachable: never = state;
      return unreachable;
    }
  }
}

export function ArtifactStorageView(
  { state, title, description, usage, action }: {
    readonly state: "warning" | "paused";
    readonly title: string;
    readonly description: string;
    readonly usage?: string;
    readonly action: { readonly label: string; readonly onClick: () => void };
  },
) {
  const button = (
    <Button variant="outline" onClick={action.onClick}>
      {action.label}
    </Button>
  );
  return (
    <CapacityBanner
      state={state}
      title={title}
      description={description}
      actions={usage
        ? (
          <div className="flex flex-col gap-2">
            <p className="text-xs text-foreground/70">{usage}</p>
            {button}
          </div>
        )
        : button}
    />
  );
}
