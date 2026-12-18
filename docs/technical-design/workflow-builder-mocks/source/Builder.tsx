import { ArrowUp, Bot, CalendarClock, CircleCheck, CircleSlash, Clock, FileText, Globe, Hourglass, LayoutTemplate, Mail, Maximize2, MessageSquare, Minus, Plus, Redo2, Search, Sparkles, Split, SquareKanban, Undo2, UserRound, Webhook, Workflow, X } from 'lucide-react'
import type { ReactNode } from 'react'
import { type Box, CanvasFrame, CanvasLabel, Dock, Dot, type DotTone, Glass, Heading, Lanes, PanelRow, Readout, SidePanel, Stops, Wires, World } from '@/components/bk/canvas'
import { FauxInput, FauxSelect, Field, Initials, Kbd, SearchField, Segmented } from '@/components/bk/kit'
import { Crumb, CrumbSep, Hero, Page, SectionTitle } from '@/components/bk/page'
import { Panel, PanelHead, Tag, TextLink } from '@/components/bk/panel'
import { Button } from '@/components/ui/button'
import { cx } from '@/lib/cx'
import { rail, to } from '../bakery/shell'
import { BakeryShell } from '../bakery/shell'

const rem = (px: number) => px / 16 + 'rem'
const STEP_W = 280
const STEP_H = 76
type StepState = 'plain' | 'selected' | 'needs' | 'problem' | 'pending' | 'off' | 'live'

function Step({ x, y, kind, icon, title, sub, state = 'plain', dot, focus }: { x: number; y: number; kind: string; icon: ReactNode; title: string; sub: ReactNode; state?: StepState; dot?: DotTone; focus?: boolean }) {
  const states: Record<StepState, string> = {
    plain: 'border-border bg-solid',
    selected: 'border-foreground/70 bg-solid shadow-[0_0_0_4px_#ffffff0d]',
    live: 'border-foreground/50 bg-solid',
    needs: 'border-orange/70 bg-solid shadow-[0_0_0_4px_color-mix(in_oklab,var(--orange)_12%,transparent)]',
    problem: 'border-danger/60 bg-solid shadow-[0_0_0_4px_color-mix(in_oklab,var(--danger)_10%,transparent)]',
    pending: 'border-dashed border-border bg-transparent',
    off: 'border-dashed border-line bg-transparent opacity-55',
  }
  const subTone = state === 'needs' ? 'text-orange' : state === 'problem' ? 'text-danger' : 'text-subtle'
  return (
    <div data-focus={focus ? '' : undefined} className={cx('absolute flex items-center gap-3 rounded-lg border px-3.5', states[state])} style={{ left: rem(x), top: rem(y), width: rem(STEP_W), height: rem(STEP_H) }}>
      <span className="grid size-8 shrink-0 place-items-center rounded-md bg-raised text-subtle [&_svg]:size-4">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-[0.6875rem] uppercase leading-4 tracking-[0.08em] text-faint">{kind}</span>
        <span className="block truncate text-ui font-medium">{title}</span>
        <span className={cx('block truncate text-tag', subTone)}>{sub}</span>
      </span>
      {dot && <Dot tone={dot} />}
    </div>
  )
}

function AddDot({ x, y, active }: { x: number; y: number; active?: boolean }) {
  return (
    <span className={cx('absolute grid size-5 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border text-subtle', active ? 'border-foreground bg-foreground text-background' : 'border-border bg-solid')} style={{ left: rem(x), top: rem(y) }}>
      <Plus className="size-3" />
    </span>
  )
}

function Ref({ children }: { children: ReactNode }) {
  return <span className="mx-0.5 inline-flex h-5 items-center rounded-sm bg-raised px-1.5 align-baseline text-tag text-foreground ring-1 ring-inset ring-border">{children}</span>
}

function Tools({ run }: { run?: boolean }) {
  const b = 'grid size-8 place-items-center rounded-md text-subtle hover:bg-raised hover:text-foreground [&_svg]:size-4'
  return (
    <Glass className="pointer-events-auto absolute bottom-10 left-2 z-10 flex items-center gap-0.5 p-1 max-md:hidden">
      {!run && <><button aria-label="Undo" className={b}><Undo2 /></button><button aria-label="Redo" className={b}><Redo2 /></button><span className="mx-1 h-5 w-px bg-line" /></>}
      <button aria-label="Zoom out" className={b}><Minus /></button>
      <span className="w-11 text-center text-tag text-subtle">100%</span>
      <button aria-label="Zoom in" className={b}><Plus /></button>
      <button aria-label="Fit to screen" className={b}><Maximize2 /></button>
    </Glass>
  )
}

