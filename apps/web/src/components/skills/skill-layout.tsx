import type { ReactNode } from "react";
import { PageTitle } from "../page-layout.tsx";

export {
  ChoiceOption,
  ConfirmDialog,
  DataText,
  DetailItem,
  DetailList,
  Notice as SkillNotice,
  type NoticeTone,
  type PageCrumb as SkillCrumb,
  PageCrumbs as SkillCrumbs,
  PageFrame as SkillPageFrame,
  Panel as SkillPanel,
} from "../page-layout.tsx";

export function SkillPageHeader(
  { title, subtitle, actions }: Readonly<{
    title: ReactNode;
    subtitle?: ReactNode;
    actions?: ReactNode;
  }>,
) {
  return (
    <PageTitle bordered title={title} subtitle={subtitle} actions={actions} />
  );
}
