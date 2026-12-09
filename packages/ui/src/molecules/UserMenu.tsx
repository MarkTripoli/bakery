import { type ReactNode, useState } from "react";
import { Avatar } from "../atoms/Avatar.tsx";
import { Menu, type MenuItem } from "./Menu.tsx";
import { Popover } from "./Popover.tsx";
import "../navigation.css";

export type UserMenuProps = {
  /** Signed-in person's display name; also derives the avatar initials. */
  name: string;
  /** Accessible name of the account menu, e.g. "Account". */
  label: string;
  items: MenuItem[];
  heading?: ReactNode;
  onSelect?: (id: string) => void;
  state?: "default" | "open";
  variant?: "full" | "compact";
  placement?: "above" | "below";
};

export function UserMenu(
  {
    heading,
    items,
    label,
    name,
    onSelect,
    placement = "above",
    state = "default",
    variant = "full",
  }: UserMenuProps,
) {
  const [open, setOpen] = useState(state === "open");
  return (
    <div
      className={`bakery-user-menu bakery-user-menu--${variant}`}
      data-placement={placement}
      data-state={open ? "open" : "default"}
      data-ui-component="userMenu"
      data-variant={variant}
    >
      <Popover
        align={placement === "below" ? "end" : "start"}
        label={label}
        triggerNamedByContent
        onOpenChange={setOpen}
        open={open}
        trigger={
          <span className="bakery-user-menu__trigger" title={name}>
            <Avatar alt={name} aria-hidden="true" size="small" />
            <span
              className="bakery-user-menu__name"
              data-rail="truncation-allowed"
              title={name}
            >
              {name}
            </span>
          </span>
        }
        variant="interactive"
      >
        {heading ? <p className="bakery-menu-heading">{heading}</p> : null}
        <Menu
          aria-label={label}
          items={items}
          onSelect={(id) => {
            setOpen(false);
            onSelect?.(id);
          }}
        />
      </Popover>
    </div>
  );
}
