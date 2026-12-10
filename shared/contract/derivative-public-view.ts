/**
 * The public view of a derivative (plan derivative-store-direct, card D6): which product files carry
 * runner hardware facts, the members and columns that hold them, the deterministic functions that
 * remove them, and the public `derivative.json`.
 * Pure and import-free, like `./derivatives.ts`, so the Worker, the command-line interface and the
 * recipes' vendored copy of the lists hold one definition.
 *
 * THE RULE. A runner hardware fact is the runner's hardware identity or capacity: a model name, a
 * memory cap, limit or grant, a thread or core count, a peak or a measurement of memory.
 * The public face never carries one; administrators read the full records.
 * Kept: the device kind, whether the device fell back, library and image versions, timings, and every
 * scientific value, including the recipe's own constants (the ASR memory budget `maxmem`, the GPU
 * contention threshold `gpu_contention_mib`), which are the same on every runner.
 *
 * WHERE THE FILES GO. The public bucket is read directly, so a file that carries such a fact never
 * reaches it unredacted.
 * The Worker signs each product file before any byte is seen, so the routing is by name:
 * a path that matches `PRIVATE_FULL_FILES` (`isPrivateFull`) goes in full to the private records
 * bucket, and the Worker writes its redacted copy (`redactProductFile`) to the public bucket; every
 * other file goes to the public bucket as the runner wrote it.
 * `test/contract-derivative-public-view.unit.test.ts` walks every file of the recipes' real products
 * and proves that each file holding a listed member or column matches the patterns, and that no
 * other file holds one.
 *
 * BYTE FAITHFUL. `redactJson` keeps every byte it does not remove: numbers, strings and member order
 * are copied from the input as written (a parse into JavaScript values would turn `80.0` into `80`),
 * and the output takes the layout the input used (no indentation, two or four spaces; the compact
 * separators with or without a space; the final newline).
 * An input whose layout it cannot reproduce exactly is refused, never reformatted.
 * Both functions return the input itself when nothing matched, and the same output for the same
 * input every time.
 */

/** The format of the full description, `describe` in `backend/src/services/compute-derivatives.ts`. */
export const FULL_DESCRIPTION_FORMAT = "nemar.derivative.v1";

/** The format of the public description, the `derivative.json` the public bucket holds. */
export const PUBLIC_DESCRIPTION_FORMAT = "nemar.derivative-public.v1";

/**
 * The JSON member names that hold a runner hardware fact, removed wherever they occur.
 * Found in the products of nemar-process `nemar-ica` (the per-recording record, the dataset record
 * and `_ica.json`) unless marked "writer": those the recipes' writers emit in a run these products
 * did not exercise (a GPU fallback, the AMICA binary engine).
 */
export const PUBLIC_REDACTED_KEYS = Object.freeze([
  // the GPU's model name (`device.facts`)
  "gpu_name",
  // the GPU memory cap the launcher passed, and the most the allocator could reserve
  "gpu_memory_cap_mb",
  "gpu_allocator_limit_mb",
  // the plan of the run's width (`parallel.facts`): sized from the GPU and job memory, holding the
  // allocator limit and one fit's estimated peak; its constants go with it
  "parallel",
  "allocator_limit_mb",
  "r_mib",
  // how many recordings the job decomposed at once, each pinned to its threads (a thread count)
  "parallel_width",
  // a fallback event's widths and the GPU memory measured outside the job's allocator (writer)
  "width_before",
  "width_after",
  "baseline_bytes",
  "baseline_mib",
  "others_bytes",
  "others_mib",
  // thread counts: the run's pin, the thread pools, ICLabel's session, the AMICA binary (writer)
  "threads",
  "num_threads",
  "onnxruntime_threads",
  "max_threads",
  "MKL_NUM_THREADS",
  "NUMEXPR_NUM_THREADS",
  "OMP_NUM_THREADS",
  "OPENBLAS_NUM_THREADS",
] as const);

