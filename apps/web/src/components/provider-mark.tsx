import github_black from "../../../../assets/provider-marks/github/github-black.svg";
import github_white from "../../../../assets/provider-marks/github/github-white.svg";
import linear_dark from "../../../../assets/provider-marks/linear/linear-dark.svg";
import linear_light from "../../../../assets/provider-marks/linear/linear-light.svg";
import openai_black from "../../../../assets/provider-marks/openai/openai-black.svg";
import openai_white from "../../../../assets/provider-marks/openai/openai-white.svg";
import openrouter_cloud from "../../../../assets/provider-marks/openrouter/openrouter-cloud.svg";
import openrouter_ink from "../../../../assets/provider-marks/openrouter/openrouter-ink.svg";
import otel_color from "../../../../assets/provider-marks/opentelemetry/otel-color.svg";
import otel_white from "../../../../assets/provider-marks/opentelemetry/otel-white.svg";
import sentry_black from "../../../../assets/provider-marks/sentry/sentry-black.svg";
import sentry_white from "../../../../assets/provider-marks/sentry/sentry-white.svg";
import { cn } from "cn";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";

type MarkFiles = Readonly<{
  light: string;
  dark: string;
  oversized?: true;
  crop?: Readonly<{ viewBox: string; width: number; height: number }>;
}>;

const MARKS: Readonly<Record<string, MarkFiles>> = {
  github: { light: github_black, dark: github_white },
  linear: { light: linear_dark, dark: linear_light },
  openai: { light: openai_black, dark: openai_white, oversized: true },
  openrouter: { light: openrouter_ink, dark: openrouter_cloud },
  opentelemetry: { light: otel_color, dark: otel_white },
  sentry: {
    light: sentry_black,
    dark: sentry_white,
    crop: {
      viewBox: "58.58 58.56 148.81 132.57",
      width: 265.98,
      height: 249.68,
    },
  },
};

function MarkArt(
  { files, src, className }: {
    files: MarkFiles;
    src: string;
    className: string;
  },
) {
  const size = files.oversized ? "absolute -inset-2.5 size-10" : "size-5";
  if (files.crop === undefined) {
    return (
      <img alt="" className={cn(size, "object-contain", className)} src={src} />
    );
  }
  return (
    <svg
      aria-hidden="true"
      className={cn(size, className)}
      viewBox={files.crop.viewBox}
    >
      <image
        height={files.crop.height}
        href={src}
        width={files.crop.width}
      />
    </svg>
  );
}

export function ProviderMark(
  { provider, name, standalone = false, className }: {
    provider: string;
    name: string;
    standalone?: boolean;
    className?: string;
  },
) {
  const files = Object.hasOwn(MARKS, provider) ? MARKS[provider] : undefined;
  const label = standalone
    ? { "aria-label": name, role: "img" }
    : { "aria-hidden": true };
  return (
    <span
      {...label}
      className={cn(
        "relative inline-flex size-6 flex-none items-center justify-center",
        files?.oversized && "pointer-events-none overflow-visible",
        className,
      )}
      data-provider={provider}
      data-state={files === undefined ? "tile" : "mark"}
    >
      {files === undefined
        ? (
          <Avatar className="size-5 rounded-sm after:rounded-sm" size="sm">
            <AvatarFallback className="rounded-sm text-xs font-medium uppercase text-foreground">
              {name.trim().charAt(0)}
            </AvatarFallback>
          </Avatar>
        )
        : (
          <>
            <MarkArt className="dark:hidden" files={files} src={files.light} />
            <MarkArt
              className="hidden dark:block"
              files={files}
              src={files.dark}
            />
          </>
        )}
    </span>
  );
}
