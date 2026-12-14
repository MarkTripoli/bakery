import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { formatList } from "@bakery/i18n";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import type { Person } from "./model.ts";

export type ParticipantsProps = Readonly<{
  people: readonly Person[];
  limit?: number;
}>;

function initials(name: string) {
  const letters = name.trim().split(/\s+/).slice(0, 2).map((word) =>
    word.charAt(0)
  ).join("").toUpperCase();
  return letters === "" ? "?" : letters;
}

export function Participants({ people, limit }: ParticipantsProps) {
  const { translate: t, locale } = useI18n();
  if (people.length === 0) return null;
  const shown = limit === undefined || people.length <= limit
    ? people
    : people.slice(0, limit - 1);
  const rest = people.slice(shown.length);
  const restNames = formatList(rest.map((person) => person.name), locale);
  return (
    <div
      role="list"
      aria-label={t("tasks.conversation.participants.label")}
      data-ui-region="participants"
      className="flex shrink-0 items-center -space-x-0.5"
    >
      {shown.map((person) => {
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
      {rest.length === 0 ? null : (
        <div
          role="listitem"
          title={restNames}
          data-participants-more={rest.length}
          className="flex"
        >
          <span
            aria-hidden="true"
            className="relative flex h-6 min-w-6 shrink-0 items-center justify-center rounded-full bg-muted px-1 text-xs text-foreground tabular-nums ring-2 ring-background"
          >
            {t("tasks.conversation.participants.more", { count: rest.length })}
          </span>
          <span className="sr-only">{restNames}</span>
        </div>
      )}
    </div>
  );
}
