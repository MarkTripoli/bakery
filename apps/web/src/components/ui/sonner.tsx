/*
 * From shadcn/ui, https://github.com/shadcn-ui/ui (radix-vega style).
 *
 * MIT License
 *
 * Copyright (c) 2023 shadcn
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

import { useSyncExternalStore, type CSSProperties } from "react";
import { Toaster as Sonner, type ToasterProps } from "sonner";
import {
  CircleCheckIcon,
  InfoIcon,
  TriangleAlertIcon,
  OctagonXIcon,
  Loader2Icon,
} from "lucide-react";

type DocumentTheme = "light" | "dark";

function subscribeToDocumentTheme(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributeFilter: ["data-theme"],
  });
  return () => observer.disconnect();
}

function readDocumentTheme(): DocumentTheme {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

function readServerTheme(): DocumentTheme {
  return "light";
}

const TONE = {
  success: { color: "var(--color-success)", percent: 14 },
  warning: { color: "oklch(0.769 0.188 70.08)", percent: 22 },
  error: { color: "var(--color-destructive)", percent: 14 },
} as const;

function toneVariables() {
  return Object.fromEntries(
    Object.entries(TONE).flatMap(([kind, { color, percent }]) => [
      [
        `--${kind}-bg`,
        `color-mix(in oklab, ${color} ${percent}%, var(--color-popover))`,
      ],
      [`--${kind}-border`, color],
      [`--${kind}-text`, "var(--color-popover-foreground)"],
    ]),
  );
}

const toastTone = {
  success:
    "border-(--success-border) bg-(--success-bg) text-(--success-text) [&_[data-slot=toast-icon]]:text-(--success-border)",
  information: "border-border bg-popover text-popover-foreground",
  warning:
    "border-(--warning-border) bg-(--warning-bg) text-(--warning-text) [&_[data-slot=toast-icon]]:text-(--warning-border)",
  error:
    "border-(--error-border) bg-(--error-bg) text-(--error-text) [&_[data-slot=toast-icon]]:text-(--error-border)",
} as const;

const Toaster = ({ ...props }: ToasterProps) => {
  const theme = useSyncExternalStore(
    subscribeToDocumentTheme,
    readDocumentTheme,
    readServerTheme,
  );

  return (
    <Sonner
      theme={theme}
      className="toaster group"
      richColors
      icons={{
        success: <CircleCheckIcon className="size-4" />,
        info: <InfoIcon className="size-4" />,
        warning: <TriangleAlertIcon className="size-4" />,
        error: <OctagonXIcon className="size-4" />,
        loading: <Loader2Icon className="size-4 animate-spin" />,
      }}
      style={{
        "--normal-bg": "var(--shadcn-popover)",
        "--normal-text": "var(--shadcn-popover-foreground)",
        "--normal-border": "var(--shadcn-border)",
        "--border-radius": "var(--shadcn-radius)",
        ...toneVariables(),
        "--info-bg": "var(--shadcn-popover)",
        "--info-border": "var(--shadcn-border)",
        "--info-text": "var(--shadcn-popover-foreground)",
      } as CSSProperties}
      {...props}
    />
  );
};

export { Toaster, toastTone };
