/**
 * The quality inventory, its sentences and its reader (ADR 0146 decisions 3 and 4, epic #2524 phase 0a).
 *
 * `quality/inventory.json` declares every quality element a NEMAR surface can show, once: its axis,
 * level, the datatypes it applies to and the ones NEMAR has a producer for, its evidence, fixability,
 * direction, display name, unit, precision, definition, exported variable, producers, fix sentence and
 * prerequisites. `quality/copy.json` holds every state, banner, reason and fix sentence. Both are
 * copied by digest (`quality/SHA256SUMS.json`, written by `quality/build-sums.mjs`) by the website, so
 * no surface writes a name, a unit or a sentence of its own (ADR 0045's pattern for account copy).
 *
 * The documents are closed (`.strict()`): NEMAR authors them, and an unknown key is a bug to refuse.
 * Every string cap counts code points, as JSON Schema does, so zod and Ajv on `inventory.schema.json`
 * give the same verdict (test/quality-inventory-contract.unit.test.ts holds them to each other).
 * The rules a schema cannot state are {@link qualityInventoryProblem}'s. Pure: no I/O.
 */

import { z } from "zod";
import copyDocument from "./quality/copy.json" with { type: "json" };
import inventoryDocument from "./quality/inventory.json" with { type: "json" };

export const QUALITY_INVENTORY_FORMAT = "nemar.quality-inventory.v1";
export const QUALITY_COPY_FORMAT = "nemar.quality-copy.v1";
/** The format word of `quality/SHA256SUMS.json`, which the website's copy script reads. */
export const QUALITY_CONTRACT_FILES_FORMAT = "nemar.contract-files.v1";

/** The three axes a panel is drawn for. */
export const QUALITY_AXES = ["signal", "metadata", "annotation"] as const;
/** An element's axis: the three axes, and `precondition`, which is not an axis and has no panel. */
export const QUALITY_ELEMENT_AXES = [...QUALITY_AXES, "precondition"] as const;
export const QUALITY_LEVELS = ["dataset", "recording", "channel", "component", "event"] as const;
export const QUALITY_DATATYPES = ["eeg", "meg", "ieeg", "emg", "nirs", "motion"] as const;
export const QUALITY_EVIDENCE = [
  "file_fact",
  "validator",
  "pipeline",
  "model_judged",
  "curated",
] as const;
export const QUALITY_FIXABILITY = ["author", "curator", "upstream", "intrinsic"] as const;
export const QUALITY_DIRECTIONS = ["higher_better", "lower_better", "none"] as const;
/** neuroschema 0.7.0 `qualityState`, word for word (held to the vendored bundle by a test). */
export const QUALITY_STATES = [
  "measured",
  "not_applicable",
  "not_supported",
  "not_processed",
  "not_computable",
  "failed",
  "unknown",
  "withheld",
] as const;
/** neuroschema 0.7.0 `qualityItemResult.value` without null. */
export const QUALITY_VALUES = ["present", "placeholder", "absent"] as const;
/** What an element's `with` and `of` count. */
export const QUALITY_COUNT_UNITS = ["recordings", "participants", "dataset"] as const;
export const QUALITY_PRODUCER_KINDS = [
  "recipe",
  "checker",
  "validator",
  "reader",
  "platform",
  "person",
] as const;

/** Every placeholder a copy sentence may use; in a `fix.*` sentence `{count}` is `of - with`. */
export const QUALITY_COPY_PLACEHOLDERS = [
  "count",
  "total",
  "datatype",
  "reason",
  "code",
  "rule",
  "version",
  "old_version",
  "current_version",
  "checker",
  "old_checker_version",
  "current_checker_version",
  "variable",
  "display",
  "blocking",
  "errors",
  "warnings",
  "missing",
  "word",
  "present",
  "fix",
  "recorded",
] as const;

/**
 * Key prefixes a reader (the website, the CLI) reads by name; any other key must be referenced by an
 * element or a reason. A `{datatype}` placeholder is filled with the `datatype.<word>` sentence (MEG,
 * iEEG), never the raw word; a not-computable sentence is chosen by the element's `count_unit`
 * (`not_computable.<unit>`, `not_computable.blocked_by.<unit>`).
 */
export const QUALITY_COPY_READ_PREFIXES = [
  "state.",
  "state_word.",
  "value.",
  "qualifier.",
  "tally.",
  "coverage.",
  "banner.",
  "not_computable.",
  "info.",
  "footer.",
  "proxy.",
  "precondition.",
  "axis.",
  "heading.",
  "legend.",
  "datatype.",
  "fix.mirror",
  "fix.docs_link",
] as const;

/** A string of `min` to `max` code points (JSON Schema counts code points; `.max` counts UTF-16 units). */
const codePoints = (min: number, max: number, base = z.string()) =>
  base.refine((s) => {
    const n = [...s].length;
    return n >= min && n <= max;
  }, `${min} to ${max} code points`);

