import { type ComponentProps, useState } from "react";
import { EyeIcon, EyeOffIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

export type RevealLabels = Readonly<{ show: string; hide: string }>;

export function SecretInput(
  {
    id,
    revealLabels,
    invalid = false,
    disabled,
    onValueChange,
    onChange,
    className,
    ...props
  }:
    & Omit<ComponentProps<typeof Input>, "type" | "id">
    & Readonly<{
      id: string;
      revealLabels: RevealLabels;
      invalid?: boolean;
      onValueChange?: (value: string) => void;
    }>,
) {
  const [revealed, setRevealed] = useState(false);
  return (
    <div
      className={cn("relative flex min-w-0 flex-1 items-center", className)}
      data-slot="secret-input"
      data-state={invalid ? "invalid" : revealed ? "revealed" : "default"}
    >
      <Input
        {...props}
        aria-invalid={invalid || props["aria-invalid"] || undefined}
        className="pr-11 pointer-coarse:h-11"
        disabled={disabled}
        id={id}
        onChange={(event) => {
          onChange?.(event);
          onValueChange?.(event.target.value);
        }}
        type={revealed ? "text" : "password"}
      />
      <Button
        aria-controls={id}
        aria-label={revealed ? revealLabels.hide : revealLabels.show}
        aria-pressed={revealed}
        className="absolute right-1 text-muted-foreground pointer-coarse:size-11"
        disabled={disabled}
        onClick={() => setRevealed((current) => !current)}
        size="icon-sm"
        type="button"
        variant="ghost"
      >
        {revealed
          ? <EyeOffIcon aria-hidden="true" />
          : <EyeIcon aria-hidden="true" />}
      </Button>
    </div>
  );
}
