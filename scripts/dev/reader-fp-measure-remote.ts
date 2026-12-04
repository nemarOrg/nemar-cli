/**
 * The reader merge gate's false-positive measurement over REMOTE files (publication-queue plan,
 * "Reader merge gate"): run one registered reader over public files by HTTP range requests and
 * count its findings per kind per 100 files. For formats whose metadata is a small part of a
 * large file (SNIRF, HDF5), where downloading is not an option. `reader-fp-measure.ts` is the
 * local-files twin. Dev-only; CI does not run it.
 *
 *   bun scripts/dev/reader-fp-measure-remote.ts --reader snirf --list files.tsv [--per-dataset 10]
 *     [--concurrency 8] [--url https://s3.amazonaws.com/openneuro.org/] [--json out.json]
 *     [--any-extension]
 *
 * `files.tsv` holds `<dataset>\t<size>\t<key>` lines, as `aws s3 ls --no-sign-request --recursive`
 * gives them after a reshape. A key that is a full `https://` URL (a Zenodo file's content link)
 * is fetched as it is, with an optional fourth column naming the file (its extension picks the
 * reader). Entries a reader counted unscreened inside a file (a ZIP's `zip:<ext>`) are totalled. Files are read by HTTP range requests through the registry's page
 * cache and limits, exactly as the screen reads them, so nothing is downloaded whole and nothing
 * is written to disk. Output names kinds, counts, dataset ids and byte counts; never a value.
 *
 * Per dataset it also says whether the reader alone would hold it: any finding that is not a date
 * kind (`DATE_KINDS`, which never gate), or a partial or failed read. A reader may add facts of
 * its own ({@link FACTS}): yes-or-no questions about each file, counted, never a value. Last, it
 * says how the batch acknowledgment rules (`shared/upstream-ack.ts`, which P2 reuses) treat each
 * kind and each partial-read reason the run met: covered for a credited upstream, or held.
 */

import { parseArgs } from "node:util";
import {
  type FormatReader,
  READERS,
  READER_INCOMPLETE_REASONS,
  type RangeSource,
  ReadFailure,
  type ReaderId,
  cachedSource,
} from "../../shared/identifier-readers";
import { DATE_KINDS, type FindingKind } from "../../shared/identifier-scan";
import { FIF_NAME_PLACEHOLDERS, hasMneAnonymizeMarks, readFif } from "../../shared/readers/fif";
import {
  MEF3_METADATA_BYTES,
  isMef3Placeholder,
  mef3StartDate,
  readMef3Metadata,
} from "../../shared/readers/mef3";
import {
  ACK_CREDITED_INCOMPLETE,
  ACK_CREDITED_KINDS,
  ACK_DATE_READERS,
  ACK_ELIGIBLE_KINDS,
} from "../../shared/upstream-ack";

const { values: args } = parseArgs({
  options: {
    reader: { type: "string" },
    list: { type: "string" },
    "per-dataset": { type: "string", default: "10" },
    concurrency: { type: "string", default: "8" },
    url: { type: "string", default: "https://s3.amazonaws.com/openneuro.org/" },
    json: { type: "string" },
    // Read every listed file, whatever its extension (the generic HDF5 reader over SNIRF files).
    "any-extension": { type: "boolean", default: false },
  },
});

/**
 * Facts a reader's measurement also counts, per file: each a yes-or-no question, read again from
 * the same page cache (no new fetch for what the scan read).
 *
 * FIF (card R1): whether a data tag sat outside and before the measurement info (the card's stop
 * condition), whether MNE-Python's anonymizer wrote the file (its placeholder in a subject name or
 * the experimenter), whether the file holds a birthday, and both at once (the owner's question on
 * the birthday rule).
 *
 * MEF3 (card R3): whether section 2 or 3 is encrypted, whether a writer left meflib's in-memory
 * "decrypted" mark on disk, whether the times are marked offset (negative) and whether the offset
 * is in the file and not zero, whether both subject names are placeholders, and whether the start
 * date a MEF3 reader shows is finer than the year.
 */
const FACTS: Partial<
  Record<
    ReaderId,
    (
      src: RangeSource,
      path: string,
      limits: FormatReader["limits"],
    ) => Promise<Record<string, boolean>>
  >