/** An array without a repeated item (JSON Schema `uniqueItems` over strings). */
const unique = <T extends z.ZodTypeAny>(item: T, min = 0) =>
  z
    .array(item)
    .min(min)
    .refine((a) => new Set(a).size === a.length, "items are unique");

const VERSION_RE = /^(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})(?![\s\S])/;
const ELEMENT_ID_RE =
  /^(signal|metadata|annotation|precondition)\.[a-z][A-Za-z0-9_]{0,63}(?![\s\S])/;
const WORD_RE = /^[a-z][a-z0-9_]{0,63}(?![\s\S])/;
const PRODUCER_ID_RE = /^[a-z@][a-z0-9@/._-]{0,63}(?![\s\S])/;
const PRODUCER_VERSION_RE = /^[0-9A-Za-z][0-9A-Za-z.+_-]*(?![\s\S])/;
const PROFILE_ID_RE = /^[a-z][a-z0-9-]{0,63}(?![\s\S])/;
const METRIC_NAME_RE = /^[A-Za-z][A-Za-z0-9_-]*(:[A-Za-z][A-Za-z0-9_-]*)?(?![\s\S])/;
const COPY_KEY_RE = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+(?![\s\S])/;

const elementId = z.string().regex(ELEMENT_ID_RE);
const word = z.string().regex(WORD_RE);
const datatype = z.enum(QUALITY_DATATYPES);
const state = z.enum(QUALITY_STATES);

export const QualityProducerSchema = z
  .object({
    kind: z.enum(QUALITY_PRODUCER_KINDS),
    current_version: codePoints(1, 64, z.string().regex(PRODUCER_VERSION_RE)).nullable(),
  })
  .strict();

export const QualityProfileSchema = z
  .object({
    id: z.string().regex(PROFILE_ID_RE),
    description: codePoints(1, 1000),
  })
  .strict();

export const QualityReasonSchema = z
  .object({
    word,
    states: unique(state, 1),
    copy: codePoints(0, 128, z.string().regex(/^reason\.[a-z][a-z0-9_]{0,63}(?![\s\S])/)),
    blocks_on: elementId.nullable(),
  })
  .strict();

export const QualityElementSchema = z
  .object({
    id: elementId,
    axis: z.enum(QUALITY_ELEMENT_AXES),
    level: z.enum(QUALITY_LEVELS),
    applies_to: unique(datatype, 1),
    not_applicable_reason: word.nullable(),
    supported_for: unique(datatype),
    evidence: z.enum(QUALITY_EVIDENCE),
    fixability: z.enum(QUALITY_FIXABILITY),
    direction: z.enum(QUALITY_DIRECTIONS),
    display_name: codePoints(1, 48),
    short_name: codePoints(1, 24).nullable(),
    unit: codePoints(1, 16).nullable(),
    display_precision: z.number().int().min(0).max(6).nullable(),
    display_scale: z.number().nullable(),
    count_unit: z.enum(QUALITY_COUNT_UNITS),
    definition: codePoints(1, 500),
    exported_variable: codePoints(0, 128, z.string().regex(METRIC_NAME_RE)).nullable(),
    producers: unique(z.string().regex(PRODUCER_ID_RE), 1),
    fix: codePoints(0, 128, z.string().regex(/^fix\.[a-z][a-z0-9_]{0,63}(?![\s\S])/)).nullable(),
    prerequisites: unique(elementId),
    profiles: unique(z.string().regex(PROFILE_ID_RE)),
  })
  .strict();

export const QualityInventorySchema = z
  .object({
    format: z.literal(QUALITY_INVENTORY_FORMAT),
    item_set_version: z.string().regex(VERSION_RE),
    neuroschema_version: z.string().regex(VERSION_RE),
    producers: z
      .record(z.string().regex(PRODUCER_ID_RE), QualityProducerSchema)
      .refine((o) => Object.keys(o).length >= 1, "at least one producer"),
    profiles: z.array(QualityProfileSchema).max(64),
    reasons: z.array(QualityReasonSchema).max(256),
    elements: z.array(QualityElementSchema).min(1).max(512),
  })
  .strict();

export const QualityCopySchema = z
  .object({
    format: z.literal(QUALITY_COPY_FORMAT),
    copy: z.record(z.string().regex(COPY_KEY_RE), z.string().min(1)),
  })
  .strict();

export type QualityProducer = z.infer<typeof QualityProducerSchema>;
export type QualityProfile = z.infer<typeof QualityProfileSchema>;
export type QualityReason = z.infer<typeof QualityReasonSchema>;
export type QualityElement = z.infer<typeof QualityElementSchema>;
export type QualityInventory = z.infer<typeof QualityInventorySchema>;
/** A value with every nested object and array read-only. */
export type DeepReadonly<T> = T extends readonly (infer U)[]
  ? readonly DeepReadonly<U>[]
  : T extends object
    ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
    : T;
