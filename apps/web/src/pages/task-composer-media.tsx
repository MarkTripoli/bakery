import { type ReactNode, useId } from "react";
import { Label } from "@/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Notice } from "./task-conversation/Notice.tsx";
import type { ApiFailure } from "../api/client.ts";
import { RouterLink } from "../app/router-link.tsx";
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
  const hintId = useId();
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
        <Notice tone={error ? "error" : "warning"}>
          {line} {admin
            ? (
              <RouterLink to="/settings/organization/integrations">
                {t("tasks.composer.media.add")}
              </RouterLink>
            )
            : null}
        </Notice>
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
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )
          : null}
      </div>
    );
  }
  const selectId = `${hintId}-select`;
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={selectId}>{t("tasks.composer.media.label")}</Label>
        <NativeSelect
          id={selectId}
          aria-describedby={hintId}
          aria-invalid={error ? true : undefined}
          disabled={disabled}
          onChange={(event) => onChoose(event.target.value)}
          required
          value={chosenId}
        >
          {chosenId === ""
            ? (
              <NativeSelectOption value="" disabled>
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
        {error
          ? <p role="alert" className="text-sm text-destructive">{error}</p>
          : null}
      </div>
      <p id={hintId} className="text-xs text-muted-foreground">
        {t("tasks.composer.media.help")}
      </p>
      {missing}
    </div>
  );
}