> = {
  async fif(src, _path, limits) {
    const read = await readFif(src, limits);
    const h = read.header;
    const anonymized = hasMneAnonymizeMarks(h);
    const birthday = h.subjects.some((s) => s.birthday !== undefined);
    const placeholderName = h.subjects.some((s) =>
      [s.firstName, s.middleName, s.lastName].some(
        (v) => v !== undefined && FIF_NAME_PLACEHOLDERS.has(v.trim().toLowerCase()),
      ),
    );
    return {
      "data-before-meas-info": read.dataBeforeMeasInfo,
      "next-jump-before-meas-info-closed": read.jumped,
      "meas-info-closed": read.measInfoClosed,
      "subject-block": h.subjects.length > 0,
      "mne-anonymized": anonymized,
      birthday,
      "mne-anonymized-with-birthday": anonymized && birthday,
      "placeholder-name": placeholderName,
    };
  },
  async mef3(src, path) {
    const reading = readMef3Metadata(await src.read(0, MEF3_METADATA_BYTES));
    if (reading.kind !== "metadata") return { [`not-read-${reading.kind}`]: true };
    const m = reading.metadata;
    const offset = m.section3?.recordingTimeOffset;
    return {
      "section-2-encrypted": (m.section2Encryption ?? 0) > 0,
      "section-3-encrypted": (m.section3Encryption ?? 0) > 0,
      "decrypted-mark-on-disk": (m.section2Encryption ?? 0) < 0 || (m.section3Encryption ?? 0) < 0,
      "times-marked-offset": (m.storedStartTime ?? 0) < 0,
      "offset-entered-not-zero": offset !== undefined && offset !== null && offset !== 0,
      "subject-names-placeholders":
        m.section3 !== null &&
        isMef3Placeholder(m.section3.subjectName1, path) &&
        isMef3Placeholder(m.section3.subjectName2, path),
      "start-date-finer-than-year": mef3StartDate(m) !== null,
    };
  },
};

const found = READERS.find((r) => r.id === (args.reader as ReaderId));
if (!found || !args.list) {
  console.error("usage: --reader <id> --list <tsv>");
  process.exit(2);
}
const reader: FormatReader = found;
const list: string = args.list;

/**
 * An anonymous HTTP range source. A response that is not 206 is a failed read; a 429 or 503 is
 * waited out (its Retry-After, else 5 s) up to three times first.
 */
function httpSource(url: string, size: number): RangeSource {
  return {
    size,
    async read(offset, length) {
      const end = Math.min(size, offset + length) - 1;
      if (end < offset) return new Uint8Array(0);
      for (let attempt = 0; ; attempt++) {
        const res = await fetch(url, {
          headers: { Range: `bytes=${offset}-${end}`, "User-Agent": "nemar-reader-fp-measure" },
        });
        if ((res.status === 429 || res.status === 503) && attempt < 3) {
          const wait = Number(res.headers.get("retry-after") ?? "5");
          await res.arrayBuffer();
          await Bun.sleep(1000 * (Number.isFinite(wait) ? Math.min(wait, 60) : 5));
          continue;
        }
        if (res.status !== 206) throw new ReadFailure(`http-${res.status}`, { status: res.status });
        return new Uint8Array(await res.arrayBuffer());
      }
    },
  };
}

/** A row's file name: the fourth column, else the key. */
const nameOf = (row: readonly (string | undefined)[]) => (row[3] ?? row[2] ?? "").toLowerCase();

const rows = (await Bun.file(list).text())
  .trim()
  .split("\n")
  .map((l) => l.split("\t") as [string, string, string, string?])
  .filter((row) => args["any-extension"] || reader.extensions.some((e) => nameOf(row).endsWith(e)));
// Up to N files per dataset, spread across its list, so one large dataset cannot dominate.
const perDataset = Number(args["per-dataset"]);
const byDataset = new Map<string, typeof rows>();
for (const row of rows) byDataset.set(row[0], [...(byDataset.get(row[0]) ?? []), row]);
const picked: typeof rows = [];
for (const list of byDataset.values()) {
  const step = Math.max(1, list.length / perDataset);
  for (let i = 0; i < Math.min(perDataset, list.length); i++) {
    picked.push(list[Math.floor(i * step)] as (typeof rows)[number]);
  }
}