export type ReadonlyQualityElement = DeepReadonly<QualityElement>;
export type ReadonlyQualityInventory = DeepReadonly<QualityInventory>;
export type QualityState = (typeof QUALITY_STATES)[number];
export type QualityAxis = (typeof QUALITY_AXES)[number];
export type QualityElementAxis = (typeof QUALITY_ELEMENT_AXES)[number];
export type QualityDatatype = (typeof QUALITY_DATATYPES)[number];

/** Freeze a parsed document and everything in it, so a shared value cannot be changed by one reader. */
function deepFreeze<T>(value: T): DeepReadonly<T> {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const member of Object.values(value)) deepFreeze(member);
    Object.freeze(value);
  }
  return value as DeepReadonly<T>;
}

/**
 * The committed inventory, parsed at import (a malformed file fails every importer at once) and
 * deep-frozen: every reader shares it, so a push or an assignment throws.
 */
export const QUALITY_INVENTORY: ReadonlyQualityInventory = deepFreeze(
  QualityInventorySchema.parse(inventoryDocument),
);
/** The committed sentences, by dotted key. */
export const QUALITY_COPY: Readonly<Record<string, string>> = Object.freeze(
  QualityCopySchema.parse(copyDocument).copy,
);

/** The current version of a producer, or null when not built or unversioned; readers derive checker-version staleness from it. Throws on a producer the inventory does not declare. */
export function qualityProducerVersion(producer: string): string | null {
  const declared = Object.hasOwn(QUALITY_INVENTORY.producers, producer)
    ? QUALITY_INVENTORY.producers[producer]
    : undefined;
  if (declared === undefined) throw new Error(`quality producer ${producer} is not declared`);
  return declared.current_version;
}

export const QUALITY_INVENTORY_PROBLEMS = [
  "id_repeated",
  "id_axis_mismatch",
  "supported_outside_applies",
  "not_applicable_reason_mismatch",
  "reason_unknown",
  "reason_state_mismatch",
  "prerequisite_unknown",
  "prerequisite_cycle",
  "profile_unknown",
  "fix_key_unknown",
  "fix_on_intrinsic",
  "copy_key_unknown",
  "copy_key_unread",
  "copy_placeholder_unknown",
  "precondition_level",
  "producer_unknown",
  "fix_href_missing",
] as const;
export type QualityInventoryProblem = (typeof QUALITY_INVENTORY_PROBLEMS)[number];

const PLACEHOLDER_RE = /\{([^{}]*)\}/g;
const placeholdersOf = (sentence: string) =>
  [...sentence.matchAll(PLACEHOLDER_RE)].map((m) => m[1]);
const repeats = (values: readonly string[]) => new Set(values).size !== values.length;

/** Whether the prerequisite graph (element id -> prerequisite ids) has a cycle. */
function hasCycle(edges: ReadonlyMap<string, readonly string[]>): boolean {
  const done = new Set<string>();
  const onPath = new Set<string>();
  const visit = (id: string): boolean => {
    if (onPath.has(id)) return true;
    if (done.has(id)) return false;
    onPath.add(id);
    for (const next of edges.get(id) ?? []) if (visit(next)) return true;
    onPath.delete(id);
    done.add(id);
    return false;
  };
  return [...edges.keys()].some(visit);
}

/**
 * The first rule broken, in {@link QUALITY_INVENTORY_PROBLEMS} order, or null. Pure; reads only its
 * arguments. `id_repeated` covers element ids, reason words and profile ids; `prerequisite_unknown`
 * covers a reason's `blocks_on` too. A copy key is referenced when an element names it as its `fix`
 * (or it is that fix's `.href`) or a reason names it as its `copy`.
 */
