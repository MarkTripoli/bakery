import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import * as UI from "@bakery/ui";
import { useBakeryApi } from "../api/context.tsx";
import { effectiveAccessQueryOptions } from "../api/query.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";

export function DeliveryReportMenu() {
  const { translate } = useI18n();
  const navigate = useNavigate();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const access = useQuery(effectiveAccessQueryOptions(api, scope));
  const [open, setOpen] = useState(false);
  if (!access.data?.capabilities.includes("metric:read")) return null;
  const label = translate("tasks.queue.more");
  return (
    <UI.Popover
      label={label}
      variant="interactive"
      floating
      open={open}
      onOpenChange={setOpen}
      triggerAppearance="toolbar"
      trigger={<UI.IconGlyph name="ellipsis" size="small" />}
      triggerLabel={label}
    >
      <UI.Menu
        aria-label={label}
        items={[{
          id: "delivery",
          label: translate("tasks.queue.deliveryReport"),
        }]}
        onSelect={() => {
          setOpen(false);
          void navigate({ to: "/delivery" });
        }}
      />
    </UI.Popover>
  );
}
