import { registerVerificationRepairCases } from "../helpers/review-repair/plan-cases.ts";
import {
  loopFixtureCloseStep,
  shareLoopFixture,
} from "../helpers/review-repair/loop-world.ts";

shareLoopFixture();
registerVerificationRepairCases();
loopFixtureCloseStep("verification repair cases");
