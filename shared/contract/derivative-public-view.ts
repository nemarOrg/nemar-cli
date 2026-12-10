/**
 * The public view of a derivative (plan derivative-store-direct, card D6): which product files carry
 * runner hardware facts, the members and columns that hold them, the deterministic functions that
 * remove them, and the public `derivative.json`.
 * Pure and import-free, like `./derivatives.ts`, so the Worker, the command-line interface and the
 * recipes' vendored copy of the lists hold one definition.
 *
 * THE RULE. A runner hardware fact is the runner's hardware identity or capacity: a model name, a
 * memory cap, limit or grant, a thread or core count, a width chosen from the runner's memory, a peak
 * or a measurement of memory.
 * A value computed only from the data and the recipe's constants is not a runner fact, even when it
 * is in mebibytes.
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
 * NO FULL DIGEST IN PUBLIC. A file's digest lets a dictionary search over the few removed values
 * recover them, so no public file carries the digest of a private-full file's full form.
 * A file that carries one is private-full too, and its public copy names the public digest and size
 * instead (`rewriteDigests`); `publicCopies` builds every public copy to a fixpoint, because a
 * rewritten file has a new digest that a file referring to it must name in turn.
 * A content digest the Worker cannot recompute (`record_content_sha256`) is removed instead, from
 * the recordings table and from the copy of its rows the dataset record embeds.
 *
 * BYTE FAITHFUL. `redactJson` keeps every byte it does not remove: numbers, strings and member order
 * are copied from the input as written (a parse into JavaScript values would turn `80.0` into `80`),
 * and the output takes the layout the input used (no indentation, two or four spaces; the compact
 * separators with or without a space; the final newline).
 * An input whose layout it cannot reproduce exactly is refused, never reformatted.
 * `redactJson`, `redactTsv` and `rewriteDigests` return the input itself when nothing matched, and
 * the same output for the same input every time.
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
  // the allocator limit the run's width plan took from the cap or the GPU's memory (`parallel.facts`)
  "allocator_limit_mb",
  // a width chosen from the runner's memory, which bounds its capacity (`width_for` derives it from
  // the allocator limit): the recordings decomposed at once, and a fallback event's widths (writer)
  "parallel_width",
  "width_before",
  "width_after",
  // the GPU memory a fallback event measured outside the job's allocator (writer)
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
 * Generic member names removed only where their parent member (the member whose value is the object
 * that holds them) has the given name, and kept everywhere else.
 * `parallel.width` is the width plan's width, chosen from the runner's memory; the plan's other
 * members stay (`requested`, a dispatch setting; `k` and `context_mib`, recipe constants; `r_bound`
 * and `r_mib`, the rank bound and one fit's planned bound, computed from the data and the constants).
 */
export const PUBLIC_REDACTED_PARENTED: readonly {
  readonly parent: string;
  readonly member: string;
}[] = Object.freeze([Object.freeze({ parent: "parallel", member: "width" })]);

/**
 * The TSV header names removed with their column: `record_content_sha256`, the recordings tables'
 * digest of each full record's content, which the Worker cannot recompute for the public record.
 * The same columns leave a table a JSON record embeds (`recordings_table.columns` and the
 * `recordings` rows of the dataset record).
 * The tables' device columns (kind, reason, fallback) are kept.
 */
export const PUBLIC_REDACTED_COLUMNS: readonly string[] = Object.freeze(["record_content_sha256"]);

/**
 * The product-relative path suffixes of the private-full files: those that carry a listed member or
 * column, or the full digest of another private-full file.
 * Every signalJourney record (per recording and per dataset), the decomposition's `_ica.json`, the
 * recordings tables (`record_content_sha256`) and the dataset's `_dataquality.json` (the dataset
 * record's digest, `recipes.{recipe}.record_sha256`).
 */
export const PRIVATE_FULL_FILES = Object.freeze([
  "_signalJourney.json",
  "_ica.json",
  "_recordings.tsv",
  "_dataquality.json",
] as const);

/** Whether a product file goes in full to the private records bucket and redacted to the public one. */
export function isPrivateFull(path: string): boolean {
  return PRIVATE_FULL_FILES.some((suffix) => path.endsWith(suffix));
}

export type PublicViewErrorCode =
  | "not_utf8"
  | "not_json"
  | "layout"
  | "not_tsv"
  | "description"
  | "digest"
  | "routing"
  | "fixpoint";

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

