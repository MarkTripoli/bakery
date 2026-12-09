import type { JSX } from "react";
import * as UI from "@bakery/ui";
import { SettingsIndexScreen } from "../../screens/SettingsIndexScreen.tsx";

const icon = (name: UI.IconGlyphProps["name"]) => <UI.IconGlyph name={name} />;

export const sectionIndexSpecimens: Readonly<
  Record<string, () => JSX.Element>
> = {
  default: () => (
    <SettingsIndexScreen
      groups={[
        {
          id: "work",
          title: "Where agents work",
          items: [
            {
              id: "repositories",
              href: "#repositories",
              icon: icon("repository"),
              title: "Repositories",
              description:
                "The code agents can change. A task always runs in one of these.",
              summary: "1 of 3 needs attention",
              tone: "warn",
            },
            {
              id: "machines",
              href: "#machines",
              icon: icon("server"),
              title: "Machines",
              description:
                "The computers that run the agents. Tasks wait until one is free.",
              summary: "2 of 3 online",
              tone: "ok",
            },
          ],
        },
        {
          id: "you",
          title: "You",
          items: [
            {
              id: "profile",
              href: "#profile",
              icon: icon("person"),
              title: "Profile",
              description: "Your name, email and picture.",
            },
            {
              id: "appearance",
              href: "#appearance",
              icon: icon("palette"),
              title: "Appearance",
              description: "Light or dark, and text size.",
              summary: "Dark",
            },
          ],
        },
      ]}
      onNavigate={(event) => event.preventDefault()}
    />
  ),
};