const Sep = ({ className }: { className?: string }) => <span className={'text-faint ' + (className ?? '')}>/</span>
const crumb = (name: string) => <><a href={to('library')}>Library</a><Sep /><span className="max-md:hidden">Workflows</span><Sep className="max-md:hidden" /><span>{name}</span></>

type Phase = 'edit' | 'run' | 'failed'

function LeadWorld({ selected, phase = 'edit', picker }: { selected?: 'if' | 'ask' | 'start'; phase?: Phase; picker?: boolean }) {
  const box: Box = [-16, -16, 1152, 440]
  const run = phase !== 'edit'
  const pick = (id: string, fallback: StepState): StepState => (selected === id ? 'selected' : fallback)
  const wireDone = run ? 'stroke-[var(--subtle)]' : undefined
  return (
    <World box={box}>
      <Wires box={box}>
        <path d="M280 38 H336" className={wireDone} />
        <path d="M616 38 H672" className={wireDone} />
        <path d="M812 76 V104 Q812 116 800 116 H656 Q644 116 644 128 V160" className={wireDone} />
        <path d="M812 104 Q812 116 824 116 H968 Q980 116 980 128 V160" className={run ? undefined : undefined} strokeDasharray={run ? '2 5' : undefined} />
        <path d="M644 236 V264 Q644 276 632 276 H488 Q476 276 476 288 V320" className={phase === 'failed' ? wireDone : undefined} strokeDasharray={phase === 'run' ? '2 5' : undefined} />
        <path d="M644 264 Q644 276 656 276 H800 Q812 276 812 288 V320" strokeDasharray={run ? '2 5' : undefined} />
      </Wires>
      <Step x={0} y={0} kind="When" icon={<FileText />} title="Talk to sales form is filled in" sub={run ? 'Acme Corp · 09:12' : 'Form · 6 fields'} dot={run ? 'ok' : undefined} />
      <Step x={336} y={0} kind="Agent" icon={<Bot />} title="Research the company" sub={run ? 'Done in 2 min · $0.18' : 'Researcher · Claude Sonnet 5.5'} dot={run ? 'ok' : undefined} />
      <Step x={672} y={0} kind="If" icon={<Split />} title="Deal looks over $10,000" sub={run ? 'Yes: about $48,000' : '2 paths · Yes, No'} state={pick('if', 'plain')} dot={run ? 'ok' : undefined} focus={selected === 'if'} />
      <Step x={504} y={160} kind="Ask a person" icon={<UserRound />} title="Ask Dana: take this lead?" sub={phase === 'run' ? 'Waiting for Dana · 22 h left' : phase === 'failed' ? 'Dana said Yes · 10:41' : 'Yes or No · default No in 1 day'} state={phase === 'run' ? 'needs' : pick('ask', 'plain')} dot={phase === 'run' ? 'needs' : phase === 'failed' ? 'ok' : undefined} focus={selected === 'ask' || phase === 'run'} />
      <Step x={840} y={160} kind="App" icon={<Globe />} title="Add to HubSpot newsletter" sub={run ? 'Skipped: the deal was big' : 'Connect HubSpot to finish this'} state={run ? 'off' : 'problem'} dot={run ? undefined : undefined} />
      <Step x={336} y={320} kind="Start a workflow" icon={<Workflow />} title="Start Enterprise onboarding" sub={phase === 'failed' ? 'Could not start: no access' : run ? 'Next if Dana says Yes' : 'Customer Success · waits for it'} state={phase === 'failed' ? 'problem' : run ? 'pending' : pick('start', 'plain')} focus={selected === 'start' || phase === 'failed'} />
      <Step x={672} y={320} kind="Message" icon={<Mail />} title="Send the nurture email" sub={run ? (phase === 'failed' ? 'Skipped: Dana said Yes' : 'Next if Dana says No') : 'Email · from sales@'} state={phase === 'failed' ? 'off' : run ? 'pending' : 'plain'} />
      <CanvasLabel x={680} y={104}>Yes</CanvasLabel>
      <CanvasLabel x={880} y={104}>No</CanvasLabel>
      <CanvasLabel x={520} y={264}>Yes</CanvasLabel>
      <CanvasLabel x={664} y={264}>No, or no answer in 1 day</CanvasLabel>
      {!run && <><AddDot x={308} y={38} /><AddDot x={644} y={38} active={picker} /><AddDot x={476} y={400} /><AddDot x={812} y={400} /></>}
    </World>
  )
}

