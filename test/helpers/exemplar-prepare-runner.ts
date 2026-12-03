/**
 * Runs `prepareExemplar` once, in its own process, for test/exemplar-prepare-retry.test.ts.
 *
 * The test builds this process's environment from nothing: the backend is a local stand-in, and
 * git may use the file protocol only, with GitHub's `nemarDatasets` URLs rewritten to local bare
 * repositories, so no run of it reaches GitHub. The dev-bucket remote is a directory special
 * remote configured through the same init-or-enable call the S3 one uses, so no run reaches S3.
 *
 * Arguments (JSON in argv[2]): `xxId`, `sourceId`, `workDir`, `devStore`, and `mirror` when the
 * run makes a mirror fixture, and `expect` to override the fields a resumed dev remote must record. Prints the result as JSON on its last stdout line.
 */

import { prepareExemplar } from "../../src/lib/exemplar-clone";
import { initOrEnableSpecialRemote } from "../../src/lib/git-annex/s3-remote";

const args = JSON.parse(process.argv[2] ?? "{}") as {
  xxId: string;
  sourceId: string;
  workDir: string;
  devStore: string;
  mirror?: string;
  expect?: Record<string, string>;
  /** Use prepare's own S3 dev remote: no injected configure or expectation. */
  s3?: boolean;
};

try {
  const directory = {
    configureDevRemote: (datasetPath: string, name: string) =>
      initOrEnableSpecialRemote(
        datasetPath,
        name,
        ["type=directory", `directory=${args.devStore}`, "encryption=none"],
        {},
      ),
    devRemoteExpect: args.expect ?? { type: "directory", encryption: "none" },
  };
  const result = await prepareExemplar(args.xxId, args.sourceId, {
    workDir: args.workDir,
    ...(args.mirror !== undefined ? { mirror: args.mirror } : {}),
    ...(args.s3 ? {} : directory),
  });
  console.log(JSON.stringify({ ok: true, result }));
} catch (err) {
  console.log(
    JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }),
  );
  process.exit(1);
}
