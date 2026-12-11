/**
 * `nemar derivatives list`, `files` and `get`: read the public derivative store, signed in or not.
 *
 * The store answers JSON listings at `/<dataset>/` and `/<dataset>/<folder>/`, and a file at
 * `/<dataset>/<folder>/<path>` with a redirect to the public object; paths, shapes and words are
 * `shared/contract/derivative-host.ts`. The store is the one that goes with the API in use
 * (`derivativeStoreForApi`), or the one `--store` names. No API key or cookie is ever sent to it:
 * every request here is a bare `fetch` with no credentials.
 *
 * `get` writes each file under `<dir>/<folder>/`, at most four at once, first to a temporary name;
 * the bytes are counted and hashed as they arrive, and only a file whose size and SHA-256 match the
 * listing is renamed into place. A mismatch deletes the temporary file and fails the command. A file
 * already in place with the listed size and digest is skipped.
 */

import { createHash, randomBytes } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { open } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import chalk from "chalk";
import { Command } from "commander";
import { formatBytesCli } from "../../shared/bytes.js";
import {
  DERIVATIVE_HOST_DATASET_FORMAT,
  DERIVATIVE_HOST_FOLDER_FORMAT,
  type DerivativeHostDatasetAnswer,
  type DerivativeHostFile,
  type DerivativeHostFolder,
  type DerivativeHostFolderAnswer,
  UNREVIEWED_CANARY_LABEL,
  derivativeHostDatasetPath,
  derivativeHostFilePath,
  derivativeHostFolderPath,
  isReviewedRetention,
} from "../../shared/contract/derivative-host.js";
import {
  DERIVATIVE_FOLDER_RE,
  RETENTION_CLASSES,
  type RetentionClass,
} from "../../shared/contract/derivatives.js";
import { failMessage } from "../lib/admin-command.js";
import { getApiUrl } from "../lib/api/client.js";
import { dataHostTimeoutMs, describeError, isPermittedTransport } from "../lib/data-hosts.js";
import { derivativeStoreForApi, parseDerivativeStore } from "../lib/derivative-store.js";
import { plain } from "../lib/terminal-text.js";

/** How many files `get` downloads at once. */
export const PARALLEL_DOWNLOADS = 4;

/** How many redirects a file read may follow (the store answers one, to the public object). */
const MAX_REDIRECTS = 5;

/** How long a request may go without progress before it is given up. */
const STALL_MS = 60_000;

/** A dataset id on the store: two letters and six digits. */
const DATASET_ID_RE = /^[a-z]{2}[0-9]{6}$/;

const SHA256_RE = /^[0-9a-f]{64}$/;

interface CommonOptions {
  json?: boolean;
  store?: string;
}

/** A failure that already has the sentence to print, and whether it is the store's own answer. */
class StoreFailure extends Error {
  constructor(
    message: string,
    readonly answered: boolean,
    readonly hint?: string,
  ) {
    super(message);
    this.name = "StoreFailure";
  }
}

/** The store to read, or a failure saying why there is none. */
function resolveStore(option: string | undefined): string {
  if (option !== undefined) {
    const origin = parseDerivativeStore(option);
    if (origin === null) {
      throw new StoreFailure(
        `--store must be an https origin, like https://derivatives.nemar.org; got ${JSON.stringify(option)}.`,
        true,
      );
    }
    return origin;
  }
  let apiUrl: string | null = null;
  try {
    apiUrl = getApiUrl();
  } catch {
    apiUrl = null;
  }
  const store = apiUrl === null ? null : derivativeStoreForApi(apiUrl);
  if (store === null) {
    throw new StoreFailure(
      "This API has no default derivative store.",
      true,
      "Name one with --store, like --store https://derivatives.nemar.org.",
    );
  }
  return store;
}

function checkDataset(raw: string): string {
  if (DATASET_ID_RE.test(raw)) return raw;
  throw new StoreFailure(`"${plain(raw)}" is not a dataset id (like nm000108).`, true);
}

function checkFolder(raw: string): string {
  if (DERIVATIVE_FOLDER_RE.test(raw)) return raw;
  throw new StoreFailure(
    `"${plain(raw)}" is not a derivative folder name; see \`nemar derivatives list <dataset>\`.`,
    true,
  );
}