function BuildHeading({ note, tone }: { note: string; tone?: DotTone }) {
  return (
    <Heading eyebrow="Workflow · Sales · Draft of version 3" title="Qualify inbound leads" note={note} tone={tone}>
      <Readout value="7" label="Steps" />
      <Readout value="4" label="Paths" />
      <Readout value="1" label="Person asked" />
      <Readout value="1" unit="to fix" label="Needs setup" />
    </Heading>
  )
}

function Versions() {
  return (
    <Dock label="Try this draft once" title="Draft of version 3" sub="Saved a moment ago · Undo with ⌘Z">
      <Stops stops={[{ label: 'v1', state: 'past' }, { label: 'v2 live', state: 'current' }, { label: 'v3 draft', state: 'draft' }]} />
    </Dock>
  )
}

function Frame(props: { crumbName: string; world: ReactNode; heading: ReactNode; panels: ReactNode; panelsTitle: ReactNode; panelsNeed?: boolean; dock: ReactNode; actions?: ReactNode; openSheet?: boolean }) {
  const { crumbName, actions, ...rest } = props
  return <CanvasFrame {...rest} {...rail()} active="library" crumb={crumb(crumbName)} searchLabel="Search steps, workflows or runs" actions={actions ?? <><Button size="sm" variant="outline" className="max-md:hidden">Test run</Button><Button size="sm">Publish</Button></>} />
}

function Canvas({ children, overlay, run }: { children: ReactNode; overlay?: ReactNode; run?: boolean }) {
  return <>{children}<Tools run={run} />{overlay}</>
}

export function BuilderCanvas() {
  return (
    <Frame
      crumbName="Qualify inbound leads"
      heading={<BuildHeading note="One step needs setup before you can publish" tone="needs" />}
      world={<Canvas><LeadWorld selected="if" /></Canvas>}
      panelsTitle={<>Step · If the deal looks over $10,000</>}
      panels={
        <>
          <SidePanel title="If" action={<Tag>Logic</Tag>}>
            <div className="flex flex-col gap-4 pt-1">
              <Field label="Name"><FauxInput value="Deal looks over $10,000" /></Field>
              <div className="flex flex-col gap-2">
                <span className="text-ui font-medium">Go down Yes when</span>
                <div className="flex flex-col gap-2">
                  <FauxSelect value={<Ref>Researcher · Deal size</Ref>} />
                  <FauxSelect value="is more than" />
                  <FauxInput value="$10,000" />
                </div>
                <button className="flex min-h-9 items-center gap-2 self-start text-ui text-brand hover:underline"><Plus className="size-4" />And another condition</button>
              </div>
              <div className="flex flex-col gap-2">
                <span className="text-ui font-medium">Paths</span>
                <PanelRow label="Yes">Ask Dana Kim</PanelRow>
                <PanelRow label="No">Add to the HubSpot newsletter</PanelRow>
                <button className="flex min-h-9 items-center gap-2 self-start text-ui text-brand hover:underline"><Plus className="size-4" />Add a path (one per value)</button>
              </div>
              <p className="text-tag leading-[1.125rem] text-subtle">Values from earlier steps appear as chips. Type / in any box to add one. No code needed.</p>
            </div>
          </SidePanel>
          <SidePanel title="Add to the HubSpot newsletter can’t run yet" tone="needs">
            <p className="text-ui leading-5 text-subtle">HubSpot isn’t connected for Sales. Connect it, or turn the step off to publish without it.</p>
            <div className="mt-3 flex flex-wrap gap-2"><Button size="sm" variant="outline">Connect HubSpot</Button><Button size="sm" variant="ghost">Turn the step off</Button></div>
          </SidePanel>
        </>
      }
      panelsNeed
      dock={<Versions />}
    />
  )
}

