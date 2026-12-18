import { type ReactNode, useState } from "react";
import {
  ActivityIcon,
  BotIcon,
  CpuIcon,
  FileTextIcon,
  FolderIcon,
  InboxIcon,
  ListTodoIcon,
  MoreHorizontalIcon,
  PlusIcon,
  SendIcon,
  SettingsIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import {
  EntityList,
  EntityRow,
  MiniStats,
  RailRow,
  StatRow,
} from "@/components/ui/entity-row";
import {
  FilterButton,
  SearchField,
  Segmented,
} from "@/components/ui/list-controls";
import {
  EmptyState,
  ErrorState,
  LoadingRows,
  NoAccessState,
} from "@/components/ui/list-state";
import {
  Delta,
  Meter,
  Panel,
  PanelHead,
  Ring,
  StatCard,
  StatusDot,
  Tag,
} from "@/components/ui/panel";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { MessageActions } from "@/components/ui/message-actions-clean";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
} from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { ThinkingLoader } from "@/components/ui/thinking-loader-clean";
import { ToolCallCard } from "@/components/ui/tool-call-card-clean";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";

const RECENT_RUNS = [
  "Fix the flaky login test",
  "Upgrade the payment client",
  "Write release notes for 1.4",
  "Rename the billing tables",
  "Add a retry to the webhook sender",
  "Remove the old export screen",
  "Cache the repository list",
  "Translate the settings page",
] as const;

const SIDEBAR_ITEMS = [
  { label: "Inbox", icon: InboxIcon, active: true },
  { label: "Tasks", icon: ListTodoIcon, active: false },
  { label: "Files", icon: FolderIcon, active: false },
  { label: "Settings", icon: SettingsIcon, active: false },
] as const;

const PERIODS = [
  { value: "week", label: "7 days" },
  { value: "month", label: "30 days" },
  { value: "quarter", label: "90 days" },
] as const;

function GallerySection(
  { title, children }: { title: string; children: ReactNode },
) {
  return (
    <section className="flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-4 text-card-foreground">
      <h2 className="text-sm font-medium">{title}</h2>
      {children}
    </section>
  );
}

function RedesignParts() {
  const [query, setQuery] = useState("");
  const [period, setPeriod] = useState<"week" | "month" | "quarter">("week");
  const [filtersOpen, setFiltersOpen] = useState(false);
  return (
    <section
      aria-labelledby="redesign-parts-title"
      className="flex flex-col gap-6"
      data-slot="redesign-parts"
    >
      <h2 id="redesign-parts-title" className="text-sm font-medium">
        Shared parts
      </h2>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
        <StatCard icon={<ActivityIcon />} label="Runs this week" value="128">
          <Delta direction="up">12%</Delta> since last week
        </StatCard>
        <StatCard icon={<CpuIcon />} label="Machines ready" value="4">
          <StatusDot tone="success">All answering</StatusDot>
        </StatCard>
        <StatCard label="Waiting for you" value="2">
          <StatusDot tone="warning">Approve a merge</StatusDot>
        </StatCard>
        <StatCard label="Failed checks" value="1">
          <Delta direction="down">3</Delta> since yesterday
        </StatCard>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <SearchField
          className="min-w-60 flex-1"
          label="Search tasks"
          onValueChange={setQuery}
          placeholder="Search tasks"
          shortcut="Ctrl K"
          value={query}
        />
        <FilterButton
          expanded={filtersOpen}
          onClick={() => setFiltersOpen((open) => !open)}
        >
          Filter
        </FilterButton>
        <Segmented
          label="Period"
          onValueChange={setPeriod}
          options={PERIODS}
          value={period}
        />
      </div>
      <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-3">
        <Panel className="xl:col-span-2" label="Tasks">
          <PanelHead divided title="Tasks" />
          <EntityList label="Tasks">
            <EntityRow
              description="Add Apple Pay to the checkout page and its tests."
              meta={["mini1-build", "Started 12 min ago"]}
              status={<StatusDot tone="warning">Waiting for you</StatusDot>}
              tag={<Tag tone="warning">Needs approval</Tag>}
              title="Add Apple Pay to checkout"
            />
            <EntityRow
              description="Upgrade the payment client to the new major version."
              meta={["mini2-build", "Finished 1 h ago"]}
              status={<StatusDot tone="success">Merged</StatusDot>}
              tag={<Tag tone="success">Passed</Tag>}
              title="Upgrade the payment client"
            />
            <EntityRow
              description="Rename the billing tables and move the reads."
              meta={["mini1-build", "Failed 3 h ago"]}
              status={<StatusDot tone="danger">Checks failed</StatusDot>}
              tag={<Tag tone="danger">Problem</Tag>}
              title="Rename the billing tables"
            />
          </EntityList>
        </Panel>
        <Panel label="This month">
          <PanelHead divided title="This month" />
          <div className="flex flex-col gap-5 px-5 py-4">
            <div className="flex justify-center">
              <Ring caption="Budget used" label="Budget used: 62%" value={62} />
            </div>
            <Meter label="Agent time used" value={48} />
            <ul className="flex flex-col">
              <StatRow
                delta={{ direction: "up", text: "4" }}
                icon={<BotIcon />}
                label="Agents"
                value="9"
              />
              <RailRow lead={<FileTextIcon />} value="14">
                Files changed
              </RailRow>
              <RailRow lead={<FolderIcon />} value="3">Repositories</RailRow>
            </ul>
            <MiniStats
              items={[
                { label: "Runs", value: "128", note: "this week" },
                { label: "Merged", value: "41", note: "this week" },
              ]}
            />
          </div>
        </Panel>
      </div>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <EmptyState
          body="Tasks you start or are asked to review show up here."
          title="No tasks yet"
        />
        <ErrorState
          body="The server did not answer. Nothing was changed."
          onRetry={() => toast("Trying again")}
          retryLabel="Try again"
          title="Tasks did not load"
        />
        <NoAccessState
          body="Ask an organization owner to give you access."
          title="You do not have access"
        />
        <LoadingRows label="Loading tasks" />
      </div>
    </section>
  );
}