/**
 * A listed file path as local path segments, or null when it could address anything outside the
 * folder: an empty, `.` or `..` segment, a leading slash, a backslash or a control character.
 */
export function safeRelativePath(path: string): string[] | null {
  if (path === "" || path.startsWith("/") || /[\\\p{Cc}]/u.test(path)) return null;
  const segments = path.split("/");
  if (segments.some((s) => s === "" || s === "." || s === "..")) return null;
  return segments;
}

/** A request with no credentials, a stall timeout, and redirects followed only over https. */
async function storeFetch(
  store: string,
  path: string,
  accept: string,
): Promise<{ response: Response; abort: AbortController; stall: () => void; done: () => void }> {
  const abort = new AbortController();
  const stallMs = dataHostTimeoutMs(STALL_MS);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stall = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => abort.abort(), stallMs);
  };
  const done = () => {
    if (timer !== undefined) clearTimeout(timer);
  };
  let url = new URL(path, store);
  try {
    for (let hop = 0; ; hop++) {
      stall();
      const response = await fetch(url, {
        headers: { Accept: accept },
        redirect: "manual",
        credentials: "omit",
        signal: abort.signal,
      });
      if (response.status < 300 || response.status >= 400 || response.status === 304) {
        return { response, abort, stall, done };
      }
      const location = response.headers.get("location");
      await response.body?.cancel();
      if (location === null || hop >= MAX_REDIRECTS) {
        throw new StoreFailure(
          "The derivative store answered a redirect that cannot be followed.",
          false,
        );
      }
      const next = new URL(location, url);
      if (!isPermittedTransport(next, store) || next.username !== "" || next.password !== "") {
        throw new StoreFailure(
          "The derivative store redirected to an address that is not https.",
          false,
        );
      }
      url = next;
    }
  } catch (error) {
    done();
    if (error instanceof StoreFailure) throw error;
    throw new StoreFailure(
      `The derivative store at ${store} could not be reached (${describeError(error)}).`,
      false,
      "Check your network and try again.",
    );
  }
}

/** The failure for a refusal: the store's word, said as a sentence. */
async function refusal(response: Response, notFound: string): Promise<StoreFailure> {
  const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
  const word = typeof body?.error === "string" ? body.error : undefined;
  if (response.status === 404) {
    return new StoreFailure(
      notFound,
      true,
      "Only stored derivatives of public datasets are listed; the store answers the same for anything else.",
    );
  }
  if (response.status === 503 || word === "unavailable") {
    return new StoreFailure(
      "The derivative store is unavailable now.",
      true,
      "Try again in a minute.",
    );
  }
  if (word === "store_error") {
    return new StoreFailure(
      "The derivative store failed to read its storage.",
      true,
      "Try again later.",
    );
  }
  return new StoreFailure(
    `The derivative store answered ${response.status}${word ? ` (${plain(word)})` : ""}.`,
    false,
  );
}

async function readJson<T>(store: string, path: string, notFound: string): Promise<T> {
  const { response, done } = await storeFetch(store, path, "application/json");
  try {
    if (!response.ok) throw await refusal(response, notFound);
    return (await response.json()) as T;
  } catch (error) {
    if (error instanceof StoreFailure) throw error;
    throw new StoreFailure("The derivative store answered something that is not JSON.", false);
  } finally {
    done();
  }
}

function isFolder(value: unknown): value is DerivativeHostFolder {
  const f = value as Partial<DerivativeHostFolder> | null;
  return (
    typeof f === "object" &&
    f !== null &&
    typeof f.folder === "string" &&
    typeof f.recipe === "string" &&
    typeof f.recipe_version === "string" &&
    typeof f.version === "string" &&
    typeof f.input === "string" &&
    typeof f.retention === "string" &&
    typeof f.reviewed === "boolean" &&
    typeof f.stored_at === "string" &&
    typeof f.object_count === "number" &&
    typeof f.bytes === "number"
  );
}

