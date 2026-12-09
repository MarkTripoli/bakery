import type { ReactNode } from "react";
import { useState } from "react";
import { IconGlyph } from "../atoms/IconGlyph.tsx";
import { LogoMark } from "../atoms/LogoMark.tsx";
import { Menu, type MenuItem } from "./Menu.tsx";
import { Popover } from "./Popover.tsx";
import "../navigation.css";

export type WorkspaceOption = {
  id: string;
  name: string;
  note?: ReactNode;
  selected?: boolean;
};

export type WorkspaceSwitcherProps = {
  label: string;
  workspace: ReactNode;
  product?: ReactNode;
  options: readonly WorkspaceOption[];
  more?: MenuItem;
  onSelect?: (id: string) => void;
  onOpenChange?: (open: boolean) => void;
  state?: "default" | "open";
  variant?: "full" | "compact";
};

export function WorkspaceSwitcher(
  {
    label,
    more,
    onOpenChange,
    onSelect,
    options,
    product,
    state = "default",
    variant = "full",
    workspace,
  }: WorkspaceSwitcherProps,
) {
  const [open, setOpen] = useState(state === "open");
  const visibleName = typeof workspace === "string"
    ? [workspace, typeof product === "string" ? product : null].filter(Boolean)
      .join(" ")
    : undefined;
  const items: MenuItem[] = [
    ...options.map((option) => ({
      id: option.id,
      selected: option.selected ?? false,
      label: (
        <span className="bakery-workspace-switcher__option">
          <span
            aria-hidden="true"
            className="bakery-workspace-switcher__initial"
          >
            {[...option.name][0]?.toUpperCase()}
          </span>
          <span className="bakery-workspace-switcher__option-text">
            <span>{option.name}</span>
            {option.note
              ? (
                <>
                  {" "}
                  <span className="bakery-workspace-switcher__option-note">
                    {option.note}
                  </span>
                </>
              )
              : null}
          </span>
          {option.selected ? <IconGlyph name="check" size="small" /> : null}
        </span>
      ),
    })),
    ...(more ? [more] : []),
  ];
  return (
    <div
      className={`bakery-workspace-switcher bakery-workspace-switcher--${variant}`}
      data-state={open ? "open" : "default"}
      data-ui-component="workspaceSwitcher"
      data-variant={variant}
    >
      <Popover
        label={label}
        triggerLabel={visibleName ? `${visibleName}, ${label}` : undefined}
        onOpenChange={(next) => {
          setOpen(next);
          onOpenChange?.(next);
        }}
        open={open}
        trigger={
          <span
            className="bakery-workspace-switcher__trigger"
            title={typeof workspace === "string" ? workspace : undefined}
          >
            <span
              aria-hidden="true"
              className="bakery-workspace-switcher__badge"
            >
              <LogoMark variant="rail" />
            </span>
            <span className="bakery-workspace-switcher__text">
              <span
                className="bakery-workspace-switcher__name"
                data-rail="truncation-allowed"
                title={typeof workspace === "string" ? workspace : undefined}
              >
                {workspace}
              </span>
              {product
                ? (
                  <>
                    {" "}
                    <span
                      className="bakery-workspace-switcher__product"
                      data-rail="truncation-allowed"
                      title={typeof product === "string" ? product : undefined}
                    >
                      {product}
                    </span>
                  </>
                )
                : null}
            </span>
            {variant === "full"
              ? <IconGlyph name="chevrons-up-down" size="small" />
              : null}
          </span>
        }
        variant="interactive"
      >
        <p aria-hidden="true" className="bakery-menu-heading">{label}</p>
        <Menu
          aria-label={label}
          items={items}
          onSelect={(id) => {
            setOpen(false);
            onSelect?.(id);
          }}
          variant="selection"
        />
      </Popover>
    </div>
  );
}
