import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  Button,
  Checkbox,
  NotificationGroup,
  NotificationGroups,
  NotificationListFrame,
  NotificationRow,
  Panel,
  Text,
  VisuallyHidden,
} from "@bakery/ui";

const meta = {
  title: "Bakery/Molecules/NotificationListFrame",
  parameters: {
    catalogId: "ui.notificationListFrame",
    requiredCases: ["contract"],
  },
} satisfies Meta;
export default meta;

function Rows({ ticked }: { ticked: number }) {
  return (
    <NotificationGroups>
      <NotificationGroup heading="Today">
        {["a", "b", "c"].map((id, index) => (
          <NotificationRow
            key={id}
            id={id}
            unread={index !== 2}
            unreadLabel="Unread"
            headline="Sam Lee mentioned you"
            destination="Repository onboarding"
            actor={{ kind: "person", name: "Sam Lee", src: null }}
            href="#"
            relativeTime="5 min ago"
            exactTime="11 November 2026 at 21:04"
            selection={{
              checked: index < ticked,
              label: "Select: Repository onboarding",
              onChange: () => undefined,
            }}
            readToggle={{
              label: index === 2 ? "Mark unread" : "Mark read",
              onToggle: () => undefined,
            }}
            waitingLabel={index === 1 ? "Waiting for you" : undefined}
          />
        ))}
      </NotificationGroup>
    </NotificationGroups>
  );
}

const lead = (
  <>
    <Text>All, Unread (2), Mentions</Text>
    <Button variant="secondary">Mark all read</Button>
  </>
);

const selectAll = (checked: boolean, mixed: boolean) => (
  <Checkbox
    checked={checked}
    mixed={mixed}
    onChange={() => undefined}
  >
    <VisuallyHidden>Select all</VisuallyHidden>
  </Checkbox>
);

export const Contract: StoryObj = {
  render: () => (
    <>
      <Panel padding="flush">
        <NotificationListFrame
          lead={lead}
          select={selectAll(false, false)}
          selectionLabel="Selected notifications"
        >
          <Rows ticked={0} />
        </NotificationListFrame>
      </Panel>
      <Panel padding="flush">
        <NotificationListFrame
          lead={lead}
          select={selectAll(false, true)}
          selection={
            <>
              <Text>2 selected</Text>
              <Button variant="secondary">Mark read</Button>
              <Button variant="secondary">Mark unread</Button>
            </>
          }
          selectionLabel="Selected notifications"
        >
          <Rows ticked={2} />
        </NotificationListFrame>
      </Panel>
      <Panel padding="flush">
        <NotificationListFrame
          lead={lead}
          selectionLabel="Selected notifications"
        >
          <Text>Nothing here</Text>
        </NotificationListFrame>
      </Panel>
    </>
  ),
};
