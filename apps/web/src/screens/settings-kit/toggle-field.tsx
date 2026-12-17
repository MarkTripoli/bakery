import type { ReactNode } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";

export function SwitchField(
  { checked, disabled, pending = false, onCheckedChange, children }: Readonly<{
    checked: boolean;
    disabled?: boolean;
    pending?: boolean;
    onCheckedChange: (checked: boolean) => void;
    children: ReactNode;
  }>,
) {
  return (
    <label className="inline-flex items-center gap-2 text-sm text-foreground">
      <Switch
        aria-busy={pending || undefined}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
      />
      {children}
    </label>
  );
}

export function CheckboxField(
  { checked, disabled, onCheckedChange, children }: Readonly<{
    checked: boolean;
    disabled?: boolean;
    onCheckedChange: (checked: boolean) => void;
    children: ReactNode;
  }>,
) {
  return (
    <label className="inline-flex items-center gap-2 text-sm font-medium text-foreground has-disabled:opacity-60">
      <Checkbox
        checked={checked}
        disabled={disabled}
        onCheckedChange={(next) => onCheckedChange(next === true)}
      />
      {children}
    </label>
  );
}
