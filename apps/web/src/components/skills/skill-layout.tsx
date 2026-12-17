import type { ComponentProps } from "react";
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

export function SkillPageHeader(props: ComponentProps<typeof PageTitle>) {
  return <PageTitle {...props} className="border-b pb-4" />;
}
