import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  IconGlyph,
  Link,
  PageHeader,
  SettingsContent,
  SettingsSection,
  Stack,
  Text,
} from "@bakery/ui";

const meta = {
  title: "Bakery/Templates/SettingsContent",
  parameters: {
    catalogId: "template.settingsContent",
    requiredCases: ["contract"],
  },
} satisfies Meta;
export default meta;

export const Contract: StoryObj = {
  render: () => (
    <Stack>
      <SettingsContent
        back={
          <Link href="#account" variant="quiet">
            <IconGlyph name="back" />
            Account and security
          </Link>
        }
      >
        <PageHeader
          description="Review where this account is signed in."
          flush
          title="Sessions"
          variant="list"
        />
        <SettingsSection title="Signed-in devices">
          <Text>
            The column keeps Paper's 760px measure and 28px rhythm; the page
            gutter comes from the application shell.
          </Text>
        </SettingsSection>
      </SettingsContent>
      <SettingsContent variant="personal">
        <PageHeader
          description="Your name, title and photo across Bakery."
          flush
          title="Profile"
          variant="list"
        />
      </SettingsContent>
      <SettingsContent variant="preferences">
        <PageHeader
          description="Choose how Bakery looks on your devices."
          flush
          title="Appearance"
          variant="list"
        />
      </SettingsContent>
      <SettingsContent variant="wide">
        <PageHeader
          description="The computers that run your agents."
          flush
          title="Machines"
          variant="list"
        />
      </SettingsContent>
      <SettingsContent variant="access">
        <PageHeader
          description="What you can do in Platform team."
          flush
          title="Your access"
          variant="list"
        />
      </SettingsContent>
    </Stack>
  ),
};