interface FileOutcome {
  dataset: string;
  /** `not-applicable`: the reader found another format (an AppleDouble `._` file), unscreened. */
  outcome: "complete" | "partial" | "failed" | "not-applicable";
  incomplete?: string;
  failure?: string;
  kinds: Record<string, { identifier: number; review: number }>;
  unscreened: Record<string, number>;
  reads: number;
  bytes: number;
  ms: number;
  facts?: Record<string, boolean>;
}

const outcomes: FileOutcome[] = [];
let next = 0;
async function worker() {
  while (next < picked.length) {
    const row = picked[next++] as (typeof rows)[number];
    const [dataset, size, key] = row;
    const full = key.startsWith("https://");
    // Each path segment URL-encoded: S3 reads a bare `+` in a key (`aparc+aseg`) as a space.
    const url = full ? key : args.url + key.split("/").map(encodeURIComponent).join("/");
    const src = cachedSource(httpSource(url, Number(size)), reader.limits);
    const started = Date.now();
    const o: FileOutcome = {
      dataset,
      outcome: "failed",
      kinds: {},
      unscreened: {},
      reads: 0,
      bytes: 0,
      ms: 0,
    };
    try {
      const path = full ? `sourcedata/${row[3] ?? "file"}` : key.slice(dataset.length + 1);
      const result = await reader.scan(src, path, reader.limits);
      o.unscreened = result.unscreened ?? {};
      o.outcome =
        result.coverage === "not-applicable"
          ? "not-applicable"
          : result.coverage === "complete" && !src.limited
            ? "complete"
            : "partial";
      if (o.outcome === "partial") o.incomplete = result.incomplete ?? "limit";
      for (const f of result.findings) {
        const k = o.kinds[f.kind] ?? { identifier: 0, review: 0 };
        k[f.severity]++;
        o.kinds[f.kind] = k;
      }
      const facts = FACTS[reader.id];
      if (facts) {
        try {
          o.facts = await facts(src, path, reader.limits);
        } catch {
          o.facts = { "facts-unread": true };
        }
      }
    } catch (e) {
      o.failure = e instanceof ReadFailure ? e.cls : e instanceof Error ? e.name : "unknown";
    }
    o.reads = src.tally.reads;
    o.bytes = src.tally.bytes;
    o.ms = Date.now() - started;
    outcomes.push(o);
  }
}
await Promise.all(Array.from({ length: Number(args.concurrency) }, worker));

// Per 100 files the reader counted: a file it found to be another format is not one.
const files = outcomes.filter((o) => o.outcome !== "not-applicable").length;
const per100 = (n: number) => ((n * 100) / files).toFixed(2);
const kindTotals: Record<string, { identifier: number; review: number; files: number }> = {};
const kindByDataset: Record<string, Record<string, number>> = {};
for (const o of outcomes) {
  for (const [kind, c] of Object.entries(o.kinds)) {
    const t = kindTotals[kind] ?? { identifier: 0, review: 0, files: 0 };
    kindTotals[kind] = t;
    t.identifier += c.identifier;
    t.review += c.review;
    t.files++;
    const d = kindByDataset[kind] ?? {};
    d[o.dataset] = (d[o.dataset] ?? 0) + 1;
    kindByDataset[kind] = d;
  }
}
const count = (pred: (o: FileOutcome) => boolean) => outcomes.filter(pred).length;
const quantile = (xs: number[], q: number) =>
  xs.length === 0 ? 0 : ([...xs].sort((a, b) => a - b)[Math.floor(q * (xs.length - 1))] as number);
const bytes = outcomes.filter((o) => o.outcome === "complete").map((o) => o.bytes);
const reads = outcomes.filter((o) => o.outcome === "complete").map((o) => o.reads);

