import { Avatar, AvatarFallback } from "@/components/ui/avatar";

function initials(name: string) {
  const words = name.trim().split(/\s+/).filter((word) => word !== "");
  const letters = words.length > 1
    ? [words[0], words[words.length - 1]]
    : words;
  return letters.map((word) => Array.from(word)[0] ?? "").join("")
    .toUpperCase();
}

export function PersonIdentity({ name }: Readonly<{ name: string }>) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <Avatar size="sm" aria-hidden="true">
        <AvatarFallback className="whitespace-nowrap">
          {initials(name)}
        </AvatarFallback>
      </Avatar>
      <span
        className="line-clamp-2 min-w-0 font-medium break-words"
        title={name}
      >
        {name}
      </span>
    </span>
  );
}