/**
 * The TSV header names that hold a runner hardware fact, the column removed.
 * None today: the recordings tables state the device kind, its reason and the fallback, all kept.
 */
export const PUBLIC_REDACTED_COLUMNS: readonly string[] = Object.freeze([]);

/**
 * The product-relative path suffixes of the files that carry a listed member or column: every
 * signalJourney record (per recording and per dataset) and the decomposition's `_ica.json`.
 */
export const PRIVATE_FULL_FILES = Object.freeze(["_signalJourney.json", "_ica.json"] as const);

/** Whether a product file goes in full to the private records bucket and redacted to the public one. */
export function isPrivateFull(path: string): boolean {
  return PRIVATE_FULL_FILES.some((suffix) => path.endsWith(suffix));
}

export type PublicViewErrorCode = "not_utf8" | "not_json" | "layout" | "not_tsv" | "description";

/** A file or description this contract cannot redact or build faithfully; `code` names why. */
export class PublicViewError extends Error {
  readonly code: PublicViewErrorCode;
  constructor(code: PublicViewErrorCode, message: string) {
    super(message);
    this.name = "PublicViewError";
    this.code = code;
  }
}

// ---- JSON, byte faithful -----------------------------------------------------------------------

type JsonNode =
  | { kind: "object"; members: JsonMember[] }
  | { kind: "array"; items: JsonNode[] }
  | { kind: "scalar"; text: string };

interface JsonMember {
  /** The key as written, quotes and escapes included. */
  raw: string;
  /** The key decoded. */
  name: string;
  value: JsonNode;
}

/** A product is a few levels deep; this bounds the parser's recursion on a hostile input. */
const MAX_DEPTH = 256;
const NUMBER = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;
const ESCAPE = /^["\\/bfnrt]$/;
const HEX4 = /^[0-9a-fA-F]{4}$/;

function decodeUtf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new PublicViewError("not_utf8", "the file is not UTF-8");
  }
}

class Parser {
  private i = 0;
  constructor(private readonly s: string) {}

  document(): JsonNode {
    const node = this.value(0);
    this.space();
    if (this.i !== this.s.length) this.fail("text after the value");
    return node;
  }

  private fail(what: string): never {
    throw new PublicViewError("not_json", `the file is not JSON: ${what} at offset ${this.i}`);
  }

  private space(): void {
    while (this.i < this.s.length) {
      const c = this.s.charCodeAt(this.i);
      if (c !== 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d) return;
      this.i++;
    }
  }

  private value(depth: number): JsonNode {
    if (depth > MAX_DEPTH) this.fail("nesting too deep");
    this.space();
    const c = this.s[this.i];
    if (c === "{") return this.object(depth);
    if (c === "[") return this.array(depth);
    if (c === '"') return { kind: "scalar", text: this.string() };
    for (const word of ["true", "false", "null"]) {
      if (this.s.startsWith(word, this.i)) {
        this.i += word.length;
        return { kind: "scalar", text: word };
      }
    }
    NUMBER.lastIndex = this.i;
    const match = NUMBER.exec(this.s);
    if (match === null || match[0] === "") this.fail("no value");
    this.i += match[0].length;
    return { kind: "scalar", text: match[0] };
  }

  private string(): string {
    const start = this.i;
    this.i++;
    while (this.i < this.s.length) {
      const c = this.s[this.i];
      if (c === '"') {
        this.i++;
        return this.s.slice(start, this.i);
      }
      if (c === "\\") {
        const next = this.s[this.i + 1] ?? "";
        if (next === "u") {
          if (!HEX4.test(this.s.slice(this.i + 2, this.i + 6))) this.fail("a bad \\u escape");
          this.i += 6;
        } else {
          if (!ESCAPE.test(next)) this.fail("a bad escape");
          this.i += 2;
        }
        continue;
      }
      if (c.charCodeAt(0) < 0x20) this.fail("a control character in a string");
      this.i++;
    }
    return this.fail("an unterminated string");
  }

