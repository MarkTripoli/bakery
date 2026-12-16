import { FilmIcon } from "lucide-react";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";

export function MediaPoster() {
  return (
    <Avatar
      aria-hidden="true"
      data-ui-component="mediaPoster"
      className="size-12 rounded-md after:rounded-md"
    >
      <AvatarFallback className="rounded-md bg-muted text-muted-foreground">
        <FilmIcon className="size-6" />
      </AvatarFallback>
    </Avatar>
  );
}
