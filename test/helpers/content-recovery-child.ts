/**
 * One applied content recovery in its own process, for a test that kills it part way
 * (`test/content-recovery-large-object.test.ts`). The configuration is one JSON argument; the
 * AWS environment (the S3 stand-in's profile) is inherited from the test.
 */

import type { RecoveryLimits } from "../../src/lib/content-recovery";
import { recoverDatasetContent } from "../../src/lib/fleet-content-recovery";
import { listExistingObjects } from "../../src/lib/s3-server-copy";

const config = JSON.parse(process.argv[2] ?? "{}") as {
  id: string;
  origin: string;
  workRoot: string;
  region: string;
  limits: RecoveryLimits;
};

const outcome = await recoverDatasetContent(
  config.id,
  () => listExistingObjects("nemar", `${config.id}/objects/`, config.region),
  {
    workRoot: config.workRoot,
    apply: true,
    originUrl: config.origin,
    concurrency: 1,
    limits: config.limits,
  },
);
console.log(JSON.stringify({ action: outcome.action, error: outcome.error ?? null }));