  private object(depth: number): JsonNode {
    this.i++;
    const members: JsonMember[] = [];
    this.space();
    if (this.s[this.i] === "}") {
      this.i++;
      return { kind: "object", members };
    }
    for (;;) {
      this.space();
      if (this.s[this.i] !== '"') this.fail("a member without a string key");
      const raw = this.string();
      this.space();
      if (this.s[this.i] !== ":") this.fail("a member without a colon");
      this.i++;
      const value = this.value(depth + 1);
      members.push({ raw, name: JSON.parse(raw) as string, value });
      this.space();
      const c = this.s[this.i];
      this.i++;
      if (c === "}") return { kind: "object", members };
      if (c !== ",") this.fail("an object without a comma or a closing brace");
    }
  }

  private array(depth: number): JsonNode {
    this.i++;
    const items: JsonNode[] = [];
    this.space();
    if (this.s[this.i] === "]") {
      this.i++;
      return { kind: "array", items };
    }
    for (;;) {
      items.push(this.value(depth + 1));
      this.space();
      const c = this.s[this.i];
      this.i++;
      if (c === "]") return { kind: "array", items };
      if (c !== ",") this.fail("an array without a comma or a closing bracket");
    }
  }
}

interface Layout {
  /** The indentation unit, or null for one line. */
  indent: string | null;
  /** The separators of a one-line layout (an indented layout uses `,` and `: `). */
  item: string;
  key: string;
}

/** The layouts a recipe writes: Python's `json.dumps` with `indent=2` or `4`, or on one line. */
const LAYOUTS: readonly Layout[] = [
  { indent: "  ", item: ",", key: ": " },
  { indent: "    ", item: ",", key: ": " },
  { indent: null, item: ",", key: ":" },
  { indent: null, item: ", ", key: ": " },
];

function serialize(node: JsonNode, layout: Layout, level: number): string {
  if (node.kind === "scalar") return node.text;
  const parts =
    node.kind === "object"
      ? node.members.map((m) => `${m.raw}${layout.key}${serialize(m.value, layout, level + 1)}`)
      : node.items.map((item) => serialize(item, layout, level + 1));
  const [open, close] = node.kind === "object" ? ["{", "}"] : ["[", "]"];
  if (parts.length === 0) return `${open}${close}`;
  if (layout.indent === null) return `${open}${parts.join(layout.item)}${close}`;
  const inner = `\n${layout.indent.repeat(level + 1)}`;
  return `${open}${inner}${parts.join(`,${inner}`)}\n${layout.indent.repeat(level)}${close}`;
}

/** The node without the listed members, or null when it held none. */
function without(node: JsonNode, names: ReadonlySet<string>): JsonNode | null {
  if (node.kind === "scalar") return null;
  let changed = false;
  if (node.kind === "array") {
    const items = node.items.map((item) => {
      const next = without(item, names);
      if (next === null) return item;
      changed = true;
      return next;
    });
    return changed ? { kind: "array", items } : null;
  }
  const members: JsonMember[] = [];
  for (const member of node.members) {
    if (names.has(member.name)) {
      changed = true;
      continue;
    }
    const next = without(member.value, names);
    if (next !== null) changed = true;
    members.push(next === null ? member : { ...member, value: next });
  }
  return changed ? { kind: "object", members } : null;
}

/**
 * A JSON file without the listed members (`PUBLIC_REDACTED_KEYS` by default), wherever they occur,
 * every other byte as the input wrote it, in the input's layout and with its final newline if it had
 * one; the input itself when it held none.
 * Throws `PublicViewError`: `not_utf8`, `not_json`, or `layout` when the input's layout is not one
 * the function can reproduce exactly.
 */