function isFile(value: unknown): value is DerivativeHostFile {
  const f = value as Partial<DerivativeHostFile> | null;
  return (
    typeof f === "object" &&
    f !== null &&
    typeof f.path === "string" &&
    typeof f.size === "number" &&
    Number.isSafeInteger(f.size) &&
    f.size >= 0 &&
    typeof f.sha256 === "string" &&
    SHA256_RE.test(f.sha256)
  );
}

const unexpected = () =>
  new StoreFailure(
    "The derivative store answered a listing this CLI does not read.",
    false,
    "Update the CLI.",
  );

async function readDataset(store: string, dataset: string): Promise<DerivativeHostDatasetAnswer> {
  const answer = await readJson<DerivativeHostDatasetAnswer>(
    store,
    derivativeHostDatasetPath(dataset),
    `${dataset} has no public derivatives at ${store}.`,
  );
  if (
    answer?.format !== DERIVATIVE_HOST_DATASET_FORMAT ||
    !Array.isArray(answer.folders) ||
    !answer.folders.every(isFolder)
  ) {
    throw unexpected();
  }
  return answer;
}

async function readFolder(
  store: string,
  dataset: string,
  folder: string,
): Promise<DerivativeHostFolderAnswer> {
  const answer = await readJson<DerivativeHostFolderAnswer>(
    store,
    derivativeHostFolderPath(dataset, folder),
    `${dataset} has no public derivative ${folder} at ${store}.`,
  );
  if (
    answer?.format !== DERIVATIVE_HOST_FOLDER_FORMAT ||
    !isFolder(answer.folder) ||
    !Array.isArray(answer.files) ||
    !answer.files.every(isFile)
  ) {
    throw unexpected();
  }
  return answer;
}

/** `canary (Unreviewed canary)`, or the class alone for a reviewed derivative. */
export function classLabel(folder: Pick<DerivativeHostFolder, "retention" | "reviewed">): string {
  const known = (RETENTION_CLASSES as readonly string[]).includes(folder.retention);
  const unreviewed =
    !folder.reviewed || (known && !isReviewedRetention(folder.retention as RetentionClass));
  return unreviewed
    ? `${plain(folder.retention)} (${UNREVIEWED_CANARY_LABEL})`
    : plain(folder.retention);
}

const day = (iso: string): string => plain(iso).slice(0, 10);

function printFolder(f: DerivativeHostFolder): void {
  const row = (label: string, value: string) => console.log(`    ${label.padEnd(9)} ${value}`);
  console.log(`  ${chalk.bold(plain(f.folder))}`);
  row("recipe", `${plain(f.recipe)} ${plain(f.recipe_version)}`);
  row("dataset", `${plain(f.version)}, ${plain(f.input)} input`);
  const label = classLabel(f);
  row("class", f.reviewed ? label : chalk.yellow(label));
  row("stored", day(f.stored_at));
  row("files", `${f.object_count}, ${formatBytesCli(f.bytes)}`);
  if (typeof f.license === "string" && f.license !== "") row("license", plain(f.license));
}

function fail(error: unknown, json: boolean | undefined): void {
  if (error instanceof StoreFailure) {
    failMessage(error.message, { json, answered: error.answered, hint: error.hint });
    return;
  }
  failMessage(`The command failed (${describeError(error)}).`, { json, answered: false });
}

async function listAction(datasetArg: string, options: CommonOptions): Promise<void> {
  try {
    const dataset = checkDataset(datasetArg);
    const store = resolveStore(options.store);
    const answer = await readDataset(store, dataset);
    if (options.json) {
      console.log(JSON.stringify({ store, ...answer }, null, 2));
      return;
    }
    const n = answer.folders.length;
    console.log(`${dataset}: ${n} public derivative${n === 1 ? "" : "s"} at ${store}`);
    for (const f of answer.folders) {
      console.log("");
      printFolder(f);
    }
  } catch (error) {
    fail(error, options.json);
  }
}

