import * as UI from "@bakery/ui";
import { SimulatorReady } from "./TaskSimulatorReady.tsx";
import {
  SimulatorEmpty,
  SimulatorFailed,
  SimulatorLoadFailed,
  SimulatorLoading,
  SimulatorNeedsSetup,
  SimulatorOffline,
  SimulatorOtherTask,
  SimulatorStarting,
  SimulatorUnavailableView,
} from "./TaskSimulatorViews.tsx";
import { useTaskSimulator } from "./use-task-simulator.ts";

export function TaskSimulatorTool({ taskId }: Readonly<{ taskId: string }>) {
  const simulator = useTaskSimulator(taskId);
  return (
    <UI.Stack gap="none" data-ui-region="tool-simulator">
      <SimulatorPanel simulator={simulator} taskId={taskId} />
    </UI.Stack>
  );
}

function SimulatorPanel(
  { simulator, taskId }: Readonly<{
    simulator: ReturnType<typeof useTaskSimulator>;
    taskId: string;
  }>,
) {
  const { panel, failure, pending, stopping } = simulator;
  const start = () => void simulator.start();
  const stop = () => void simulator.stop();
  switch (panel.kind) {
    case "loading":
      return <SimulatorLoading />;
    case "loadFailed":
      return <SimulatorLoadFailed onRetry={simulator.reload} />;
    case "idle":
    case "stopped":
      return (
        <SimulatorEmpty
          machine={panel.machine}
          started={panel.kind === "stopped"}
          failure={failure}
          pending={pending}
          onStart={start}
        />
      );
    case "starting":
      return (
        <SimulatorStarting
          start={panel.start}
          stopping={stopping}
          onStop={stop}
        />
      );
    case "ready":
      return (
        <SimulatorReady
          taskId={taskId}
          start={panel.start}
          stopping={stopping}
          failure={failure}
          onStop={stop}
        />
      );
    case "failed":
      return (
        <SimulatorFailed
          start={panel.start}
          failure={failure}
          pending={pending}
          onTryAgain={start}
        />
      );
    case "needsSetup":
      return (
        <SimulatorNeedsSetup machine={panel.machine} reason={panel.reason} />
      );
    case "otherTask":
      return (
        <SimulatorOtherTask
          machine={panel.machine}
          busyTaskId={panel.busyTaskId}
        />
      );
    case "offline":
      return <SimulatorOffline machine={panel.machine} />;
    case "unavailable":
      return <SimulatorUnavailableView reason={panel.reason} />;
  }
}
