import { type ReactNode, useId } from "react";
import { CircleAlertIcon } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { FormField } from "@/components/form-field";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { cn } from "@/lib/utils";
import type { ApiFailure } from "../api/client.ts";
import { InlineRouterLink } from "../app/router-link.tsx";
import type { Translator } from "@bakery/i18n";

export type MediaChoice = Readonly<{
  connections: readonly Readonly<{ id: string; name: string }>[];
  missingToolCount: number;
  tools: readonly string[];
}>;

export const MEDIA_SETUP_REASONS: readonly string[] = [
  "media_connection_missing",
  "media_connection_ambiguous",
];

export function mediaToolList(locale: string, tools: readonly string[]) {
  return new Intl.ListFormat(locale, { type: "conjunction" }).format(tools);
}

export function mediaRefusal(failure: ApiFailure): readonly string[] | null {
  if (failure.kind !== "problem") return null;
  const reason = failure.problem.reason ?? "";
  if (!reason.startsWith("media_connection_")) return null;
  return (failure.problem.issues ?? []).flatMap((issue) => {
    const parts = issue.path.split(/[./]/).filter((part) => part !== "");
    return parts[0] === "mediaTools" && parts[1] !== undefined
      ? [parts[1]]
      : [];
  });
}

export function MediaConnectionField(
  {
    admin,
    choice,
    chosenId,
    disabled,
    error,
    locale,
    onChoose,
    t,
  }: {
    admin: boolean;
    choice: MediaChoice;
    chosenId: string;
    disabled: boolean;
    error: ReactNode;
    locale: string;
    onChoose: (id: string) => void;
    t: Translator;
  },
) {
  const fieldId = useId();
  const { connections, missingToolCount } = choice;
  const missing = missingToolCount > 0
    ? (
      <p className="text-sm text-muted-foreground">
        {t("tasks.composer.media.missingTool", { count: missingToolCount })}
      </p>
    )
    : null;
  if (connections.length === 0) {
    const line = t("tasks.composer.media.none", {
      tools: mediaToolList(locale, choice.tools),
    });
    return (
      <div className="flex flex-col gap-1">
        <Alert
          className={cn(
            error
              ? "border-destructive/40 text-destructive"
              : "border-warning/40 text-warning",
          )}
          data-tone={error ? "error" : "warning"}
        >
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription className="text-current">
            <span>
              {line} {admin
                ? (
                  <InlineRouterLink to="/settings/organization/integrations">
                    {t("tasks.composer.media.add")}
                  </InlineRouterLink>
                )
                : null}
            </span>
          </AlertDescription>
        </Alert>
        {missing}
      </div>
    );
  }
  if (connections.length === 1) {
    return (
      <div className="flex flex-col gap-1">
        <p className="text-sm text-muted-foreground">
          {t("tasks.composer.media.only", {
            connection: connections[0]!.name,
          })}
        </p>
        {error
          ? (
            <p className="text-xs text-destructive" role="alert">
              {error}
            </p>
          )
          : null}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1">
      <FormField
        error={error || undefined}
        hint={t("tasks.composer.media.help")}
        htmlFor={fieldId}
        label={t("tasks.composer.media.label")}
        required
      >
        <NativeSelect
          aria-describedby={error ? `${fieldId}-error` : `${fieldId}-hint`}
          aria-invalid={error ? true : undefined}
          className="w-full"
          disabled={disabled}
          id={fieldId}
          onChange={(event) => onChoose(event.target.value)}
          required
          value={chosenId}
        >
          {chosenId === ""
            ? (
              <NativeSelectOption disabled value="">
                {t("tasks.composer.media.placeholder")}
              </NativeSelectOption>
            )
            : null}
          {connections.map((connection) => (
            <NativeSelectOption key={connection.id} value={connection.id}>
              {connection.name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </FormField>
      {missing}
    </div>
  );
}
