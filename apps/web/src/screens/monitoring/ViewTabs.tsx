import { type ReactNode, useState } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

export function ViewTabs(
  { label, failing, tabs }: {
    readonly label: string;
    readonly failing: boolean;
    readonly tabs: readonly {
      readonly id: string;
      readonly label: string;
      readonly content: ReactNode;
    }[];
  },
) {
  const [selected, setSelected] = useState(failing ? "test" : "settings");
  return (
    <Tabs onValueChange={setSelected} value={selected}>
      <TabsList aria-label={label} className="max-w-full overflow-x-auto">
        {tabs.map((tab) => (
          <TabsTrigger key={tab.id} value={tab.id}>
            {tab.label}
          </TabsTrigger>
        ))}
      </TabsList>
      {tabs.map((tab) => (
        <TabsContent key={tab.id} value={tab.id}>
          {tab.content}
        </TabsContent>
      ))}
    </Tabs>
  );
}
