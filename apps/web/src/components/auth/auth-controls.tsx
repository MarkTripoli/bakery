import {
  type ComponentProps,
  type MouseEventHandler,
  type ReactNode,
  useId,
  useState,
} from "react";
import {
  ChevronDownIcon,
  EyeIcon,
  EyeOffIcon,
  LoaderCircleIcon,
} from "lucide-react";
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
    readonly hint?: string | undefined;
    readonly value: string;
    readonly onChange: (value: string) => void;
  };

const FIELD_INPUT = "h-11 read-only:bg-muted dark:read-only:bg-muted/50";

const FIELD_HINT = "text-sm text-muted-foreground";

function describedBy(
  id: string,
  error: string | undefined,
  hint: string | undefined,
): string | undefined {
  if (error !== undefined) return `${id}-error`;
  return hint === undefined ? undefined : `${id}-hint`;
}

function AuthFieldShell(
  { children, error, hint, id, label }: {
    readonly id: string;
    readonly label: string;
    readonly error: string | undefined;
    readonly hint?: string | undefined;
    readonly children: ReactNode;
  },
) {
  return (
    <div className="flex flex-col gap-2" data-slot="auth-field">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {error === undefined
        ? hint === undefined
          ? null
          : <p className={FIELD_HINT} id={`${id}-hint`}>{hint}</p>
        : (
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
  { error, hint, id, label, onChange, type, ...input }: AuthInputProps & {
    readonly type: "email" | "text";
  },
) {
  return (
    <AuthFieldShell error={error} hint={hint} id={id} label={label}>
      <Input
        {...input}
        aria-describedby={describedBy(id, error, hint)}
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
  { error, hint, id, invalid = false, label, onChange, revealLabels, ...input }:
    & AuthInputProps
    & {
      readonly autoComplete: "current-password" | "new-password";
      readonly invalid?: boolean;
      readonly revealLabels: { readonly hide: string; readonly show: string };
    },
) {
  const [revealed, setRevealed] = useState(false);
  const Icon = revealed ? EyeOffIcon : EyeIcon;
  return (
    <AuthFieldShell error={error} hint={hint} id={id} label={label}>
      <div className="relative">
        <Input
          {...input}
          aria-describedby={describedBy(id, error, hint)}
          aria-invalid={error !== undefined || invalid || undefined}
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

export function AuthHiddenUsername(
  { id, value }: { readonly id: string; readonly value: string },
) {
  return (
    <div hidden>
      <Input
        autoComplete="username"
        id={id}
        name="email"
        readOnly
        type="email"
        value={value}
      />
    </div>
  );
}

const digitsOf = (text: string) => text.replace(/[^0-9]/g, "").slice(0, 6);

export function AuthCodeField(
  { error, hint, id, kind, label, name, onChange, placeholder, value }: {
    readonly id: string;
    readonly kind: "totp" | "backup";
    readonly label: string;
    readonly name: string;
    readonly error?: string | undefined;
    readonly hint: string;
    readonly placeholder: string;
    readonly value: string;
    readonly onChange: (value: string) => void;
  },
) {
  const totp = kind === "totp";
  return (
    <AuthFieldShell error={error} hint={hint} id={id} label={label}>
      <Input
        aria-describedby={describedBy(id, error, hint)}
        aria-invalid={error !== undefined || undefined}
        autoComplete={totp ? "one-time-code" : "off"}
        className={cn(FIELD_INPUT, "font-mono tracking-widest")}
        data-kind={kind}
        id={id}
        inputMode={totp ? "numeric" : "text"}
        maxLength={totp ? 6 : undefined}
        name={name}
        onChange={(event) =>
          onChange(totp ? digitsOf(event.target.value) : event.target.value)}
        onPaste={totp
          ? (event) => {
            onChange(digitsOf(event.clipboardData.getData("text")));
            event.preventDefault();
          }
          : undefined}
        pattern={totp ? "[0-9]*" : undefined}
        placeholder={placeholder}
        type="text"
        value={value}
      />
    </AuthFieldShell>
  );
}

export function AuthSelectField(
  { disabled, hint, label, name, onChange, options, value }: {
    readonly label: string;
    readonly name: string;
    readonly hint: string;
    readonly disabled: boolean;
    readonly value: string;
    readonly options: readonly {
      readonly label: string;
      readonly value: string;
    }[];
    readonly onChange: (value: string) => void;
  },
) {
  const hintId = useId();
  return (
    <div className="flex flex-col gap-2 text-left" data-slot="auth-field">
      <label className="flex flex-col gap-2 text-sm leading-none font-medium">
        {label}
        <span className="relative flex">
          <select
            aria-describedby={hintId}
            className="h-11 w-full min-w-0 appearance-none rounded-md border border-input bg-transparent pr-9 pl-2.5 text-base font-normal shadow-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 md:text-sm dark:bg-input/30"
            disabled={disabled}
            name={name}
            onChange={(event) => onChange(event.target.value)}
            value={value}
          >
            {options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <ChevronDownIcon
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 right-3 my-auto size-4 text-muted-foreground"
          />
        </span>
      </label>
      <p className={FIELD_HINT} id={hintId}>{hint}</p>
    </div>
  );
}

export function AuthButton(
  {
    busy = false,
    children,
    className,
    disabled = false,
    loading = false,
    width = "full",
    ...props
  }:
    & Omit<ComponentProps<typeof Button>, "size">
    & {
      readonly busy?: boolean;
      readonly loading?: boolean;
      readonly width?: "full" | "content";
    },
) {
  return (
    <Button
      {...props}
      aria-busy={loading || busy || undefined}
      className={cn("h-11", width === "full" && "w-full", className)}
      disabled={disabled || loading || busy}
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
    readonly href?: string | undefined;
    readonly children: ReactNode;
    readonly className?: string;
    readonly standalone?: boolean;
    readonly onClick?: MouseEventHandler<HTMLAnchorElement> | undefined;
    readonly "aria-disabled"?: boolean | undefined;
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