export function qualityInventoryProblem(
  inventory: ReadonlyQualityInventory,
  copy: Readonly<Record<string, string>>,
): QualityInventoryProblem | null {
  const { elements, reasons, profiles, producers } = inventory;
  const ids = elements.map((e) => e.id);
  const idSet = new Set(ids);
  const reasonByWord = new Map(reasons.map((r) => [r.word, r]));
  const profileIds = new Set(profiles.map((p) => p.id));
  const hasKey = (key: string) => Object.hasOwn(copy, key);

  if (repeats(ids) || repeats(reasons.map((r) => r.word)) || repeats(profiles.map((p) => p.id))) {
    return "id_repeated";
  }
  if (elements.some((e) => e.id.split(".")[0] !== e.axis)) return "id_axis_mismatch";
  if (elements.some((e) => e.supported_for.some((d) => !e.applies_to.includes(d)))) {
    return "supported_outside_applies";
  }
  const allSix = (e: ReadonlyQualityElement) =>
    QUALITY_DATATYPES.every((d) => e.applies_to.includes(d));
  if (elements.some((e) => (e.not_applicable_reason === null) !== allSix(e))) {
    return "not_applicable_reason_mismatch";
  }
  const named = elements.flatMap((e) =>
    e.not_applicable_reason === null ? [] : [e.not_applicable_reason],
  );
  if (named.some((w) => !reasonByWord.has(w))) return "reason_unknown";
  if (named.some((w) => !reasonByWord.get(w)?.states.includes("not_applicable"))) {
    return "reason_state_mismatch";
  }
  if (
    elements.some((e) => e.prerequisites.some((p) => !idSet.has(p))) ||
    reasons.some((r) => r.blocks_on !== null && !idSet.has(r.blocks_on))
  ) {
    return "prerequisite_unknown";
  }
  if (hasCycle(new Map(elements.map((e) => [e.id, e.prerequisites])))) return "prerequisite_cycle";
  if (elements.some((e) => e.profiles.some((p) => !profileIds.has(p)))) return "profile_unknown";
  if (elements.some((e) => e.fix !== null && !hasKey(e.fix))) return "fix_key_unknown";
  if (elements.some((e) => e.fixability === "intrinsic" && e.fix !== null)) {
    return "fix_on_intrinsic";
  }
  if (reasons.some((r) => !hasKey(r.copy))) return "copy_key_unknown";
  const referenced = new Set<string>([
    ...reasons.map((r) => r.copy),
    ...elements.flatMap((e) => (e.fix === null ? [] : [e.fix, `${e.fix}.href`])),
  ]);
  const read = (key: string) =>
    referenced.has(key) || QUALITY_COPY_READ_PREFIXES.some((prefix) => key.startsWith(prefix));
  if (Object.keys(copy).some((key) => !read(key))) return "copy_key_unread";
  const vocabulary: readonly string[] = QUALITY_COPY_PLACEHOLDERS;
  if (
    Object.values(copy).some((sentence) =>
      placeholdersOf(sentence).some((name) => !vocabulary.includes(name)),
    )
  ) {
    return "copy_placeholder_unknown";
  }
  if (elements.some((e) => e.axis === "precondition" && e.level !== "dataset")) {
    return "precondition_level";
  }
  if (elements.some((e) => e.producers.some((p) => !Object.hasOwn(producers, p)))) {
    return "producer_unknown";
  }
  if (elements.some((e) => e.fix !== null && !hasKey(`${e.fix}.href`))) return "fix_href_missing";
  return null;
}

/** How one element applies to a dataset's datatypes. */
export interface QualityElementApplication {
  /** The inventory's own element, frozen. */
  element: ReadonlyQualityElement;
  /** Datatypes the element applies to and NEMAR has a producer for. */
  applies: QualityDatatype[];
  /** Datatypes a declared rule says the element does not apply to. */
  notApplicable: QualityDatatype[];
  /** Datatypes the element applies to and NEMAR has no producer for yet. */
  notSupported: QualityDatatype[];
}

/**
 * Each element of the axis for a dataset's datatypes, with how it applies: every element of the
 * inventory whose applies_to or not_applicable covers a listed datatype, in inventory order. A string
 * that is not a quality datatype is ignored; a repeated one counts once, in first-seen order.
 */
export function qualityElementsFor(
  axis: QualityElementAxis,
  datatypes: readonly string[],
): QualityElementApplication[] {
  const known: readonly string[] = QUALITY_DATATYPES;
  const listed = [...new Set(datatypes)].filter((d): d is QualityDatatype => known.includes(d));
  if (listed.length === 0) return [];
  return QUALITY_INVENTORY.elements
    .filter((element) => element.axis === axis)
    .map((element) => ({
      element,
      applies: listed.filter(
        (d) => element.applies_to.includes(d) && element.supported_for.includes(d),
      ),
      notApplicable: listed.filter((d) => !element.applies_to.includes(d)),
      notSupported: listed.filter(
        (d) => element.applies_to.includes(d) && !element.supported_for.includes(d),
      ),
    }));
}

/** A copy sentence with its placeholders filled; throws on an unknown key or a missing placeholder value. */
export function fillQualityCopy(
  key: string,
  values: Readonly<Record<string, string | number>> = {},
): string {
  if (!Object.hasOwn(QUALITY_COPY, key)) throw new Error(`quality copy key ${key} is not declared`);
  return QUALITY_COPY[key].replace(PLACEHOLDER_RE, (_, name: string) => {
    if (!Object.hasOwn(values, name)) {
      throw new Error(`quality copy ${key} needs a value for {${name}}`);
    }
    return String(values[name]);
  });
}
