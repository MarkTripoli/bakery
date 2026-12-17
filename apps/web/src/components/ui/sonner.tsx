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

const toastTone = {
  success:
    "border-success/50 bg-[color-mix(in_oklab,var(--color-success)_14%,var(--color-popover))] text-popover-foreground [&_[data-slot=toast-icon]]:text-success",
  information: "border-border bg-popover text-popover-foreground",
  warning:
    "border-warning/60 bg-[color-mix(in_oklab,var(--color-warning)_16%,var(--color-popover))] text-popover-foreground [&_[data-slot=toast-icon]]:text-warning",
  error:
    "border-destructive/50 bg-[color-mix(in_oklab,var(--color-destructive)_14%,var(--color-popover))] text-popover-foreground [&_[data-slot=toast-icon]]:text-destructive",
} as const;

function tint(token: string, percent: number) {
  return `color-mix(in oklab, var(--color-${token}) ${percent}%, var(--color-popover))`;
}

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
        "--success-bg": tint("success", 14),
        "--success-border": "var(--color-success)",
        "--success-text": "var(--color-popover-foreground)",
        "--warning-bg": tint("warning", 16),
        "--warning-border": "var(--color-warning)",
        "--warning-text": "var(--color-popover-foreground)",
        "--error-bg": tint("destructive", 14),
        "--error-border": "var(--color-destructive)",
        "--error-text": "var(--color-popover-foreground)",
        "--info-bg": "var(--shadcn-popover)",
        "--info-border": "var(--shadcn-border)",
        "--info-text": "var(--shadcn-popover-foreground)",
      } as CSSProperties}
      {...props}
    />
  );
};

export { Toaster, toastTone };