export function ComponentGallery() {
  const [draft, setDraft] = useState("");

  return (
    <TooltipProvider>
      <div
        data-slot="component-gallery"
        className="bg-ambient flex flex-col gap-6 bg-background p-4 font-sans text-foreground md:p-6"
      >
        <header className="flex flex-col gap-1">
          <h1 className="text-xl font-semibold">Components</h1>
          <p className="text-sm text-muted-foreground">
            Every shadcn/ui and affectUI component the new task page starts
            with, in the neutral theme.
          </p>
        </header>
        <RedesignParts />
        <div className="grid gap-6 lg:grid-cols-2">
          <GallerySection title="Buttons and badges">
            <div className="flex flex-wrap items-center gap-2">
              <Button>Start task</Button>
              <Button variant="secondary">Save draft</Button>
              <Button variant="outline">Open files</Button>
              <Button variant="ghost">Skip</Button>
              <Button variant="destructive">Stop run</Button>
              <Button variant="link">View log</Button>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button variant="outline" size="icon" aria-label="New task">
                    <PlusIcon />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>New task</TooltipContent>
              </Tooltip>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge>Running</Badge>
              <Badge variant="secondary">Queued</Badge>
              <Badge variant="outline">Draft</Badge>
              <Badge variant="destructive">Failed</Badge>
            </div>
          </GallerySection>
          <GallerySection title="Fields">
            <div className="flex flex-col gap-2">
              <label
                htmlFor="gallery-task-title"
                className="text-sm font-medium"
              >
                Task title
              </label>
              <Input
                id="gallery-task-title"
                placeholder="Fix the flaky login test"
              />
            </div>
            <div className="flex flex-col gap-2">
              <label
                htmlFor="gallery-task-brief"
                className="text-sm font-medium"
              >
                Brief
              </label>
              <Textarea
                id="gallery-task-brief"
                placeholder="What should the agent do?"
              />
            </div>
          </GallerySection>
          <GallerySection title="Menus, dialogs and notices">
            <div className="flex flex-wrap items-center gap-2">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline">
                    <MoreHorizontalIcon />
                    Actions
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  <DropdownMenuLabel>Task</DropdownMenuLabel>
                  <DropdownMenuItem>Rename</DropdownMenuItem>
                  <DropdownMenuItem>Duplicate</DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem variant="destructive">
                    Delete
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <Dialog>
                <DialogTrigger asChild>
                  <Button variant="outline">Stop the run</Button>
                </DialogTrigger>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>Stop this run?</DialogTitle>
                    <DialogDescription>
                      The agent stops after its current step. You can start a
                      new run later.
                    </DialogDescription>
                  </DialogHeader>
                  <DialogFooter>
                    <DialogClose asChild>
                      <Button variant="outline">Keep running</Button>
                    </DialogClose>
                    <Button variant="destructive">Stop run</Button>
                  </DialogFooter>
                </DialogContent>
              </Dialog>
              <Sheet>
                <SheetTrigger asChild>
                  <Button variant="outline">Run details</Button>
                </SheetTrigger>
                <SheetContent>
                  <SheetHeader>
                    <SheetTitle>Run details</SheetTitle>
                    <SheetDescription>
                      Started 4 minutes ago on the build machine.
                    </SheetDescription>
                  </SheetHeader>
                </SheetContent>
              </Sheet>
              <Button
                variant="secondary"
                onClick={() =>
                  toast("Task saved", {
                    description: "Fix the flaky login test",
                  })}
              >
                Show a notice
              </Button>
              <Button
                variant="secondary"
                onClick={() => {
                  toast.success("Run finished");
                  toast.warning("The machine is busy. Bakery will retry.");
                  toast.error("Bakery could not save that.");
                }}
              >
                Show each kind
              </Button>
            </div>
          </GallerySection>
          <GallerySection title="Tabs and disclosure">
            <Tabs defaultValue="brief">
              <TabsList>
                <TabsTrigger value="brief">Brief</TabsTrigger>
                <TabsTrigger value="files">Files</TabsTrigger>
                <TabsTrigger value="log">Log</TabsTrigger>
              </TabsList>
              <TabsContent
                value="brief"
                className="pt-2 text-sm text-muted-foreground"
              >
                Make the login test pass on every run.
              </TabsContent>
              <TabsContent
                value="files"
                className="pt-2 text-sm text-muted-foreground"
              >
                3 files changed.
              </TabsContent>
              <TabsContent
                value="log"
                className="pt-2 text-sm text-muted-foreground"
              >
                The run finished in 6 minutes.
              </TabsContent>
            </Tabs>
            <Collapsible className="flex flex-col gap-2">
              <CollapsibleTrigger asChild>
                <Button variant="ghost" className="self-start">
                  Show the plan
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent className="text-sm text-muted-foreground">
                Read the test, find the race, add a wait for the session.
              </CollapsibleContent>
            </Collapsible>
          </GallerySection>
          <GallerySection title="Lists, separators and loading">
            <ScrollArea className="h-40 rounded-md border">
              <ul className="flex flex-col p-2" aria-label="Recent runs">
                {RECENT_RUNS.map((run, index) => (
                  <li key={run} className="flex flex-col">
                    {index > 0 && <Separator className="my-1" />}
                    <span className="px-2 py-1 text-sm">{run}</span>
                  </li>
                ))}
              </ul>
            </ScrollArea>
            <div className="flex items-center gap-3" aria-hidden="true">
              <Skeleton className="size-10 rounded-full" />
              <div className="flex flex-1 flex-col gap-2">
                <Skeleton className="h-4 w-3/4" />
                <Skeleton className="h-4 w-1/2" />
              </div>
            </div>
          </GallerySection>
          <GallerySection title="Resizable panels">
            <ResizablePanelGroup
              orientation="horizontal"
              className="min-h-32 rounded-md border"
            >
              <ResizablePanel defaultSize="50%">
                <div className="flex h-full items-center justify-center p-4 text-sm">
                  Conversation
                </div>
              </ResizablePanel>
              <ResizableHandle withHandle />
              <ResizablePanel defaultSize="50%">
                <div className="flex h-full items-center justify-center p-4 text-sm">
                  Preview
                </div>
              </ResizablePanel>
            </ResizablePanelGroup>
          </GallerySection>
          <GallerySection title="Sidebar">
            <SidebarProvider className="min-h-0 overflow-hidden rounded-md border">
              <Sidebar
                collapsible="none"
                className="w-40 border-r border-sidebar-border sm:w-48"
              >
                <SidebarContent>
                  <SidebarGroup>
                    <SidebarGroupLabel>Workspace</SidebarGroupLabel>
                    <SidebarMenu>
                      {SIDEBAR_ITEMS.map((item) => (
                        <SidebarMenuItem key={item.label}>
                          <SidebarMenuButton isActive={item.active}>
                            <item.icon />
                            <span>{item.label}</span>
                          </SidebarMenuButton>
                        </SidebarMenuItem>
                      ))}
                    </SidebarMenu>
                  </SidebarGroup>
                </SidebarContent>
              </Sidebar>
              <div className="flex min-w-0 flex-1 items-center justify-center bg-background p-4 text-sm text-muted-foreground">
                Inbox
              </div>
            </SidebarProvider>
          </GallerySection>
          <GallerySection title="Agent activity">
            <div className="flex flex-wrap items-center gap-3">
              <ThinkingLoader phases={["Reading the repository"]} />
              <ThinkingLoader done doneLabel="Thought for 6s" />
            </div>
            <ToolCallCard
              name="Read file"
              summary="tests/login.spec.ts"
              icon={<FileTextIcon />}
              status="success"
              duration={420}
              args={{ path: "tests/login.spec.ts" }}
              result={{ lines: 84 }}
            />
            <ToolCallCard
              name="Run tests"
              summary="pnpm test login"
              icon={<BotIcon />}
              status="error"
              error="1 test failed: waits for the session"
            />
            <div className="flex flex-col gap-1 rounded-lg bg-muted p-3">
              <p className="text-sm">
                I found the race: the test clicks before the session cookie is
                set. I added a wait for it.
              </p>
              <MessageActions
                text="I found the race: the test clicks before the session cookie is set. I added a wait for it."
                quiet={false}
              />
            </div>
            <form
              className="flex flex-col gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                setDraft("");
              }}
            >
              <label htmlFor="gallery-prompt" className="sr-only">
                Message the agent
              </label>
              <Textarea
                id="gallery-prompt"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                placeholder="Ask for a change"
              />
              <Button type="submit" className="self-end">
                <SendIcon />
                Send
              </Button>
            </form>
          </GallerySection>
        </div>
      </div>
    </TooltipProvider>
  );
}