type PickItem = [icon: ReactNode, name: string, sentence: string]
const pickGroups: [string, PickItem[]][] = [
  ['Agents and apps', [[<Bot />, 'Agent', 'An agent does a task you describe'], [<Globe />, 'HTTP request', 'Call any web address'], [<MessageSquare />, 'Send a message', 'Slack, Teams or email'], [<FileText />, 'Write a document', 'Fill a doc from a template']]],
  ['Logic', [[<Split />, 'If', 'Two paths: yes or no'], [<SquareKanban />, 'Switch', 'One path per value'], [<Hourglass />, 'Wait', 'For a time, or until something happens']]],
  ['People and workflows', [[<UserRound />, 'Ask a person', 'Yes, no or a choice, with a deadline'], [<Workflow />, 'Start a workflow', 'Hand off to another team’s workflow']]],
]

function Picker() {
  return (
    <>
      <div className="fixed inset-0 z-30 bg-background/50 md:hidden" />
      <Glass className="pointer-events-auto z-40 flex flex-col overflow-hidden max-md:fixed max-md:inset-x-2 max-md:bottom-[calc(4.5rem+env(safe-area-inset-bottom))] max-md:max-h-[70dvh] md:absolute md:left-[38%] md:top-6 md:w-[25rem]">
        <div className="flex items-center gap-2 border-b border-line px-3 py-2">
          <Search className="size-4 shrink-0 text-subtle" />
          <span className="min-w-0 flex-1 text-body">Add a step after <span className="text-subtle">Research the company</span></span>
          <button aria-label="Close" className="grid size-9 place-items-center rounded-md text-subtle hover:bg-raised"><X className="size-4" /></button>
        </div>
        <div className="px-3 pt-3"><SearchField placeholder="Search 64 steps and apps" kbd="/" /></div>
        <div className="flex gap-1.5 overflow-x-auto px-3 pt-3 [scrollbar-width:none]">
          {['All', 'Agents', 'Apps', 'Logic', 'People', 'Workflows'].map((c, i) => <span key={c} className={cx('inline-flex h-7 shrink-0 items-center rounded-full px-3 text-tag', i === 0 ? 'bg-foreground text-background' : 'bg-raised text-subtle ring-1 ring-inset ring-border')}>{c}</span>)}
        </div>
        <div className="min-h-0 overflow-y-auto px-1.5 pt-2 pb-2">
          {pickGroups.map(([group, items]) => (
            <div key={group} className="pb-1">
              <div className="px-2 pt-2 pb-1 text-[0.6875rem] uppercase tracking-[0.08em] text-faint">{group}</div>
              {items.map(([icon, name, sentence], i) => (
                <div key={name} className={cx('flex min-h-11 items-center gap-3 rounded-md px-2', group === 'People and workflows' && i === 0 ? 'bg-raised' : 'hover:bg-raised')}>
                  <span className="grid size-7 shrink-0 place-items-center rounded-md bg-raised text-subtle ring-1 ring-inset ring-border [&_svg]:size-4">{icon}</span>
                  <span className="min-w-0 flex-1"><span className="block text-ui font-medium">{name}</span><span className="block truncate text-tag text-subtle">{sentence}</span></span>
                  {group === 'People and workflows' && i === 0 && <Kbd>↵</Kbd>}
                </div>
              ))}
            </div>
          ))}
        </div>
        <div className="flex items-center gap-3 border-t border-line px-3 py-2 text-tag text-subtle"><span className="flex items-center gap-1.5"><Kbd>↑</Kbd><Kbd>↓</Kbd> to move</span><span className="flex items-center gap-1.5"><Kbd>↵</Kbd> to add</span><span className="ml-auto max-md:hidden">Or drag a step onto the canvas</span></div>
      </Glass>
    </>
  )
}

export function BuilderPicker() {
  return (
    <Frame
      crumbName="Qualify inbound leads"
      heading={<BuildHeading note="One step needs setup before you can publish" tone="needs" />}
      world={<Canvas overlay={<Picker />}><LeadWorld picker /></Canvas>}
      panelsTitle={<>Workflow settings</>}
      panels={
        <SidePanel title="Workflow settings">
          <PanelRow label="Team">Sales</PanelRow>
          <PanelRow label="Owner">Dana Kim</PanelRow>
          <PanelRow label="Runs as">Sales team access</PanelRow>
          <PanelRow label="Budget per run">$1.00</PanelRow>
          <p className="mt-3 text-tag leading-[1.125rem] text-subtle">Click a step to change it. Click a + on a line to add a step there.</p>
        </SidePanel>
      }
      dock={<Versions />}
    />
  )
}

