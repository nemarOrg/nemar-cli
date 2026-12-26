/**
 * `nemar backend list` and `nemar backend show <name>`: the backends this CLI reads datasets from,
 * as each one describes itself (ADR 0197). The list, what each is called and when it is asked are
 * the resolver's (`src/lib/backends.ts`); this file only prints.
 *
 * What is printed of a backend that could be read is what the contract's parser returned, whose
 * every string is printable ASCII. A backend that could not be read is called by its host, and
 * nothing it claims is shown. Standard output holds the answer and nothing else, so it can be
 * piped; every reason goes to standard error, except in `--json`, whose rows carry their own.
 */

import chalk from "chalk";
import { Command } from "commander";
import type { BackendDatasetIds } from "../../shared/contract/backend.js";
import {
  type Backend,
  BackendError,
  type DescribedBackend,
  apiKeyFor,
  backendLabel,
  requireUsable,
  resolveBackends,
  selectBackend,
  sharedNames,
} from "../lib/backends.js";
import { maskUserinfo, rejectedDataHostEntries } from "../lib/data-hosts.js";
import { markReportedExit } from "../lib/debug-log.js";
import { writeJson, writeUntrustedJson } from "../lib/json-output.js";
import { clip } from "../lib/terminal-text.js";

interface JsonOption {
  json?: boolean;
}

/** Prints a backend stop on standard error and makes the exit code 1. */
export function reportBackendError(error: BackendError): void {
  console.error(chalk.red(`Error: ${error.message}`));
  for (const hint of error.hints) console.error(chalk.dim(`  ${hint}`));
  // The backend's answer, or its silence, is the command's answer: nothing to file a bug about.
  markReportedExit();
  process.exitCode = 1;
}

/** Says which entries of `NEMAR_DATA_HOSTS` were ignored, on standard error. */
export function warnRejectedDataHosts(): void {
  for (const entry of rejectedDataHostEntries()) {
    console.error(
      chalk.yellow(
        `  Ignoring NEMAR_DATA_HOSTS entry ${clip(maskUserinfo(entry), 60)}: not an https origin, or a production host while the API is not production.`,
      ),
    );
  }
}

const STATUS_TEXT = {
  available: "",
  unavailable: "unavailable",
  not_asked: "not asked (signed out)",
} as const;

/** One backend as `backend list --json` prints it. */
function rowOf(backend: Backend) {
  const { name, origin, descriptor, refusal } = backend;
  const status: keyof typeof STATUS_TEXT =
    refusal === null ? "available" : refusal.kind === "signed_out" ? "not_asked" : "unavailable";
  return {
    name,
    origin,
    status,
    reason: refusal?.sentence ?? null,
    contract_version: descriptor?.contract_version ?? null,
    api_version: descriptor?.api_version ?? null,
    capabilities: descriptor?.capabilities ?? [],
    credential: apiKeyFor(backend) === null ? ("none" as const) : ("api_key" as const),
  };
}

function printTable(backends: readonly Backend[]): void {
  const lines = [["NAME", "ORIGIN", "CONTRACT", "API", "CREDENTIAL", "CAPABILITIES"]];
  for (const backend of backends) {
    const row = rowOf(backend);
    const label = backendLabel(backend);
    lines.push(
      row.status === "available"
        ? [
            label,
            row.origin,
            row.contract_version ?? "",
            row.api_version ?? "",
            row.credential === "api_key" ? "api key" : "none",
            row.capabilities.join(", "),
          ]
        : [label, row.origin, STATUS_TEXT[row.status]],
    );
  }
  // The last cell of a row is not padded and takes no width, so the text of a backend that was not
  // read does not widen the column it starts in.
  const widths = [0, 1, 2, 3, 4].map((column) =>
    Math.max(
      ...lines.map((cells) => (column < cells.length - 1 ? (cells[column]?.length ?? 0) : 0)),
    ),
  );
  for (const [index, cells] of lines.entries()) {
    const text = cells
      .map((cell, column) => cell.padEnd(widths[column] ?? 0))
      .join("  ")
      .trimEnd();
    console.log(index === 0 ? chalk.dim(text) : text);
  }
}

