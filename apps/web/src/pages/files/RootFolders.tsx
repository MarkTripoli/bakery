import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { formatDate } from "@bakery/i18n";
import * as UI from "@bakery/ui";
import { useBakeryApi } from "../../api/context.tsx";
import { storageRootsQueryOptions } from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { filesHref, folderName, rootNoteKey } from "./files-state.ts";

export function RootFolders({ path }: { readonly path: string }) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const navigate = useNavigate();
  const { translate, locale, timeZone } = useI18n();
  const roots = useQuery({
    ...storageRootsQueryOptions(api, scope),
    enabled: scope.organizationId !== null,
  });
  if (roots.data === undefined) return null;
  return (
    <UI.FolderCards
      label={translate("files.folders.title")}
      items={roots.data.items.map((root) => {
        const current = path === root.path || path.startsWith(`${root.path}/`);
        const note = rootNoteKey(root);
        return {
          id: root.id,
          current,
          title: (
            <UI.Link
              aria-current={current ? "true" : undefined}
              href={filesHref(root.path)}
              variant="quiet"
              data-name="true"
              onClick={(event) => {
                event.preventDefault();
                void navigate({
                  to: "/files/$",
                  params: { _splat: root.path.slice(1) },
                });
              }}
            >
              {folderName(translate, root)}
            </UI.Link>
          ),
          note: note === null ? undefined : translate(note),
          meta: translate("files.folders.updated", {
            date: formatDate(new Date(root.updatedAt), locale, {
              dateStyle: "medium",
              timeZone,
            }),
          }),
        };
      })}
    />
  );
}