export function BuilderAsk() {
  return (
    <Frame
      crumbName="Qualify inbound leads"
      openSheet
      heading={<BuildHeading note="One step needs setup before you can publish" tone="needs" />}
      world={<Canvas><LeadWorld selected="ask" /></Canvas>}
      panelsTitle={<>Step · Ask Dana Kim</>}
      panels={
        <SidePanel title="Ask a person" action={<Tag>People</Tag>}>
          <div className="flex flex-col gap-4 pt-1">
            <Field label="Who answers" help="Or pick a role, such as Account executive on duty."><FauxSelect lead={<Initials name="Dana Kim" />} value="Dana Kim · Sales" /></Field>
            <Field label="Question"><FauxInput tall value={<>A lead from <Ref>Form · Company</Ref> looks worth about <Ref>Researcher · Deal size</Ref>. Take it?</>} /></Field>
            <div className="flex flex-col gap-2">
              <span className="text-ui font-medium">Answers</span>
              <div className="flex flex-wrap gap-2"><Tag className="!h-7 px-2.5">Yes</Tag><Tag className="!h-7 px-2.5">No</Tag><button className="inline-flex h-7 items-center gap-1.5 rounded-sm px-2 text-tag text-brand hover:underline"><Plus className="size-3.5" />Add a choice</button></div>
              <span className="text-meta text-subtle">Each answer is a path on the canvas.</span>
            </div>
            <Field label="Ask in"><div className="flex flex-wrap gap-2">{['Inbox', 'Slack', 'Email'].map((c, i) => <Tag key={c} tone={i < 2 ? 'brand' : 'neutral'} className="!h-7 px-2.5">{i < 2 && <CircleCheck className="mr-1.5 size-3.5" />}{c}</Tag>)}</div></Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="If no answer in"><FauxSelect lead={<Clock />} value="1 day" /></Field>
              <Field label="Then take"><FauxSelect value="No" /></Field>
            </div>
            <p className="text-tag leading-[1.125rem] text-subtle">Dana gets a reminder after 4 hours. The run waits and costs nothing while it waits.</p>
          </div>
        </SidePanel>
      }
      dock={<Versions />}
    />
  )
}

export function BuilderStart() {
  return (
    <Frame
      crumbName="Qualify inbound leads"
      openSheet
      heading={<BuildHeading note="One step needs setup before you can publish" tone="needs" />}
      world={<Canvas><LeadWorld selected="start" /></Canvas>}
      panelsTitle={<>Step · Start Enterprise onboarding</>}
      panels={
        <>
          <SidePanel title="Start a workflow" action={<Tag>Workflows</Tag>}>
            <div className="flex flex-col gap-4 pt-1">
              <Field label="Workflow" help="Owned by Customer Success. It runs with their access, not yours."><FauxSelect lead={<Workflow />} value="Enterprise onboarding · version 4" /></Field>
              <div className="flex flex-col gap-1">
                <span className="text-ui font-medium">Pass these in</span>
                <PanelRow label="Company (text)"><Ref>Form · Company</Ref></PanelRow>
                <PanelRow label="Contact (email)"><Ref>Form · Email</Ref></PanelRow>
                <PanelRow label="Deal size (money)"><Ref>Researcher · Deal size</Ref></PanelRow>
                <PanelRow label="Notes (text, optional)"><span className="text-faint">Not set</span></PanelRow>
              </div>
              <Field label="Then"><FauxSelect lead={<Hourglass />} value="Wait for it to finish" /></Field>
            </div>
          </SidePanel>
          <SidePanel title="No loops" tone="ok">
            <p className="text-ui leading-5 text-subtle">Enterprise onboarding never starts Qualify inbound leads. This chain is 2 workflows deep; the limit is 5.</p>
          </SidePanel>
        </>
      }
      dock={<Versions />}
    />
  )
}

