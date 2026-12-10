import * as UI from "@bakery/ui";
import type {
  RepositoryPreviewCommandResponse,
  RepositoryResponse,
} from "../../api/client.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { PreviewCommandForm } from "./PreviewCommandForm.tsx";

export function PreviewCommandSheet(
  { repository, saved, onReload, onClose, onReset }: Readonly<{
    repository: RepositoryResponse;
    saved: RepositoryPreviewCommandResponse;
    onReload: () => Promise<RepositoryPreviewCommandResponse | undefined>;
    onClose: () => void;
    onReset: (message: string) => void;
  }>,
) {
  const { translate } = useI18n();
  return (
    <UI.Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={translate("projects.repository.preview.sheet" as never)}
      variant="form"
    >
      <PreviewCommandForm
        repository={repository}
        saved={saved}
        submitLabel={translate("projects.repository.preview.save" as never)}
        onSaved={onClose}
        onReset={onReset}
        onCancel={onClose}
        onReload={onReload}
      />
    </UI.Dialog>
  );
}