async function listAction(options: JsonOption): Promise<void> {
  warnRejectedDataHosts();
  let backends: Backend[];
  try {
    backends = await resolveBackends();
  } catch (error) {
    if (!(error instanceof BackendError)) throw error;
    reportBackendError(error);
    return;
  }
  if (options.json) {
    await writeJson(backends.map(rowOf), 2);
  } else {
    printTable(backends);
    for (const { refusal } of backends) {
      if (refusal !== null) console.error(chalk.yellow(`  ${refusal.sentence}`));
    }
  }
  for (const clash of sharedNames(backends)) reportBackendError(clash);
  // A signed-out run never asks a data host, so one that was not asked is no failure.
  if (backends.some(({ refusal }) => refusal !== null && refusal.kind !== "signed_out")) {
    markReportedExit();
    process.exitCode = 1;
  }
}

/** `nm, xx + 6 digits`, or `2 or 3 letters + 6 digits, never nm, xx`. */
function idsText(ids: BackendDatasetIds): string {
  if ("prefixes" in ids) return `${ids.prefixes.join(", ")} + ${ids.digits} digits`;
  const excluded = ids.excluded_prefixes ?? [];
  const never = excluded.length > 0 ? `, never ${excluded.join(", ")}` : "";
  return `${ids.prefix_lengths.join(" or ")} letters + ${ids.digits} digits${never}`;
}

async function showAction(name: string, options: JsonOption): Promise<void> {
  warnRejectedDataHosts();
  let backend: Backend & DescribedBackend;
  try {
    const selected = await selectBackend(name);
    backend = selected.descriptor === null ? requireUsable(selected) : selected;
  } catch (error) {
    if (!(error instanceof BackendError)) throw error;
    reportBackendError(error);
    return;
  }
  // It described itself, so there is an answer to show even if this CLI has no credential for it.
  if (backend.refusal !== null) console.error(chalk.yellow(`  ${backend.refusal.sentence}`));
  if (options.json) {
    await writeUntrustedJson(backend.received, 2);
    return;
  }
  const { descriptor } = backend;
  const rows: [string, string][] = [
    ["Name", descriptor.name],
    ["Origin", backend.origin],
    ["Contract", `${descriptor.contract} ${descriptor.contract_version}`],
    ["API version", descriptor.api_version],
    ["OpenAPI", `${descriptor.openapi.path} (credential: ${descriptor.openapi.auth})`],
    ["Credentials", descriptor.auth.methods.join(", ") || "none that this CLI knows"],
    ["Dataset ids", idsText(descriptor.datasets.ids)],
    ["Capabilities", descriptor.capabilities.join(", ") || "none"],
    ["Agreements", descriptor.agreements.join(", ") || "none"],
  ];
  for (const [label, value] of rows) console.log(`${chalk.dim(label.padEnd(13))} ${value}`);
  console.log(chalk.dim("Routes"));
  for (const [route, path] of Object.entries(descriptor.routes)) {
    console.log(`  ${route.padEnd(13)} ${path}`);
  }
}

export const backendCommand = new Command("backend")
  .description("Show the NEMAR backends this CLI reads datasets from")
  .addHelpText(
    "after",
    `
Description:
  A backend is a NEMAR service that holds datasets and describes itself: what
  it is called, which dataset ids are its own and what it serves. The first is
  the NEMAR API your account uses; an authenticated NEMAR data host that goes
  with it is another. 'nemar dataset clone', 'list', 'search' and 'status'
  take --backend <name> to read from one.

  The list is the CLI's own, and your API key goes only to backends on it.
  NEMAR_DATA_HOSTS adds https origins, for staging.

Examples:
  $ nemar backend list
  $ nemar backend show nemar`,
  );

backendCommand
  .command("list")
  .description("List the backends, their versions and what each one serves")
  .option("--json", "Print the list as JSON")
  .addHelpText(
    "after",
    `
Description:
  One row per backend. CREDENTIAL says whether the CLI sends your API key there.
  Signed out, a data host is not asked anything, and its row says so.

  Exits 1 when a backend that was asked is unavailable, or when two go by one
  name; every row still prints.

Examples:
  $ nemar backend list
  $ nemar backend list --json | jq '.[].name'`,
  )
  .action(listAction);

backendCommand
  .command("show")
  .description("Show how one backend describes itself")
  .argument("<name>", "The backend's name or its origin (see 'nemar backend list')")
  .option("--json", "Print the descriptor as it was received")
  .addHelpText(
    "after",
    `
Examples:
  $ nemar backend show nemar
  $ nemar backend show nemar --json | jq .routes`,
  )
  .action(showAction);
