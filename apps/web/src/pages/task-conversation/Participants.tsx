import * as UI from "@bakery/ui";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import type { Person } from "./model.ts";

export type ParticipantsProps = Readonly<{
  people: readonly Person[];
}>;

export function Participants({ people }: ParticipantsProps) {
  const { translate: t } = useI18n();
  if (people.length === 0) return null;
  return (
    <UI.Inline
      gap="compact"
      role="list"
      aria-label={t("tasks.conversation.participants.label")}
      data-ui-region="participants"
    >
      {people.map((person) => {
        const name = person.you && !person.named
          ? t("tasks.conversation.author.you")
          : person.you
          ? t("tasks.conversation.participants.you", { name: person.name })
          : person.name;
        return (
          <UI.Inline
            gap="compact"
            key={person.id}
            role="listitem"
            title={name}
            data-participant-id={person.id}
          >
            <UI.Avatar
              alt={person.name}
              size="small"
              data-you={person.you ? "true" : undefined}
            />
            <UI.VisuallyHidden>{name}</UI.VisuallyHidden>
          </UI.Inline>
        );
      })}
    </UI.Inline>
  );
}