/** `TextEncoder` backs its result with an `ArrayBuffer`; the assertion is what both type sets share. */
function encodeText(text: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(text) as Uint8Array<ArrayBuffer>;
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

/** The listed members, and the parented ones by parent. */
interface Removal {
  names: ReadonlySet<string>;
  parented: ReadonlyMap<string, ReadonlySet<string>>;
}

/**
 * The node without the listed members, or null when it held none.
 * `parent` is the name of the member whose value is this node (null at the top and in an array).
 */
function without(node: JsonNode, removal: Removal, parent: string | null): JsonNode | null {
  if (node.kind === "scalar") return null;
  let changed = false;
  if (node.kind === "array") {
    const items = node.items.map((item) => {
      const next = without(item, removal, null);
      if (next === null) return item;
      changed = true;
      return next;
    });
    return changed ? { kind: "array", items } : null;
  }
  const local = parent === null ? undefined : removal.parented.get(parent);
  const members: JsonMember[] = [];
  for (const member of node.members) {
    if (removal.names.has(member.name) || local?.has(member.name)) {
      changed = true;
      continue;
    }
    const next = without(member.value, removal, member.name);
    if (next !== null) changed = true;
    members.push(next === null ? member : { ...member, value: next });
  }
  return changed ? { kind: "object", members } : null;
}

const TABLE_SUFFIX = "_table";

function stringOf(node: JsonNode): string | null {
  return node.kind === "scalar" && node.text.startsWith('"')
    ? (JSON.parse(node.text) as string)
    : null;
}

/**
 * The node without the listed columns of the tables a record embeds, or null when it held none.
 * A record states a table as a member `{name}_table` whose `columns` lists the column names, and its
 * rows as the sibling member `{name}` (each row an array in the columns' order, or an object): the
 * listed columns leave both, as they leave the table's TSV file.
 */
function withoutTableColumns(node: JsonNode, columns: ReadonlySet<string>): JsonNode | null {
  if (node.kind === "scalar" || columns.size === 0) return null;
  if (node.kind === "array") {
    let changed = false;
    const items = node.items.map((item) => {
      const next = withoutTableColumns(item, columns);
      if (next === null) return item;
      changed = true;
      return next;
    });
    return changed ? { kind: "array", items } : null;
  }
  const dropped = new Map<string, { indices: Set<number>; width: number }>();
  for (const member of node.members) {
    if (!member.name.endsWith(TABLE_SUFFIX) || member.value.kind !== "object") continue;
    const list = member.value.members.find((m) => m.name === "columns")?.value;
    if (list?.kind !== "array") continue;
    const names = list.items.map(stringOf);
    const indices = new Set(names.flatMap((n, i) => (n !== null && columns.has(n) ? [i] : [])));
    if (indices.size > 0) {
      dropped.set(member.name.slice(0, -TABLE_SUFFIX.length), { indices, width: names.length });
    }
  }
  let changed = false;
  const members = node.members.map((member): JsonMember => {
    const tableOf = member.name.endsWith(TABLE_SUFFIX)
      ? dropped.get(member.name.slice(0, -TABLE_SUFFIX.length))
      : undefined;
    if (tableOf !== undefined && member.value.kind === "object") {
      changed = true;
      return {
        ...member,
        value: {
          kind: "object",
          members: member.value.members.map((m) =>
            m.name === "columns" && m.value.kind === "array"
              ? {
                  ...m,
                  value: {
                    kind: "array",
                    items: m.value.items.filter((_, i) => !tableOf.indices.has(i)),
                  },
                }
              : m,
          ),
        },
      };
    }
    const rowsOf = dropped.get(member.name);
    if (rowsOf !== undefined && member.value.kind === "array") {
      changed = true;
      const items = member.value.items.map((row): JsonNode => {
        if (row.kind === "array") {
          if (row.items.length !== rowsOf.width) {
            throw new PublicViewError(
              "layout",
              `a row of ${member.name} is not as wide as its columns`,
            );
          }
          return { kind: "array", items: row.items.filter((_, i) => !rowsOf.indices.has(i)) };
        }
        if (row.kind === "object") {
          return { kind: "object", members: row.members.filter((m) => !columns.has(m.name)) };
        }
        throw new PublicViewError(
          "layout",
          `a row of ${member.name} is neither an array nor an object`,
        );
      });
      return { ...member, value: { kind: "array", items } };
    }
    const next = withoutTableColumns(member.value, columns);
    if (next === null) return member;
    changed = true;
    return { ...member, value: next };
  });
  return changed ? { kind: "object", members } : null;
}

/**
 * Parse a JSON file, apply `change` to its tree, and write the changed tree in the input's layout
 * with its final newline; the input itself when `change` returns null.
 */
function changeJson(bytes: Uint8Array, change: (tree: JsonNode) => JsonNode | null): Uint8Array {
  const text = decodeUtf8(bytes);
  const tree = new Parser(text).document();
  const changed = change(tree);
  if (changed === null) return bytes;
  const newline = text.endsWith("\n") ? "\n" : "";
  const body = newline === "" ? text : text.slice(0, -1);
  const layout = LAYOUTS.find((candidate) => serialize(tree, candidate, 0) === body);
  if (layout === undefined) {
    throw new PublicViewError(
      "layout",
      "the file's layout is not one a recipe writes (no indentation, two or four spaces), so its public copy would not keep its other bytes",
    );
  }
  return encodeText(`${serialize(changed, layout, 0)}${newline}`);
}

/**
 * A JSON file without the listed members (`PUBLIC_REDACTED_KEYS` wherever they occur,
 * `PUBLIC_REDACTED_PARENTED` under their parent only, by default) and without the listed columns
 * (`PUBLIC_REDACTED_COLUMNS`) of a table the file embeds (`withoutTableColumns`: a `{name}_table`
 * member's `columns` and the sibling `{name}` rows), every other byte as the input wrote it, in the input's layout and with its final newline if it had one; the input itself when it
 * held none.
 * Throws `PublicViewError`: `not_utf8`, `not_json`, or `layout` when the input's layout is not one
 * the function can reproduce exactly.
 */
export function redactJson(
  bytes: Uint8Array,
  keys: readonly string[] = PUBLIC_REDACTED_KEYS,
  parented: readonly { parent: string; member: string }[] = PUBLIC_REDACTED_PARENTED,
  columns: readonly string[] = PUBLIC_REDACTED_COLUMNS,
): Uint8Array {
  const byParent = new Map<string, Set<string>>();
  for (const { parent, member } of parented) {
    byParent.set(parent, (byParent.get(parent) ?? new Set()).add(member));
  }
  const removal: Removal = { names: new Set(keys), parented: byParent };
  return changeJson(bytes, (tree) => {
    const members = without(tree, removal, null);
    return withoutTableColumns(members ?? tree, new Set(columns)) ?? members;
  });
}

// ---- digests -----------------------------------------------------------------------------------

/** A file's public digest and size, keyed in a `DigestMap` by its full form's digest. */
export interface PublicDigest {
  sha256: string;
  size: number;
}

/** Full digest (64 lowercase hexadecimal digits) to the same file's public digest and size. */
export type DigestMap = ReadonlyMap<string, PublicDigest>;

const SIZE_MEMBERS = new Set(["size", "bytes"]);
const DIGEST_PREFIX = "sha256:";

/** The public form of a string scalar that names a full digest of `map`, or null. */
function publicDigestOf(text: string, map: DigestMap): { raw: string; to: PublicDigest } | null {
  // a digest is written without escapes; a string with one is not a digest
  if (text.length !== 66 && text.length !== 66 + DIGEST_PREFIX.length) return null;
  const value = text.slice(1, -1);
  const prefix = value.startsWith(DIGEST_PREFIX) ? DIGEST_PREFIX : "";
  const to = map.get(value.slice(prefix.length));
  return to === undefined ? null : { raw: `"${prefix}${to.sha256}"`, to };
}

function digestsRewritten(node: JsonNode, map: DigestMap): JsonNode | null {
  if (node.kind === "scalar") return null;
  if (node.kind === "array") {
    let changed = false;
    const items = node.items.map((item) => {
      const found = item.kind === "scalar" ? publicDigestOf(item.text, map) : null;
      const next = found === null ? digestsRewritten(item, map) : scalar(found.raw);
      if (next === null) return item;
      changed = true;
      return next;
    });
    return changed ? { kind: "array", items } : null;
  }
  let changed = false;
  const sizes = new Set<number>();
  const members = node.members.map((member) => {
    const found = member.value.kind === "scalar" ? publicDigestOf(member.value.text, map) : null;
    if (found !== null) sizes.add(found.to.size);
    const next = found === null ? digestsRewritten(member.value, map) : scalar(found.raw);
    if (next === null) return member;
    changed = true;
    return { ...member, value: next };
  });
  if (!changed) return null;
  const sized = members.filter((m) => SIZE_MEMBERS.has(m.name));
  if (sized.length > 0 && sizes.size > 1) {
    throw new PublicViewError("digest", "an object names two rewritten digests beside one size");
  }
  const [size] = sizes;
  return {
    kind: "object",
    members:
      size === undefined
        ? members
        : members.map((m) =>
            SIZE_MEMBERS.has(m.name) ? { ...m, value: scalar(String(size)) } : m,
          ),
  };
}

function scalar(text: string): JsonNode {
  return { kind: "scalar", text };
}

/**
 * A JSON file whose string values that name a full digest of `map` (bare or `sha256:`-prefixed, as
 * written) name the public digest instead, in the same form, with a `size` or `bytes` member of the
 * same object set to the public size; every other byte as the input wrote it, in its layout; the
 * input itself when it names none.
 * Throws `PublicViewError` as `redactJson` does, and `digest` when one object names two rewritten
 * digests beside a size.
 */
export function rewriteDigests(bytes: Uint8Array, map: DigestMap): Uint8Array {
  if (map.size === 0) return bytes;
  return changeJson(bytes, (tree) => {
    if (tree.kind === "scalar") {
      const found = publicDigestOf(tree.text, map);
      return found === null ? null : scalar(found.raw);
    }
    return digestsRewritten(tree, map);
  });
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
  return encodeText(`${rows.join(eol)}${final ? eol : ""}`);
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

/** One product file's public copy: the bytes the public bucket holds, their size and digest. */
export interface PublicCopy {
  path: string;
  bytes: Uint8Array;
  size: number;
  sha256: string;
  /** True for a private-full file, whose full form goes to the private records bucket. */
  redacted: boolean;
}

/** How many times `publicCopies` rewrites references before it gives up on a cycle. */
export const PUBLIC_COPY_PASSES = 8;
const HEX64 = /[0-9a-f]{64}/g;

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Every product file's public copy, to a fixpoint: each private-full file redacted
 * (`redactProductFile`), then each private-full JSON file's references to every file whose public
 * bytes differ from its full bytes rewritten to the public digest and size (`rewriteDigests`, always
 * from the redacted bytes), repeated until no digest changes.
 * Any other file is its full bytes.
 * Throws `PublicViewError`: as the redactions do; `fixpoint` when the references have not settled
 * after `PUBLIC_COPY_PASSES` passes (files that name each other); and `routing` when any public copy
 * still holds the full digest of a file whose public bytes differ (a file the patterns do not cover,
 * or a reference `rewriteDigests` does not read).
 */
export async function publicCopies(
  files: readonly { path: string; bytes: Uint8Array }[],
): Promise<PublicCopy[]> {
  const full = await Promise.all(files.map((f) => sha256Hex(f.bytes)));
  const redacted = files.map((f) => redactProductFile(f.path, f.bytes));
  const rewritable = files.map((f) => isPrivateFull(f.path) && f.path.endsWith(".json"));
  const base = await Promise.all(
    redacted.map((b, i) => (b === files[i].bytes ? full[i] : sha256Hex(b))),
  );
  let bytes = redacted;
  let digests = base;
  let settled = false;
  for (let pass = 0; pass < PUBLIC_COPY_PASSES && !settled; pass++) {
    const map = new Map<string, PublicDigest>();
    digests.forEach((digest, i) => {
      if (digest !== full[i]) map.set(full[i], { sha256: digest, size: bytes[i].length });
    });
    const next = redacted.map((b, i) => (rewritable[i] ? rewriteDigests(b, map) : b));
    const nextDigests = await Promise.all(
      next.map((b, i) => (b === redacted[i] ? base[i] : sha256Hex(b))),
    );
    settled = nextDigests.every((digest, i) => digest === digests[i]);
    bytes = next;
    digests = nextDigests;
  }
  if (!settled) {
    throw new PublicViewError(
      "fixpoint",
      `the product's digest references did not settle in ${PUBLIC_COPY_PASSES} passes`,
    );
  }
  const changed = new Set(full.filter((digest, i) => digest !== digests[i]));
  const decoder = new TextDecoder("utf-8");
  bytes.forEach((b, i) => {
    const leaked = decoder
      .decode(b)
      .match(HEX64)
      ?.find((hex) => changed.has(hex));
    if (leaked !== undefined) {
      throw new PublicViewError(
        "routing",
        `the public copy of ${files[i].path} holds the full digest ${leaked} of a redacted file`,
      );
    }
  });
  return files.map((f, i) => ({
    path: f.path,
    bytes: bytes[i],
    size: bytes[i].length,
    sha256: digests[i],
    redacted: isPrivateFull(f.path),
  }));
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