function RunFrame({ failed }: { failed?: boolean }) {
  return (
    <Frame
      crumbName={failed ? 'Run 129 · Globex' : 'Run 128 · Acme Corp'}
      openSheet
      actions={failed ? <><Button size="sm" variant="outline" className="max-md:hidden">Edit workflow</Button><Button size="sm">Retry this step</Button></> : <><Button size="sm" variant="outline" className="max-md:hidden">Edit workflow</Button><Button size="sm" variant="outline">Stop run</Button></>}
      heading={
        failed ? (
          <Heading eyebrow="Run 129 · Qualify inbound leads · version 2" title="Stopped at Start Enterprise onboarding" tone="needs" note="Sales can’t start Customer Success workflows. Ask an owner to allow it, then retry.">
            <Readout value="1 h 32" unit="min" label="Elapsed" />
            <Readout value="4" unit="of 6" label="Steps done" />
            <Readout value="$0.21" label="Spent" />
          </Heading>
        ) : (
          <Heading eyebrow="Run 128 · Qualify inbound leads · version 2" title="Waiting for Dana Kim to answer" tone="needs" note="Asked in Slack and Inbox at 09:15. No answer by 09:15 tomorrow means No.">
            <Readout value="2 h 04" unit="min" label="Elapsed" />
            <Readout value="3" unit="of 6" label="Steps done" />
            <Readout value="$0.18" label="Spent" />
          </Heading>
        )
      }
      world={<Canvas run><LeadWorld phase={failed ? 'failed' : 'run'} /></Canvas>}
      panelsNeed
      panelsTitle={<><Dot tone="needs" />{failed ? 'Why it stopped' : 'Waiting for Dana Kim'}</>}
      panels={
        failed ? (
          <>
            <SidePanel title="Why it stopped" tone="needs">
              <p className="text-ui leading-5 text-subtle">Start Enterprise onboarding needs Sales to be allowed to start Customer Success workflows. Nothing after it ran.</p>
              <div className="mt-3 flex flex-wrap gap-2"><Button size="sm">Retry this step</Button><Button size="sm" variant="outline">Ask an owner</Button></div>
            </SidePanel>
            <SidePanel title="What happened">
              <PanelRow label="Form filled in">09:12</PanelRow>
              <PanelRow label="Research the company">$0.18 · 2 min</PanelRow>
              <PanelRow label="Deal over $10,000">Yes</PanelRow>
              <PanelRow label="Dana Kim answered">Yes · 10:41</PanelRow>
            </SidePanel>
          </>
        ) : (
          <>
            <SidePanel title="Waiting for Dana Kim" tone="needs">
              <p className="text-ui leading-5 text-subtle">“A lead from Acme Corp looks worth about $48,000. Take it?”</p>
              <p className="mt-2 text-tag text-subtle">Asked 2 h ago · reminder sent at 13:15</p>
              <div className="mt-3 flex flex-wrap gap-2"><Button size="sm" variant="outline">Remind Dana</Button><Button size="sm" variant="ghost">Answer for Dana</Button></div>
            </SidePanel>
            <SidePanel title="Runs it starts">
              <p className="text-ui leading-5 text-subtle">If Dana says Yes, this run starts Enterprise onboarding for Customer Success and links to it here.</p>
            </SidePanel>
          </>
        )
      }
      dock={
        <Dock label="Replay this run" title={failed ? '1 h 32 min, stopped' : '2 h 04 min, waiting'} sub="Started by the Talk to sales form">
          <Lanes total={failed ? 96 : 130} unit="min" now={failed ? 92 : 124} ticks={failed ? [0, 30, 60, 90] : [0, 30, 60, 90, 120]} lanes={failed ? [{ label: 'Form', from: 0, to: 0.6 }, { label: 'Researcher', from: 0.6, to: 3 }, { label: 'If', from: 3, to: 3.4 }, { label: 'Dana Kim', from: 3.4, to: 89 }, { label: 'Start', from: 89, to: 92, needs: true }] : [{ label: 'Form', from: 0, to: 0.6 }, { label: 'Researcher', from: 0.6, to: 3 }, { label: 'If', from: 3, to: 3.4 }, { label: 'Dana Kim', from: 3.4, to: 124, needs: true }]} />
        </Dock>
      }
    />
  )
}

export const BuilderRun = () => <RunFrame />
export const BuilderRunFailed = () => <RunFrame failed />

const triggers: [ReactNode, string, string][] = [
  [<FileText />, 'A form is filled in', 'Your own form or Typeform'],
  [<CalendarClock />, 'On a schedule', 'Every weekday at 9:00, say'],
  [<Webhook />, 'A webhook arrives', 'Any app that can call a web address'],
  [<SquareKanban />, 'An issue changes', 'Linear, Jira or GitHub'],
  [<Mail />, 'An email arrives', 'At an address Bakery gives you'],
  [<UserRound />, 'Someone starts it', 'From Bakery, Slack or another workflow'],
]

