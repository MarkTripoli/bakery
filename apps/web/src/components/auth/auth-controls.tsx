import {
  type ComponentProps,
  type MouseEventHandler,
  type ReactNode,
  useState,
} from "react";
import { EyeIcon, EyeOffIcon, LoaderCircleIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

type AuthInputProps =
  & Pick<
    ComponentProps<"input">,
    "autoComplete" | "name" | "placeholder" | "readOnly" | "required"
  >
  & {
    readonly id: string;
    readonly label: string;
    readonly error?: string | undefined;
    readonly value: string;
    readonly onChange: (value: string) => void;
  };

const FIELD_INPUT =
  "h-11 read-only:bg-muted read-only:text-muted-foreground dark:read-only:bg-muted/50";

function AuthFieldShell(
  { children, error, id, label }: {
    readonly id: string;
    readonly label: string;
    readonly error: string | undefined;
    readonly children: ReactNode;
  },
) {
  return (
    <div className="flex flex-col gap-2" data-slot="auth-field">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {error === undefined ? null : (
        <p
          className="text-sm text-destructive"
          id={`${id}-error`}
          role="alert"
        >
          {error}
        </p>
      )}
    </div>
  );
}

export function AuthTextField(
  { error, id, label, onChange, type, ...input }: AuthInputProps & {
    readonly type: "email" | "text";
  },
) {
  return (
    <AuthFieldShell error={error} id={id} label={label}>
      <Input
        {...input}
        aria-describedby={error === undefined ? undefined : `${id}-error`}
        aria-invalid={error !== undefined || undefined}
        className={FIELD_INPUT}
        id={id}
        onChange={(event) => onChange(event.target.value)}
        type={type}
      />
    </AuthFieldShell>
  );
}

export function AuthPasswordField(
  { error, id, label, onChange, revealLabels, ...input }: AuthInputProps & {
    readonly autoComplete: "current-password" | "new-password";
    readonly revealLabels: { readonly hide: string; readonly show: string };
  },
) {
  const [revealed, setRevealed] = useState(false);
  const Icon = revealed ? EyeOffIcon : EyeIcon;
  return (
    <AuthFieldShell error={error} id={id} label={label}>
      <div className="relative">
        <Input
          {...input}
          aria-describedby={error === undefined ? undefined : `${id}-error`}
          aria-invalid={error !== undefined || undefined}
          className={cn(FIELD_INPUT, "pr-11")}
          id={id}
          onChange={(event) => onChange(event.target.value)}
          type={revealed ? "text" : "password"}
        />
        <Button
          aria-controls={id}
          aria-label={revealed ? revealLabels.hide : revealLabels.show}
          aria-pressed={revealed}
          className="absolute inset-y-0 right-0 size-11 text-muted-foreground"
          onClick={() => setRevealed((current) => !current)}
          size="icon-lg"
          type="button"
          variant="ghost"
        >
          <Icon aria-hidden="true" />
        </Button>
      </div>
    </AuthFieldShell>
  );
}

export function AuthButton(
  { children, className, disabled = false, loading = false, ...props }:
    & Omit<ComponentProps<typeof Button>, "size">
    & { readonly loading?: boolean },
) {
  return (
    <Button
      {...props}
      aria-busy={loading || undefined}
      className={cn("h-11 w-full", className)}
      disabled={disabled || loading}
      size="lg"
    >
      {loading
        ? (
          <LoaderCircleIcon
            aria-hidden="true"
            className="animate-spin motion-reduce:animate-none"
          />
        )
        : null}
      {children}
    </Button>
  );
}

export function AuthLink(
  { children, className, standalone = false, ...props }: {
    readonly href: string;
    readonly children: ReactNode;
    readonly className?: string;
    readonly standalone?: boolean;
    readonly onClick?: MouseEventHandler<HTMLAnchorElement> | undefined;
    readonly "data-testid"?: string;
  },
) {
  return (
    <a
      className={cn(
        "rounded-sm font-medium text-foreground underline decoration-foreground/30 underline-offset-4 outline-none hover:decoration-foreground focus-visible:ring-3 focus-visible:ring-ring/50",
        standalone && "inline-flex min-h-11 items-center self-center text-sm",
        className,
      )}
      {...props}
    >
      {children}
    </a>
  );
}