export function redactJson(
  bytes: Uint8Array,
  keys: readonly string[] = PUBLIC_REDACTED_KEYS,
): Uint8Array {
  const text = decodeUtf8(bytes);
  const tree = new Parser(text).document();
  const redacted = without(tree, new Set(keys));
  if (redacted === null) return bytes;
  const newline = text.endsWith("\n") ? "\n" : "";
  const body = newline === "" ? text : text.slice(0, -1);
  const layout = LAYOUTS.find((candidate) => serialize(tree, candidate, 0) === body);
  if (layout === undefined) {
    throw new PublicViewError(
      "layout",
      "the file's layout is not one a recipe writes (no indentation, two or four spaces), so its redacted copy would not keep its other bytes",
    );
  }
  return new TextEncoder().encode(`${serialize(redacted, layout, 0)}${newline}`);
}

// ---- TSV ---------------------------------------------------------------------------------------

/**
 * A TSV file without the listed columns (`PUBLIC_REDACTED_COLUMNS` by default), found by the header,
 * every other field as written, with the input's line ending and final newline; the input itself
 * when its header names none.
 * Throws `PublicViewError`: `not_utf8`, or `not_tsv` when a row's width is not the header's or its
 * line endings are mixed.
 */
export function redactTsv(
  bytes: Uint8Array,
  columns: readonly string[] = PUBLIC_REDACTED_COLUMNS,
): Uint8Array {
  const text = decodeUtf8(bytes);
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(eol);
  const final = lines.length > 1 && lines[lines.length - 1] === "";
  if (final) lines.pop();
  const header = (lines[0] ?? "").split("\t");
  const listed = new Set(columns);
  const kept = header.flatMap((name, index) => (listed.has(name) ? [] : [index]));
  if (kept.length === header.length) return bytes;
  const rows = lines.map((line, number) => {
    if (line.includes("\r") || line.includes("\n")) {
      throw new PublicViewError("not_tsv", `line ${number + 1} mixes line endings`);
    }
    const fields = line.split("\t");
    if (fields.length !== header.length) {
      throw new PublicViewError(
        "not_tsv",
        `line ${number + 1} has ${fields.length} fields where the header has ${header.length}`,
      );
    }
    return kept.map((index) => fields[index]).join("\t");
  });
  return new TextEncoder().encode(`${rows.join(eol)}${final ? eol : ""}`);
}

/**
 * The bytes of a product file the public bucket holds: the redacted copy of a private-full file, any
 * other file as the runner wrote it (the same array).
 * Throws `PublicViewError` as `redactJson` and `redactTsv` do, and `layout` for a private-full path
 * whose extension neither reads.
 */
export function redactProductFile(path: string, bytes: Uint8Array): Uint8Array {
  if (!isPrivateFull(path)) return bytes;
  if (path.endsWith(".json")) return redactJson(bytes);
  if (path.endsWith(".tsv")) return redactTsv(bytes);
  throw new PublicViewError("layout", `no redaction reads ${path}`);
}

// ---- the public description --------------------------------------------------------------------

/** A file of the public bucket's copy: its public bytes' size and SHA-256, and whether it is redacted. */
export interface PublicDerivativeFile {
  path: string;
  size: number;
  sha256: string;
  /** True for a private-full file: these bytes are its redacted copy, the full ones are private. */
  redacted: boolean;
}

/** The members of the full description's `GeneratedBy` the public one keeps (`process` is not). */
export const PUBLIC_GENERATED_BY = Object.freeze([
  "recipe",
  "recipe_version",
  "engine",
  "image_digest",
  "job_id",
] as const);

export type PublicDerivativeDescription = Record<string, unknown> & {
  format: typeof PUBLIC_DESCRIPTION_FORMAT;
  GeneratedBy: Record<(typeof PUBLIC_GENERATED_BY)[number], unknown>;
  files: PublicDerivativeFile[];
};

