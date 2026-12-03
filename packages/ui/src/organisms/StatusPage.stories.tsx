import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button, Stack, StatusPage, type StatusPageProps } from "@bakery/ui";

const meta = {
  title: "Bakery/Organisms/StatusPage",
  parameters: {
    catalogId: "ui.statusPage",
    requiredCases: ["contract"],
    layout: "fullscreen",
  },
} satisfies Meta;
export default meta;

const pages: readonly Pick<
  StatusPageProps,
  "scene" | "title" | "description"
>[] = [
  {
    scene: "not-found",
    title: "That page isn’t here",
    description: "The link may be old, or the page has moved.",
  },
  {
    scene: "server-error",
    title: "Something went wrong on our side",
    description: "Try again.",
  },
  {
    scene: "forbidden",
    title: "You don’t have access to this page",
    description: "An organization administrator can give you access.",
  },
  {
    scene: "offline",
    title: "You’re offline",
    description: "Bakery reconnects by itself when your connection is back.",
  },
  {
    scene: "reconnecting",
    title: "Reconnecting…",
    description: "This usually takes a few seconds.",
  },
  {
    scene: "maintenance",
    title: "Bakery is being updated",
    description: "This page reloads by itself when it’s done.",
  },
];

export const Contract: StoryObj = {
  render: () => (
    <Stack>
      {pages.map((shown) => (
        <StatusPage
          {...shown}
          action={<Button>Go to Work</Button>}
          data-testid={`status-page-${shown.scene}`}
          key={shown.scene}
        />
      ))}
    </Stack>
  ),
};
