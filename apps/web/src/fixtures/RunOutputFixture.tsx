import { useState } from "react";
import { useRouterState } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ShellActiveNavigation } from "../shell/shell-slots.tsx";
import { useShellViewport } from "../app/responsive.ts";
import { TaskSessionView } from "../pages/task-session-view.tsx";
import { TaskRunSectionView } from "../pages/task-run-section-view.tsx";
import { TaskRunStreamView } from "../pages/task-run-stream-view.tsx";
import { ArtifactPane } from "../pages/task-artifact-pane-view.tsx";
import {
  type RunArtifactSummary,
  runOutputFixtureData,
  type RunRevisionSummary,
} from "./run-output-fixture-data.ts";

export { runOutputFixtureStates } from "./run-output-fixture-data.ts";

const SUMMARY_CARD = "gap-3 px-4 py-4 text-sm";

function RevisionSummary(
  { title, baseRevision, candidateRevision, summary, disclaimer, diffLink }:
    RunRevisionSummary,
) {
  return (
    <Card role="region" aria-label={title} className={SUMMARY_CARD}>
      <h2 className="text-base font-medium">{title}</h2>
      <p className="m-0 font-mono text-xs">
        {baseRevision} → {candidateRevision}
      </p>
      <p className="m-0">{summary}</p>
      <p className="m-0 text-xs text-muted-foreground">{disclaimer}</p>
      <div>
        <Button asChild size="sm" variant="outline">
          <a href={diffLink.href}>{diffLink.label}</a>
        </Button>
      </div>
    </Card>
  );
}

function ArtifactSummary(
  { title, name, revision, size, detail }: RunArtifactSummary,
) {
  return (
    <Card role="region" aria-label={title} className={SUMMARY_CARD}>
      <h2 className="text-base font-medium">{title}</h2>
      <p className="m-0 font-medium">{name}</p>
      <p className="m-0 text-xs text-muted-foreground">
        {revision} · {size}
      </p>
      <p className="m-0 text-xs text-muted-foreground">{detail}</p>
      <div className="flex flex-wrap items-center gap-3">
        <Button asChild size="sm" variant="outline">
          <a href="/__fixtures__/artifacts/artifact/default">Open artifact</a>
        </Button>
        <Button asChild size="sm" variant="outline">
          <a href="#artifact">Download</a>
        </Button>
      </div>
    </Card>
  );
}

export function RunOutputFixture() {
  const state = useRouterState({
    select: (router) => router.location.pathname.split("/").at(-1) ?? "default",
  });
  const viewport = useShellViewport();
  const fixture = runOutputFixtureData(state);
  const [version, setVersion] = useState(fixture.inspector.version);
  return (
    <>
      <ShellActiveNavigation id="work" />
      <TaskSessionView
        layout={viewport === "phone" ? "sheet" : "rail"}
        title={fixture.title}
        runHeading={{
          description: fixture.description,
          reference: fixture.reference,
          status: fixture.status,
        }}
        state="ready"
        messages={[]}
        aside={
          <ArtifactPane
            {...fixture.inspector}
            version={version}
            onVersionChange={setVersion}
          />
        }
      >
        <TaskRunSectionView
          title="Current run"
          execution={
            <TaskRunStreamView
              identity={{
                ...fixture.identity,
                notice: fixture.notice && {
                  title: fixture.notice.title,
                  description: fixture.notice.description,
                  action: (
                    <Button variant="secondary">
                      {fixture.notice.actionLabel}
                    </Button>
                  ),
                },
              }}
              output={fixture.output}
            />
          }
          revision={<RevisionSummary {...fixture.revision} />}
          artifacts={<ArtifactSummary {...fixture.artifact} />}
        />
      </TaskSessionView>
    </>
  );
}
