#!/usr/bin/env bun
/**
 * Runs the backend conformance suite (`shared/contract/backend-conformance/`, ADR 0197) against a live
 * origin. It sends only `GET` and `HEAD`.
 *
 *   bun run scripts/backend-conformance.ts --base <origin> --dataset <id> --unknown <id>
 *
 *   --base     the backend's bare origin, https (http only for this machine)
 *   --dataset  a dataset the backend holds, with a git-tracked and an annexed file
 *   --unknown  an id of the backend's form that it never holds
 *
 * NEMAR_CONFORMANCE_KEY is the API key of a reader of the dataset, and NEMAR_CONFORMANCE_OTHER_KEY that
 * of an account that may not read it. Both are optional: the cases that need one are skipped. They are
 * read from the environment so that no key is on a command line, sent as `Authorization: Bearer` to
 * the backend's own origin alone, and never printed.
 *
 * Prints one line per case (the outcome, the id, the detail) and the counts. Exits 1 when a case
 * fails, 2 for bad arguments, and 0 otherwise: a skipped case is not a failure, and not a pass either.
 */

import { parseArgs } from "node:util";
import {
  type CaseResult,
  type ConformanceCredential,
  runBackendConformance,
} from "../shared/contract/backend-conformance/run.js";

const USAGE =
  "usage: bun run scripts/backend-conformance.ts --base <origin> --dataset <id> --unknown <id>";

/** The longest one request may take, its body included. */
const REQUEST_TIMEOUT_MS = 60_000;

const LOOPBACK_HOSTS: readonly string[] = ["localhost", "127.0.0.1", "[::1]"];

/** Why the arguments are refused. The message never repeats a value: it could be a key. */
class UsageError extends Error {}

interface Arguments {
  base: string;
  dataset: string;
  unknown: string;
}

function readArguments(argv: readonly string[]): Arguments {
  let values: { base?: string; dataset?: string; unknown?: string };
  try {
    ({ values } = parseArgs({
      args: [...argv],
      options: {
        base: { type: "string" },
        dataset: { type: "string" },
        unknown: { type: "string" },
      },
    }));
  } catch {
    throw new UsageError("only --base, --dataset and --unknown are taken, each with a value");
  }
  const { base, dataset, unknown } = values;
  if (!base || !dataset || !unknown) {
    throw new UsageError("--base, --dataset and --unknown are all required");
  }
  const url = URL.canParse(base) ? new URL(base) : null;
  if (url === null || url.origin !== base.replace(/\/$/, "")) {
    throw new UsageError("--base must be a bare origin, as https://api.example.org");
  }
  const local = url.protocol === "http:" && LOOPBACK_HOSTS.includes(url.hostname);
  if (url.protocol !== "https:" && !local) {
    throw new UsageError("--base must be https, or http on this machine");
  }
  return { base: url.origin, dataset, unknown };
}

/** The credential a variable holds, or undefined when it is not set. */
function readKey(
  env: Readonly<Record<string, string | undefined>>,
  name: string,
): ConformanceCredential | undefined {
  const key = env[name];
  if (key === undefined || key === "") return undefined;
  // A key with a stray newline would fail every case that sends it, and say nothing of why.
  if (!/^[!-~]+$/.test(key))
    throw new UsageError(`${name} is not one word of printable characters`);
  return { header: "Authorization", value: `Bearer ${key}` };
}

function report(results: readonly CaseResult[], print: (line: string) => void): void {
  const width = Math.max(...results.map(({ id }) => id.length));
  for (const { outcome, id, detail } of results) {
    print(`${outcome.padEnd("skipped".length)}  ${id.padEnd(width)}  ${detail}`);
  }
  const count = (outcome: CaseResult["outcome"]) =>
    results.filter((result) => result.outcome === outcome).length;
  print(`${count("pass")} passed, ${count("fail")} failed, ${count("skipped")} skipped`);
}

/** The command, with what it reads and writes passed in. Answers the exit status. */
export async function main(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  print: (line: string) => void,
): Promise<number> {
  try {
    const target = readArguments(argv);
    const credential = readKey(env, "NEMAR_CONFORMANCE_KEY");
    const otherCredential = readKey(env, "NEMAR_CONFORMANCE_OTHER_KEY");
    const results = await runBackendConformance({
      ...target,
      fetch: (request) => fetch(request, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }),
      ...(credential === undefined ? {} : { credential }),
      ...(otherCredential === undefined ? {} : { otherCredential }),
    });
    report(results, print);
    return results.some(({ outcome }) => outcome === "fail") ? 1 : 0;
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    print(error.message);
    print(USAGE);
    return 2;
  }
}

if (import.meta.main) {
  process.exit(await main(process.argv.slice(2), process.env, console.log));
}