export function BuilderEmpty() {
  return (
    <Frame
      crumbName="Untitled workflow"
      actions={<Button size="sm" disabled>Publish</Button>}
      heading={
        <Heading eyebrow="Workflow · Sales · New" title="Untitled workflow" note="Pick what starts it. You can change anything later." tone="idle">
          <Readout value="0" label="Steps" />
        </Heading>
      }
      world={
        <div className="absolute inset-0 overflow-y-auto py-2">
          <Glass className="mx-auto flex w-full max-w-[40rem] flex-col p-5 max-md:p-4">
            <div className="text-title font-medium">What starts this workflow?</div>
            <p className="mt-1 text-ui text-subtle">Every workflow begins with one trigger. Then you add steps under it.</p>
            <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
              {triggers.map(([icon, name, sub]) => (
                <button key={name} className="flex min-h-14 items-center gap-3 rounded-lg border border-border bg-solid px-3 text-left hover:bg-raised">
                  <span className="grid size-8 shrink-0 place-items-center rounded-md bg-raised text-subtle [&_svg]:size-4">{icon}</span>
                  <span className="min-w-0"><span className="block text-ui font-medium">{name}</span><span className="block truncate text-tag text-subtle">{sub}</span></span>
                </button>
              ))}
            </div>
            <div className="my-4 flex items-center gap-3 text-tag text-faint"><span className="h-px flex-1 bg-line" />or<span className="h-px flex-1 bg-line" /></div>
            <label data-input className="flex min-h-11 items-center gap-2 rounded-lg border border-input pl-3 pr-1 text-ui text-faint max-md:text-[1rem]">
              <Sparkles className="size-4 shrink-0 text-subtle" />
              <span className="min-w-0 flex-1 truncate">Describe it: “When a big lead comes in, ask Dana, then…”</span>
              <span className="grid size-8 place-items-center rounded-full border border-border text-subtle"><ArrowUp className="size-4" /></span>
            </label>
            <a href={to('wf-templates')} className="mt-3 inline-flex min-h-10 items-center gap-2 self-start text-ui text-brand hover:underline"><LayoutTemplate className="size-4" />Start from one of 24 templates</a>
          </Glass>
        </div>
      }
      panelsTitle={<>How workflows work</>}
      panels={
        <SidePanel title="How workflows work">
          <ol className="flex flex-col gap-3 text-ui leading-5 text-subtle">
            <li><span className="text-foreground">1. A trigger starts it.</span> A form, a schedule, an issue or a person.</li>
            <li><span className="text-foreground">2. Steps run in order.</span> Agents, apps, messages and documents.</li>
            <li><span className="text-foreground">3. Paths split it.</span> If, Switch, Wait and Ask a person choose the way.</li>
            <li><span className="text-foreground">4. Test, then publish.</span> Runs show on this same canvas.</li>
          </ol>
        </SidePanel>
      }
      dock={<Dock label="Nothing to replay yet" title="No versions yet" sub="Your first publish makes version 1"><Stops stops={[{ label: 'v1 draft', state: 'draft' }]} /></Dock>}
    />
  )
}

type Template = { team: string; title: string; sentence: string; icons: ReactNode[]; steps: number; people?: number }
const templates: Template[] = [
  { team: 'Sales', title: 'Qualify inbound leads', sentence: 'Research each lead, ask an account executive about big ones, start onboarding.', icons: [<FileText />, <Bot />, <Split />, <UserRound />], steps: 7, people: 1 },
  { team: 'Sales', title: 'Follow up after a demo', sentence: 'Draft a recap from the call notes, send it, remind the owner in 3 days.', icons: [<CalendarClock />, <Bot />, <Mail />, <Hourglass />], steps: 5 },
  { team: 'Support', title: 'Triage new tickets', sentence: 'Tag and route each ticket, answer the easy ones, escalate the rest to a person.', icons: [<Webhook />, <Bot />, <SquareKanban />, <UserRound />], steps: 6, people: 1 },
  { team: 'Support', title: 'Refund over $200', sentence: 'Check the order, ask a lead to approve, then refund and tell the customer.', icons: [<FileText />, <Globe />, <UserRound />, <Mail />], steps: 5, people: 1 },
  { team: 'Marketing', title: 'Launch a feature', sentence: 'When a feature ships, ask if it needs a video, start the docs workflow.', icons: [<SquareKanban />, <UserRound />, <Bot />, <Workflow />], steps: 6, people: 1 },
  { team: 'Marketing', title: 'Weekly content digest', sentence: 'Every Friday, gather what shipped and draft a newsletter for review.', icons: [<CalendarClock />, <Bot />, <FileText />, <UserRound />], steps: 4, people: 1 },
  { team: 'Finance', title: 'Approve an expense', sentence: 'Read the receipt, check the policy, ask a manager above $500, file it.', icons: [<Mail />, <Bot />, <Split />, <UserRound />], steps: 6, people: 1 },
  { team: 'Finance', title: 'Chase late invoices', sentence: 'Each morning, find overdue invoices, send a polite reminder, flag 30 days.', icons: [<CalendarClock />, <Globe />, <Mail />, <Split />], steps: 5 },
  { team: 'Engineering', title: 'Plan, build, review, ship', sentence: 'An agent plans and builds, another reviews, a person approves the merge.', icons: [<SquareKanban />, <Bot />, <Bot />, <UserRound />], steps: 7, people: 1 },
]