async function filesAction(
  datasetArg: string,
  folderArg: string,
  options: CommonOptions,
): Promise<void> {
  try {
    const dataset = checkDataset(datasetArg);
    const folder = checkFolder(folderArg);
    const store = resolveStore(options.store);
    const answer = await readFolder(store, dataset, folder);
    if (options.json) {
      console.log(JSON.stringify({ store, ...answer }, null, 2));
      return;
    }
    const total = answer.files.reduce((sum, f) => sum + f.size, 0);
    console.log(
      `${dataset}/${folder}: ${answer.files.length} files, ${formatBytesCli(total)} (${classLabel(answer.folder)})`,
    );
    const width = Math.max(0, ...answer.files.map((f) => formatBytesCli(f.size).length));
    for (const f of answer.files) {
      console.log(`  ${formatBytesCli(f.size).padStart(width)}  ${f.sha256}  ${plain(f.path)}`);
    }
  } catch (error) {
    fail(error, options.json);
  }
}

interface GetOptions extends CommonOptions {
  to?: string;
  file?: string;
}

interface ListedFile {
  path: string;
  size: number;
  sha256: string;
}

type FileOutcome =
  | (ListedFile & { status: "downloaded" })
  | (ListedFile & { status: "skipped" })
  | (ListedFile & { status: "failed"; reason: string });

