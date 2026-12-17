import { type ReactNode, useId, useState } from "react";
import { CircleHelpIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

export function HelpTip(
  { label, children }: Readonly<{ label: string; children: ReactNode }>,
) {
  const descriptionId = useId();
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-describedby={open ? undefined : descriptionId}
          aria-label={label}
          className="-my-1 text-muted-foreground pointer-coarse:-my-3 pointer-coarse:size-11"
        >
          <CircleHelpIcon aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      {open ? null : <span hidden id={descriptionId}>{children}</span>}
      <PopoverContent className="flex flex-col gap-1 text-sm">
        <p className="font-medium">{label}</p>
        <div className="text-muted-foreground">{children}</div>
      </PopoverContent>
    </Popover>
  );
}