console.log(
  `reader ${reader.id} v${reader.version}: ${files} files from ${byDataset.size} datasets`,
);
console.log(
  `complete ${count((o) => o.outcome === "complete")}, partial ${count((o) => o.outcome === "partial")}, failed ${count((o) => o.outcome === "failed")}, not-applicable ${count((o) => o.outcome === "not-applicable")}`,
);
const tally = (key: "incomplete" | "failure") => {
  const m: Record<string, number> = {};
  for (const o of outcomes) {
    const v = o[key];
    if (v) m[v] = (m[v] ?? 0) + 1;
  }
  return m;
};
console.log("partial by reason:", JSON.stringify(tally("incomplete")));
console.log("failed by class:", JSON.stringify(tally("failure")));
console.log(
  `complete files, bytes fetched p50/p90/max: ${quantile(bytes, 0.5)}/${quantile(bytes, 0.9)}/${Math.max(0, ...bytes)}; fetches p50/p90/max: ${quantile(reads, 0.5)}/${quantile(reads, 0.9)}/${Math.max(0, ...reads)}`,
);
const unscreened: Record<string, number> = {};
for (const o of outcomes) {
  for (const [k, n] of Object.entries(o.unscreened)) unscreened[k] = (unscreened[k] ?? 0) + n;
}
console.log("unscreened inside the files:", JSON.stringify(unscreened));
console.log("findings per 100 files (identifier / review), files with the kind, by dataset:");
for (const [kind, t] of Object.entries(kindTotals).sort()) {
  console.log(
    `  ${kind}: ${per100(t.identifier)} / ${per100(t.review)}; files ${t.files}; ${JSON.stringify(kindByDataset[kind])}`,
  );
}
// Per dataset: would the reader alone hold it? Date kinds never gate; any other finding, or a
// partial or failed read, does.
const holds = (o: FileOutcome) =>
  o.outcome !== "complete" || Object.keys(o.kinds).some((k) => !DATE_KINDS.has(k as FindingKind));
const datasets = [...new Set(outcomes.map((o) => o.dataset))].sort();
const held = datasets.filter((d) => outcomes.some((o) => o.dataset === d && holds(o)));
console.log(
  `datasets held by this reader alone: ${held.length} of ${datasets.length} (${((held.length * 100) / Math.max(1, datasets.length)).toFixed(1)}%)`,
);
for (const d of datasets) {
  const why = new Set<string>();
  for (const o of outcomes.filter((x) => x.dataset === d)) {
    if (o.outcome !== "complete") why.add(o.incomplete ?? o.failure ?? o.outcome);
    for (const k of Object.keys(o.kinds)) if (!DATE_KINDS.has(k as FindingKind)) why.add(k);
  }
  const files = outcomes.filter((x) => x.dataset === d).length;
  console.log(
    `  ${d} (${files} files): ${why.size === 0 ? "not held" : [...why].sort().join(", ")}`,
  );
}
const factNames = [...new Set(outcomes.flatMap((o) => Object.keys(o.facts ?? {})))];
if (factNames.length > 0) {
  console.log("facts (files where true, of files read):");
  for (const name of factNames) {
    const withFact = outcomes.filter((o) => o.facts !== undefined);
    const yes = withFact.filter((o) => o.facts?.[name] === true);
    const sets = [...new Set(yes.map((o) => o.dataset))].sort();
    console.log(
      `  ${name}: ${yes.length} of ${withFact.length}; datasets ${sets.length}: ${sets.join(" ")}`,
    );
  }
}
// How the batch acknowledgment rules P2 reuses treat what this run met (a credited upstream).
console.log("batch acknowledgment (shared/upstream-ack.ts) for a credited upstream:");
const dateReader = ACK_DATE_READERS.has(reader.id);
console.log(`  reader ${reader.id} among the date readers: ${dateReader ? "yes" : "no"}`);
// Every reason a reader may give, met in this run or not, so a reader's own reasons are answered.
const met = new Set(outcomes.flatMap((o) => (o.incomplete ? [o.incomplete] : [])));
for (const reason of READER_INCOMPLETE_REASONS) {
  const covered = ACK_CREDITED_INCOMPLETE.has(reason) && dateReader;
  console.log(
    `  partial read (${reason}${met.has(reason) ? ", met" : ""}): ${covered ? "acknowledgeable" : "held"}`,
  );
}
for (const kind of Object.keys(kindTotals).sort()) {
  const k = kind as FindingKind;
  const covered = ACK_ELIGIBLE_KINDS.has(k) || ACK_CREDITED_KINDS.has(k);
  console.log(
    `  finding ${kind}: ${covered ? "acknowledgeable" : DATE_KINDS.has(k) ? "clear alone (dates-only); held beside any unread format" : "held"}`,
  );
}
if (args.json) await Bun.write(args.json, JSON.stringify(outcomes, null, 1));
