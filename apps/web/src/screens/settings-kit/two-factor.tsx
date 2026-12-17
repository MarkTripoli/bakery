import { useMemo } from "react";
import { Input } from "@/components/ui/input";

const TOTP_LENGTH = 6;

function digitsOnly(text: string) {
  return text.replace(/[^0-9]/g, "").slice(0, TOTP_LENGTH);
}

export function OneTimeCodeInput(
  {
    describedBy,
    id,
    invalid = false,
    kind,
    name,
    onChange,
    placeholder,
    value,
  }: Readonly<{
    describedBy?: string;
    id: string;
    invalid?: boolean;
    kind: "totp" | "backup";
    name: string;
    onChange: (value: string) => void;
    placeholder?: string;
    value: string;
  }>,
) {
  const totp = kind === "totp";
  return (
    <Input
      aria-describedby={describedBy}
      aria-invalid={invalid || undefined}
      autoComplete={totp ? "one-time-code" : "off"}
      className="min-h-(--target-min) font-mono tracking-widest"
      data-kind={kind}
      data-slot="one-time-code-input"
      id={id}
      inputMode={totp ? "numeric" : "text"}
      maxLength={totp ? TOTP_LENGTH : undefined}
      name={name}
      onChange={(event) =>
        onChange(totp ? digitsOnly(event.target.value) : event.target.value)}
      onPaste={totp
        ? (event) => {
          onChange(digitsOnly(event.clipboardData.getData("text")));
          event.preventDefault();
        }
        : undefined}
      pattern={totp ? "[0-9]*" : undefined}
      placeholder={placeholder}
      type="text"
      value={value}
    />
  );
}

export function QrCode(
  { label, modules }: Readonly<{
    label: string;
    modules: readonly (readonly boolean[])[];
  }>,
) {
  const size = modules.length;
  const path = useMemo(
    () =>
      modules.flatMap((row, y) =>
        row.flatMap((dark, x) => dark ? [`M${x} ${y}h1v1h-1z`] : [])
      ).join(""),
    [modules],
  );
  return (
    <svg
      aria-label={label}
      className="size-44 shrink-0 rounded-sm border bg-white p-3 text-black"
      data-slot="qr-code"
      role="img"
      shapeRendering="crispEdges"
      viewBox={`0 0 ${size} ${size}`}
    >
      <path d={path} fill="currentColor" />
    </svg>
  );
}

export function SetupKey({ children }: Readonly<{ children: string }>) {
  return (
    <div
      className="rounded-md border bg-muted px-3 py-2 font-mono text-sm break-all select-all"
      data-slot="setup-key"
    >
      {children}
    </div>
  );
}

export function BackupCodeList(
  { codes }: Readonly<{ codes: readonly string[] }>,
) {
  return (
    <div
      className="grid grid-cols-2 gap-2 rounded-md border bg-muted p-4"
      data-slot="backup-code-list"
    >
      {codes.map((code) => (
        <code
          className="font-mono text-sm select-all max-sm:text-xs"
          key={code}
        >
          {code}
        </code>
      ))}
    </div>
  );
}