export function BuilderTemplates() {
  return (
    <BakeryShell active="library">
      <Page
        rail={
          <>
            <Panel className="px-[1.3125rem] pt-4 pb-4">
              <PanelHead title="Build your own" />
              <p className="mt-2 text-ui leading-5 text-subtle">Start from a blank canvas, or describe what should happen and Bakery drafts the steps.</p>
              <div className="mt-4 flex flex-wrap gap-2"><Button size="sm" asChild><a href={to('wf-empty')}><Plus />Blank workflow</a></Button><Button size="sm" variant="outline"><Sparkles />Describe it</Button></div>
            </Panel>
            <Panel className="px-[1.3125rem] pt-4 pb-4">
              <PanelHead title="Every template" />
              <ul className="mt-2 flex flex-col gap-2 text-ui leading-5 text-subtle">
                <li>Opens as your own draft. Nothing runs until you publish.</li>
                <li>Asks you to connect any app it needs.</li>
                <li>Reads as plain sentences you can change.</li>
              </ul>
            </Panel>
          </>
        }
      >
        <Crumb icon={<LayoutTemplate />}><a href={to('library')} className="text-subtle">Library</a><CrumbSep /><span className="text-subtle">Workflows</span><CrumbSep /><span>Templates</span></Crumb>
        <Hero title="Start from a template">Ready-made workflows for every team. Pick one, change what you need, publish.</Hero>
        <SectionTitle actions={<SearchField placeholder="Search templates" className="w-[15rem] max-md:w-full" />}>
          <span className="max-md:hidden">24 templates</span><span className="md:hidden">Templates</span>
        </SectionTitle>
        <div className="-mt-1 mb-4 overflow-x-auto [scrollbar-width:none] [&_button]:whitespace-nowrap"><Segmented items={['All teams', 'Sales', 'Support', 'Marketing', 'Finance', 'Engineering', 'People']} active="All teams" /></div>
        <div className="grid grid-cols-1 gap-[0.8125rem] md:grid-cols-2 xl:grid-cols-3">
          {templates.map((t) => (
            <a key={t.title} href={to('wf-canvas')} className="block">
              <Panel className="flex h-full flex-col px-4 pt-4 pb-4 hover:bg-raised/40">
                <div className="flex items-center gap-1.5 text-subtle">
                  {t.icons.map((icon, i) => <span key={i} className="flex items-center gap-1.5">{i > 0 && <span className="h-px w-3 bg-faint/60" />}<span className="grid size-7 place-items-center rounded-md bg-raised ring-1 ring-inset ring-border [&_svg]:size-3.5">{icon}</span></span>)}
                  <Tag className="ml-auto">{t.team}</Tag>
                </div>
                <div className="mt-4 text-body font-medium">{t.title}</div>
                <p className="mt-1 text-meta leading-5 text-subtle">{t.sentence}</p>
                <div className="mt-auto flex items-center gap-3 pt-4 text-tag text-faint">{t.steps} steps{t.people ? <><span>·</span><span className="text-orange">Asks a person</span></> : null}<span className="ml-auto text-brand">Use template</span></div>
              </Panel>
            </a>
          ))}
        </div>
        <div className="mt-5 flex items-center gap-2 text-ui text-subtle"><CircleSlash className="size-4" />Missing one for your team? <TextLink>Describe it instead</TextLink></div>
      </Page>
    </BakeryShell>
  )
}