/** The SHA-256 of a file on disk. */
async function sha256OfFile(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

/** Whether `path` already holds exactly this listed file. */
async function alreadyHere(path: string, file: DerivativeHostFile): Promise<boolean> {
  if (!existsSync(path)) return false;
  const stat = statSync(path);
  if (!stat.isFile() || stat.size !== file.size) return false;
  return (await sha256OfFile(path)) === file.sha256;
}

/** Download one listed file to `target`, through a temporary name, checked before it is renamed. */
async function downloadOne(
  store: string,
  dataset: string,
  folder: string,
  file: DerivativeHostFile,
  target: string,
): Promise<FileOutcome> {
  const base = { path: file.path, size: file.size, sha256: file.sha256 };
  if (await alreadyHere(target, file)) return { ...base, status: "skipped" };
  mkdirSync(dirname(target), { recursive: true });
  const temp = `${target}.nemar-part-${randomBytes(6).toString("hex")}`;
  let request: Awaited<ReturnType<typeof storeFetch>>;
  try {
    request = await storeFetch(store, derivativeHostFilePath(dataset, folder, file.path), "*/*");
  } catch (error) {
    return { ...base, status: "failed", reason: error instanceof Error ? error.message : "error" };
  }
  const { response, abort, stall, done } = request;
  try {
    if (!response.ok || response.body === null) {
      const failure = await refusal(response, "the store does not serve it");
      return { ...base, status: "failed", reason: failure.message };
    }
    const hash = createHash("sha256");
    let received = 0;
    const handle = await open(temp, "w");
    try {
      for await (const chunk of response.body) {
        stall();
        received += chunk.byteLength;
        if (received > file.size) {
          abort.abort();
          break;
        }
        hash.update(chunk);
        await handle.write(chunk);
      }
    } finally {
      await handle.close();
    }
    const digest = hash.digest("hex");
    if (received !== file.size || digest !== file.sha256) {
      rmSync(temp, { force: true });
      return {
        ...base,
        status: "failed",
        reason:
          received !== file.size
            ? `size mismatch: the listing says ${file.size} bytes, more or fewer arrived`
            : "SHA-256 mismatch: the bytes are not the listed file",
      };
    }
    renameSync(temp, target);
    return { ...base, status: "downloaded" };
  } catch (error) {
    rmSync(temp, { force: true });
    return { ...base, status: "failed", reason: `download failed (${describeError(error)})` };
  } finally {
    done();
  }
}

/** Run `work` over `items`, at most `limit` at once, keeping the order of the results. */
async function pooled<T, R>(
  items: T[],
  limit: number,
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const runner = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await work(items[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, runner));
  return results;
}

async function getAction(
  datasetArg: string,
  folderArg: string,
  options: GetOptions,
): Promise<void> {
  try {
    const dataset = checkDataset(datasetArg);
    const folder = checkFolder(folderArg);
    const store = resolveStore(options.store);
    const answer = await readFolder(store, dataset, folder);
    let files = answer.files;
    if (options.file !== undefined) {
      const wanted = options.file.replace(/^\/+/, "");
      files = files.filter((f) => f.path === wanted);
      if (files.length === 0) {
        throw new StoreFailure(
          `${dataset}/${folder} has no file ${JSON.stringify(plain(options.file))}.`,
          true,
          `See its files with \`nemar derivatives files ${dataset} ${folder}\`.`,
        );
      }
    }
    const root = resolve(options.to ?? ".", folder);
    const planned: { file: DerivativeHostFile; target: string }[] = [];
    for (const file of files) {
      const segments = safeRelativePath(file.path);
      const target = segments === null ? null : join(root, ...segments);
      if (target === null || !target.startsWith(root + sep)) {
        throw new StoreFailure(
          `The listing names a file outside the folder (${JSON.stringify(plain(file.path))}); nothing was written.`,
          false,
        );
      }
      planned.push({ file, target });
    }
    const outcomes = await pooled(planned, PARALLEL_DOWNLOADS, async ({ file, target }) => {
      const outcome = await downloadOne(store, dataset, folder, file, target);
      if (!options.json) {
        const name = plain(file.path);
        if (outcome.status === "downloaded") console.log(`  ${chalk.green("downloaded")} ${name}`);
        else if (outcome.status === "skipped")
          console.log(`  ${chalk.dim("already here")} ${name}`);
        else console.log(`  ${chalk.red("failed")} ${name}: ${outcome.reason}`);
      }
      return outcome;
    });
    const failed = outcomes.filter((o) => o.status === "failed");
    if (options.json) {
      console.log(
        JSON.stringify({ store, dataset_id: dataset, folder, to: root, files: outcomes }, null, 2),
      );
    } else {
      const fetched = outcomes.filter((o) => o.status === "downloaded").length;
      const skipped = outcomes.filter((o) => o.status === "skipped").length;
      console.log(
        `${dataset}/${folder}: ${fetched} downloaded, ${skipped} already here, ${failed.length} failed, in ${root}`,
      );
    }
    if (failed.length > 0) {
      throw new StoreFailure(
        `${failed.length} file${failed.length === 1 ? "" : "s"} did not match the listing and ${failed.length === 1 ? "was" : "were"} not kept.`,
        false,
        "Run the command again; a file that fails again may be damaged in the store.",
      );
    }
  } catch (error) {
    fail(error, options.json);
  }
}

const STORE_OPTION = "--store <url>";
const STORE_DESCRIPTION =
  "The derivative store to read (https); by default the one that goes with the API in use";

export const derivativesCommand = new Command("derivatives").description(
  "List and download the public derivatives of a dataset (no sign-in needed)",
);

derivativesCommand
  .command("list")
  .description("List a dataset's public derivative folders")
  .argument("<dataset>", "Dataset id (like nm000108)")
  .option("--json", "Print the store's listing as JSON")
  .option(STORE_OPTION, STORE_DESCRIPTION)
  .action(listAction);

derivativesCommand
  .command("files")
  .description("List the files of one derivative folder, with sizes and SHA-256 digests")
  .argument("<dataset>", "Dataset id (like nm000108)")
  .argument("<folder>", "The derivative folder, as `nemar derivatives list` names it")
  .option("--json", "Print the store's listing as JSON")
  .option(STORE_OPTION, STORE_DESCRIPTION)
  .action(filesAction);

derivativesCommand
  .command("get")
  .description("Download a derivative folder, or one of its files, checking each file's SHA-256")
  .argument("<dataset>", "Dataset id (like nm000108)")
  .argument("<folder>", "The derivative folder, as `nemar derivatives list` names it")
  .option("--to <dir>", "Directory to download into; files go under <dir>/<folder>/ (default: .)")
  .option("--file <path>", "Download only this file of the folder")
  .option("--json", "Print what was downloaded as JSON")
  .option(STORE_OPTION, STORE_DESCRIPTION)
  .addHelpText(
    "after",
    `
Each file is written under a temporary name, checked against the listed size and SHA-256,
then renamed into place; a file that does not match is deleted and the command fails.
A file already in place with the listed digest is skipped, so a second run resumes.

Examples:
  $ nemar derivatives list nm000108
  $ nemar derivatives files nm000108 <folder>
  $ nemar derivatives get nm000108 <folder> --to ./derivatives`,
  )
  .action(getAction);
