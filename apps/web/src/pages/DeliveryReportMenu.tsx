import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { EllipsisIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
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
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          aria-label={label}
          className="pointer-coarse:size-11"
          size="icon-sm"
          title={label}
          variant="ghost"
        >
          <EllipsisIcon aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-auto p-1">
        <div aria-label={label} className="flex flex-col" role="group">
          <Button
            className="justify-start pointer-coarse:h-11"
            onClick={() => {
              setOpen(false);
              void navigate({ to: "/delivery" });
            }}
            variant="ghost"
          >
            {translate("tasks.queue.deliveryReport")}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
