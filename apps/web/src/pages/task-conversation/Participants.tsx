import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import type { Person } from "./model.ts";

export type ParticipantsProps = Readonly<{
  people: readonly Person[];
}>;

function initials(name: string) {
  const letters = name.trim().split(/\s+/).slice(0, 2).map((word) =>
    word.charAt(0)
  ).join("").toUpperCase();
  return letters === "" ? "?" : letters;
}

export function Participants({ people }: ParticipantsProps) {
  const { translate: t } = useI18n();
  if (people.length === 0) return null;
  return (
    <div
      role="list"
      aria-label={t("tasks.conversation.participants.label")}
      data-ui-region="participants"
      className="flex items-center -space-x-1.5"
    >
      {people.map((person) => {
        const name = person.you && !person.named
          ? t("tasks.conversation.author.you")
          : person.you
          ? t("tasks.conversation.participants.you", { name: person.name })
          : person.name;
        return (
          <div
            key={person.id}
            role="listitem"
            title={name}
            data-participant-id={person.id}
            className="flex"
          >
            <Avatar
              size="sm"
              role="img"
              aria-label={person.name}
              data-you={person.you ? "true" : undefined}
              className="ring-2 ring-background"
            >
              <AvatarFallback aria-hidden="true" className="text-foreground">
                {initials(person.name)}
              </AvatarFallback>
            </Avatar>
            <span className="sr-only">{name}</span>
          </div>
        );
      })}
    </div>
  );
}