const SHA256 = /^[0-9a-f]{64}$/;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function fileEntry(value: unknown, where: string): { path: string; size: number; sha256: string } {
  const entry = asRecord(value);
  const path = entry?.path;
  const size = entry?.size;
  const sha256 = entry?.sha256;
  if (
    typeof path !== "string" ||
    path === "" ||
    typeof size !== "number" ||
    !Number.isSafeInteger(size) ||
    size < 0 ||
    typeof sha256 !== "string" ||
    !SHA256.test(sha256)
  ) {
    throw new PublicViewError("description", `${where} is not {path, size, sha256}`);
  }
  return { path, size, sha256 };
}

/**
 * The public description from the full one (`nemar.derivative.v1`) and the files the public bucket
 * holds: the full description's members in their order, `format` replaced, `GeneratedBy` cut to
 * `PUBLIC_GENERATED_BY`, and `files` the public bytes' sizes and digests, `redacted` true for a
 * private-full file.
 * The public files must be the full description's files, each once; a file that is not private-full
 * must have the full description's size and digest, because the public bucket holds it as the runner
 * wrote it.
 * Throws `PublicViewError("description")` otherwise.
 */
export function publicDescription(
  full: unknown,
  publicFiles: readonly { path: string; size: number; sha256: string }[],
): PublicDerivativeDescription {
  const description = asRecord(full);
  if (description === null || description.format !== FULL_DESCRIPTION_FORMAT) {
    throw new PublicViewError(
      "description",
      `the full description is not ${FULL_DESCRIPTION_FORMAT}`,
    );
  }
  const generatedBy = asRecord(description.GeneratedBy);
  if (generatedBy === null || PUBLIC_GENERATED_BY.some((name) => !(name in generatedBy))) {
    throw new PublicViewError(
      "description",
      `the full description's GeneratedBy lacks one of ${PUBLIC_GENERATED_BY.join(", ")}`,
    );
  }
  if (!Array.isArray(description.files)) {
    throw new PublicViewError("description", "the full description has no files");
  }
  const fullFiles = description.files.map((f, i) => fileEntry(f, `full files[${i}]`));
  const given = new Map<string, { path: string; size: number; sha256: string }>();
  publicFiles.forEach((f, i) => {
    const entry = fileEntry(f, `public files[${i}]`);
    if (given.has(entry.path)) {
      throw new PublicViewError("description", `public files list ${entry.path} twice`);
    }
    given.set(entry.path, entry);
  });
  const seen = new Set<string>();
  const files = fullFiles.map((fullFile): PublicDerivativeFile => {
    if (seen.has(fullFile.path)) {
      throw new PublicViewError("description", `the full description lists ${fullFile.path} twice`);
    }
    seen.add(fullFile.path);
    const held = given.get(fullFile.path);
    if (held === undefined) {
      throw new PublicViewError("description", `the public files lack ${fullFile.path}`);
    }
    const redacted = isPrivateFull(fullFile.path);
    if (!redacted && (held.size !== fullFile.size || held.sha256 !== fullFile.sha256)) {
      throw new PublicViewError(
        "description",
        `${fullFile.path} is not private-full, so its public bytes must be the runner's`,
      );
    }
    return { path: held.path, size: held.size, sha256: held.sha256, redacted };
  });
  if (given.size !== files.length) {
    const extra = [...given.keys()].find((path) => !seen.has(path));
    throw new PublicViewError("description", `the full description does not list ${extra}`);
  }
  const out: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(description)) {
    if (name === "format") out.format = PUBLIC_DESCRIPTION_FORMAT;
    else if (name === "GeneratedBy") {
      out.GeneratedBy = Object.fromEntries(PUBLIC_GENERATED_BY.map((n) => [n, generatedBy[n]]));
    } else if (name === "files") out.files = files;
    else out[name] = structuredClone(value);
  }
  return out as PublicDerivativeDescription;
}

/** The public description's bytes as the bucket holds them: two-space JSON and a final newline. */
export function publicDescriptionText(description: PublicDerivativeDescription): string {
  return `${JSON.stringify(description, null, 2)}\n`;
}
