import { type ReactNode, useId } from "react";
import * as UI from "@bakery/ui";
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
      <UI.Text variant="muted">
        {t("tasks.composer.media.missingTool", { count: missingToolCount })}
      </UI.Text>
    )
    : null;
  if (connections.length === 0) {
    const line = t("tasks.composer.media.none", {
      tools: mediaToolList(locale, choice.tools),
    });
    return (
      <UI.Stack gap="tight">
        <UI.InlineNotice tone={error ? "error" : "warning"}>
          {line} {admin
            ? (
              <RouterLink to="/settings/organization/integrations">
                {t("tasks.composer.media.add")}
              </RouterLink>
            )
            : null}
        </UI.InlineNotice>
        {missing}
      </UI.Stack>
    );
  }
  if (connections.length === 1) {
    return (
      <UI.Stack gap="tight">
        <UI.Text variant="muted">
          {t("tasks.composer.media.only", {
            connection: connections[0]!.name,
          })}
        </UI.Text>
        {error
          ? (
            <UI.Text role="alert" variant="error">
              {error}
            </UI.Text>
          )
          : null}
      </UI.Stack>
    );
  }
  return (
    <UI.Stack gap="tight">
      <UI.Combobox
        appearance="field"
        aria-describedby={hintId}
        disabled={disabled}
        error={error || undefined}
        label={t("tasks.composer.media.label")}
        onChange={(event) => onChoose(event.target.value)}
        options={[
          ...(chosenId === ""
            ? [{
              disabled: true,
              label: t("tasks.composer.media.placeholder"),
              value: "",
            }]
            : []),
          ...connections.map((connection) => ({
            label: connection.name,
            value: connection.id,
          })),
        ]}
        required
        value={chosenId}
      />
      <UI.Text id={hintId} variant="hint">
        {t("tasks.composer.media.help")}
      </UI.Text>
      {missing}
    </UI.Stack>
  );
}
