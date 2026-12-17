import { useState } from "react";
import { cn } from "@/lib/utils";

export function initialsOf(name: string): string {
  return name.split(/\s+/).map((word) => word[0] ?? "").join("").slice(0, 2)
    .toUpperCase();
}

export function PersonAvatar(
  { name, src, size = "default", decorative = false }: Readonly<{
    name: string;
    src?: string;
    size?: "default" | "large";
    decorative?: boolean;
  }>,
) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const showImage = src !== undefined && src !== failedSrc;
  return (
    <span
      {...(decorative
        ? { "aria-hidden": true }
        : { "aria-label": name, role: "img" })}
      className={cn(
        "flex shrink-0 items-center justify-center overflow-hidden rounded-full border bg-muted font-medium text-muted-foreground",
        size === "large" ? "size-14 text-lg" : "size-10 text-sm",
      )}
      data-slot="person-avatar"
      data-state={showImage ? "default" : "fallback"}
    >
      {showImage
        ? (
          <img
            alt=""
            className="size-full object-cover"
            onError={() => setFailedSrc(src)}
            src={src}
          />
        )
        : initialsOf(name)}
    </span>
  );
}

export function PersonIdentity(
  { name, detail }: Readonly<{ name: string; detail: string }>,
) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      <PersonAvatar decorative name={name} />
      <div className="flex min-w-0 flex-col">
        <span className="text-sm font-medium break-words">{name}</span>
        <span className="text-sm break-all text-muted-foreground">
          {detail}
        </span>
      </div>
    </div>
  );
}
