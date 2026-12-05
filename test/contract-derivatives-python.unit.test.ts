/**
 * The version 2 digests of the derivative store (ADR 0123, amendment 2026-11-16), checked against a
 * SECOND implementation written in Python. `nemar.store-locations.v1` and `nemar.input-digest.v2`
 * are language-neutral definitions that nemar-process reproduces in Python (`common/zarr_input.py`),
 * and the two languages read JSON differently: Python reads the number `-0` as the integer 0 and a
 * 400-digit integer as an `int` that `float()` refuses, where `JSON.parse` reads negative zero and
 * Infinity, and Python's `True` is an `int`. So a vector file both languages read is not enough: the
 * Python side has to run, for the vectors and for the edge cases below. It also replays every
 * `derivative_key` vector, version 1 and the version 2 key of ADR 0140 (`serving_index`), and every
 * refused one, so the key's cross-language claim is tested and not only stated.
 *
 * One `uv run --no-project --python 3.12 python -I -c HARNESS` call per run. HARNESS is written in
 * this file with only `json`, `struct`, `hashlib`, `math` and `re` and imports no repository code. It
 * reads the vectors file itself with Python's `json` and a table of extra cases on stdin, which this
 * file writes as JSON TEXT and never through `JSON.stringify` (which writes negative zero as `0`).
 * It answers each text, digest and refusal; this file requires every answer to equal the module's
 * and, for a vector, the file's.
 *
 * The suite is skipped on a machine without `uv` and FAILS where `NEMAR_REQUIRE_SCRUB_TOOLS=1` (CI's
 * `unit-pure-shard` job sets it and installs `uv`). Needs network when `uv` has no Python 3.12.
 */

import { beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DerivativeContractError,
  type DerivativeKeyFields,
  type StoreRowV2,
  type StoreUnreadRow,
  derivativeKey,
  derivativeKeyText,
  inputDigestV2,
  inputDigestV2Text,
  inputDigestV3,
  inputDigestV3Text,
  storeLocationsSha256,
  storeLocationsText,
} from "../shared/contract/derivatives.js";
import { toolOrFail } from "./scrub/helpers/require-tools";

const VECTORS_PATH = join(import.meta.dir, "../shared/contract/derivatives-vectors.json");

/** Read with `JSON.parse`, as the unit test does: `__proto__` is an own key in one vector. */
const FILE = JSON.parse(readFileSync(VECTORS_PATH, "utf8")) as {
  store_locations: Array<{
    name: string;
    labels: unknown;
    attributes: unknown;
    text: string;
    sha256: string;
    also_with?: Array<{ labels?: unknown; attributes?: unknown }>;
  }>;
  input_digest_v2: Array<{ name: string; rows: unknown; text: string; digest: string }>;
  input_digest_v3: Array<{
    name: string;
    read: unknown;
    unread: unknown;
    text: string;
    digest: string;
  }>;
  derivative_key: Array<{
    name: string;
    fields: Record<string, string>;
    text: string;
    key: string;
  }>;
  refused: {
    derivative_key: Array<{ name: string; fields: Record<string, unknown> }>;
    store_locations: Array<{ name: string; labels: unknown; attributes: unknown }>;
    input_digest_v2: Array<{ name: string; field: string; rows: unknown }>;
    input_digest_v3: Array<{ name: string; field: string; read: unknown; unread: unknown }>;
  };
};

/**
 * The second implementation of items 1 and 2 of the definition: independent code, standard library
 * only. `String.raw` keeps the Python backslashes as written. Anything but a refusal that the
 * harness itself raises is reported as a `crash` answer, so a missing guard shows as a differing
 * answer for that case and not as a dead process.
 */
const HARNESS = String.raw`
import hashlib, json, math, re, struct, sys

class Refused(Exception):
    def __init__(self, message, field=None):
        super().__init__(message)
        self.field = field

DIGEST = re.compile(r"[0-9a-f]{64}")

def lone_surrogate(text):
    return any(0xD800 <= ord(ch) <= 0xDFFF for ch in text)

def header_text(text):
    if "\r" in text or "\n" in text or lone_surrogate(text):
        raise Refused("text that enters the text holds a line feed, carriage return or lone surrogate")
    return text

def is_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool)

def hex64(value):
    if value == 0:
        value = 0.0
    return struct.pack(">d", value).hex()

def coordinates(entry):
    if not isinstance(entry, list) or len(entry) != 3:
        return None
    out = []
    for value in entry:
        if not is_number(value):
            return None
        try:
            as_float = float(value)
        except OverflowError:
            return None
        if not math.isfinite(as_float):
            return None
        out.append(as_float)
    return out

def locations_text(labels, attributes):
    if not isinstance(labels, list) or len(labels) == 0:
        raise Refused("labels must be a list of at least one entry")
    for entry in labels:
        if entry is not None and not isinstance(entry, str):
            raise Refused("a label is not text")
    if not isinstance(attributes, dict):
        raise Refused("attributes must be an object")
    positions = attributes.get("electrode_positions")
    if positions is not None and not isinstance(positions, dict):
        raise Refused("electrode_positions must be an object")

    def stated(key):
        value = attributes.get(key)
        return value if isinstance(value, str) else ""

    system = stated("electrode_coordinate_system")
    units = stated("electrode_coordinate_units")
    lines = ["nemar.store-locations.v1"]
    lines.append("system " + header_text(system) if positions is not None and system != "" else "system")
    lines.append("units " + header_text(units) if positions is not None and units != "" else "units")
    named = positions is not None and all(isinstance(entry, str) and entry != "" for entry in labels)
    for label in labels:
        found = coordinates(positions.get(label)) if named else None
        lines.append("position " + " ".join(hex64(v) for v in found) if found else "position")
    return "\n".join(lines) + "\n"

def row_text(value, field):
    if not isinstance(value, str) or value == "":
        raise Refused(field + " must be non-empty text", field)
    if "\r" in value or "\n" in value or "\t" in value or lone_surrogate(value):
        raise Refused(field + " holds a tab, carriage return, line feed or lone surrogate", field)
    return value

def digest_text(rows):
    if not isinstance(rows, list) or len(rows) == 0:
        raise Refused("an input digest needs at least one store", "stores_content")
    entries = []
    for row in rows:
        if not isinstance(row, dict):
            raise Refused("a row is not an object", "stores_content")
        path = row_text(row.get("path"), "path")
        group = row_text(row.get("group"), "group")
        content = row.get("content_sha256")
        if not isinstance(content, str) or DIGEST.fullmatch(content) is None:
            raise Refused("content_sha256 must be 64 lowercase hexadecimal digits", "content_sha256")
        locations = row.get("locations")
        if not isinstance(locations, str) or not (locations == "none" or DIGEST.fullmatch(locations)):
            raise Refused("locations must be none or 64 lowercase hexadecimal digits", "locations")
        entries.append((path.encode("utf-8"), path, group, content, locations))
    entries.sort(key=lambda entry: entry[0])
    for first, second in zip(entries, entries[1:]):
        if first[1] == second[1]:
            raise Refused("a path appears in two rows", "path")
    return "nemar.input-digest.v2\n" + "".join("\t".join(entry[1:]) + "\n" for entry in entries)

CODE = re.compile(r"[a-z0-9_]{1,40}")

def read_row_fields(row):
    path = row_text(row.get("path"), "path")
    group = row_text(row.get("group"), "group")
    content = row.get("content_sha256")
    if not isinstance(content, str) or DIGEST.fullmatch(content) is None:
        raise Refused("content_sha256 must be 64 lowercase hexadecimal digits", "content_sha256")
    locations = row.get("locations")
    if not isinstance(locations, str) or not (locations == "none" or DIGEST.fullmatch(locations)):
        raise Refused("locations must be none or 64 lowercase hexadecimal digits", "locations")
    return path, group, content, locations

def digest_v3_text(read, unread):
    """nemar.input-digest.v3: read rows as v2's, unread rows path TAB group TAB unread TAB code."""
    if not isinstance(read, list):
        raise Refused("the read rows must be a list", "stores_content")
    if not isinstance(unread, list):
        raise Refused("the unread rows must be a list", "stores_unread_rows")
    entries = []
    for row in read:
        if not isinstance(row, dict):
            raise Refused("a read row is not an object", "stores_content")
        entries.append(read_row_fields(row))
    for row in unread:
        if not isinstance(row, dict):
            raise Refused("an unread row is not an object", "stores_unread_rows")
        path = row_text(row.get("path"), "path")
        group = row_text(row.get("group"), "group")
        code = row.get("code")
        if not isinstance(code, str) or CODE.fullmatch(code) is None:
            raise Refused("code must be 1 to 40 of a-z, 0-9 and _", "code")
        entries.append((path, group, "unread", code))
    entries.sort(key=lambda entry: entry[0].encode("utf-8"))
    for first, second in zip(entries, entries[1:]):
        if first[0] == second[0]:
            raise Refused("a path appears in two rows", "path")
    return "nemar.input-digest.v3\n" + "".join("\t".join(entry) + "\n" for entry in entries)

def answer_digest_v3(case):
    try:
        text = digest_v3_text(case.get("read"), case.get("unread"))
    except Refused as error:
        return {"refused": True, "field": error.field}
    except Exception as error:
        return {"crash": type(error).__name__ + ": " + str(error)}
    return {"text": text, "digest": "sha256:" + sha256_of(text)}

def sha256_of(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()

def answer_locations(case):
    try:
        text = locations_text(case.get("labels"), case.get("attributes"))
    except Refused:
        return {"refused": True}
    except Exception as error:
        return {"crash": type(error).__name__ + ": " + str(error)}
    return {"text": text, "sha256": sha256_of(text)}

def answer_digest(rows):
    try:
        text = digest_text(rows)
    except Refused as error:
        return {"refused": True, "field": error.field}
    except Exception as error:
        return {"crash": type(error).__name__ + ": " + str(error)}
    return {"text": text, "digest": "sha256:" + sha256_of(text)}

KEY_FIELDS = ["dataset", "version", "recipe", "recipe_version", "engine", "input", "profile", "input_digest"]
KEY_RULES = {
    "dataset": r"[a-z]{2}[0-9]{6}",
    "version": r"[0-9A-Za-z._+-]{1,64}",
    "recipe": r"[a-z0-9-]{1,64}",
    "recipe_version": r"[0-9A-Za-z._+-]{1,64}",
    "engine": r"[0-9A-Za-z._+@-]{1,64}",
}
KEY_INPUTS = {"zarr": ("serving", r"sha256:[0-9a-f]{64}"), "bids": ("archive", r"git:[0-9a-f]{40}")}

def key_text(fields):
    """nemar.derivative-key.v1, or v2 with serving_index (ADR 0140): every rule a full match."""
    for name in KEY_FIELDS:
        if not isinstance(fields.get(name), str):
            raise Refused("not text", name)
    for name, rule in KEY_RULES.items():
        if re.fullmatch(rule, fields[name]) is None:
            raise Refused("outside its rule", name)
    if fields["input"] not in KEY_INPUTS:
        raise Refused("input", "input")
    profile, digest = KEY_INPUTS[fields["input"]]
    if fields["profile"] != profile:
        raise Refused("profile", "profile")
    if re.fullmatch(digest, fields["input_digest"]) is None:
        raise Refused("input_digest", "input_digest")
    lines = [f"{name} {fields[name]}" for name in KEY_FIELDS]
    if "serving_index" in fields:
        value = fields["serving_index"]
        if not isinstance(value, str) or re.fullmatch(r"none|sha256:[0-9a-f]{64}", value) is None:
            raise Refused("serving_index", "serving_index")
        if fields["input"] != "bids":
            raise Refused("serving_index on zarr", "serving_index")
        return "nemar.derivative-key.v2\n" + "".join(l + "\n" for l in lines) + f"serving_index {value}\n"
    return "nemar.derivative-key.v1\n" + "".join(l + "\n" for l in lines)

def answer_key(fields):
    try:
        text = key_text(fields)
    except Refused:
        return {"refused": True}
    except Exception as error:
        return {"crash": type(error).__name__ + ": " + str(error)}
    return {"text": text, "key": sha256_of(text)}

with open(sys.argv[1], encoding="utf-8") as handle:
    vectors = json.load(handle)
extra = json.load(sys.stdin)
locations = vectors["store_locations"]
out = {
    "locations": [answer_locations(v) for v in locations],
    "variants": [[answer_locations({**v, **w}) for w in v.get("also_with", [])] for v in locations],
    "digests": [answer_digest(v["rows"]) for v in vectors["input_digest_v2"]],
    "refused_locations": [answer_locations(v) for v in vectors["refused"]["store_locations"]],
    "refused_digests": [answer_digest(v["rows"]) for v in vectors["refused"]["input_digest_v2"]],
    "extra_locations": [answer_locations(c) for c in extra["locations"]],
    "extra_digests": [answer_digest(c["rows"]) for c in extra["digests"]],
    "digests_v3": [answer_digest_v3(v) for v in vectors["input_digest_v3"]],
    "refused_digests_v3": [answer_digest_v3(v) for v in vectors["refused"]["input_digest_v3"]],
    "extra_digests_v3": [answer_digest_v3(c) for c in extra["digests_v3"]],
    "keys": [answer_key(v["fields"]) for v in vectors["derivative_key"]],
    "refused_keys": [answer_key(v["fields"]) for v in vectors["refused"]["derivative_key"]],
}
json.dump(out, sys.stdout)
`;

// Integers at the edge of binary64: the least that rounds to infinity (the midpoint, ties to even)
// and the one below it, which rounds to the largest double. JSON text, so the digits stay exact.
const OVERFLOWS = (2n ** 1024n - 2n ** 970n).toString();
const LARGEST = (2n ** 1024n - 2n ** 970n - 1n).toString();
const FOUR_HUNDRED_DIGITS = `1${"0".repeat(399)}`;

const HEX_A = "a".repeat(64);
const HEX_B = "b".repeat(64);
const CAP = String.raw`"electrode_coordinate_system": "CapTrak", "electrode_coordinate_units": "mm"`;

/** One extra locations case as JSON text: the positions object text, then the attribute tail. */
function locationsCase(name: string, labels: string, attributes: string): string {
  return `{"name": ${JSON.stringify(name)}, "labels": ${labels}, "attributes": ${attributes}}`;
}

/** One extra input digest case as JSON text. */
function digestCase(name: string, rows: string): string {
  return `{"name": ${JSON.stringify(name)}, "rows": ${rows}}`;
}

/** A row as JSON text, with the locations field as text or left out when `undefined`. */
function row(
  path: string,
  locations: string | undefined,
  group = '"eeg"',
  content = HEX_A,
): string {
  const items = [
    `"path": ${path}`,
    `"group": ${group}`,
    `"content_sha256": ${JSON.stringify(content)}`,
  ];
  if (locations !== undefined) items.push(`"locations": ${locations}`);
  return `{${items.join(", ")}}`;
}

const EXTRA_LOCATIONS: string[] = [
  locationsCase(
    "every spelling of zero",
    '["A", "B", "C", "D"]',
    `{"electrode_positions": {"A": [-0, -0.0, 0], "B": [0e0, -0e0, -0.0e5], "C": [-1e-400, 1e-400, 0.0], "D": [0, 0, 0]}, ${CAP}}`,
  ),
  locationsCase(
    "float edges",
    '["A", "B", "C", "D"]',
    `{"electrode_positions": {"A": [5e-324, -5e-324, 2.2250738585072014e-308], "B": [1.7976931348623157e308, -1.7976931348623157e308, 0.1], "C": [-1.5e-7, 4.35, 1e22], "D": [123456.789e3, 1E2, 1e+2]}, ${CAP}}`,
  ),
  locationsCase(
    "integers beyond 2 to the 53",
    '["A", "B"]',
    `{"electrode_positions": {"A": [9007199254740993, -9007199254740993, 123456789012345678901234567890], "B": [1, 2, 3]}, ${CAP}}`,
  ),
  locationsCase(
    "the least integer that rounds to infinity",
    '["A", "B", "C"]',
    `{"electrode_positions": {"A": [${OVERFLOWS}, 1, 1], "B": [${LARGEST}, 1, 1], "C": [-${OVERFLOWS}, 1, 1]}, ${CAP}}`,
  ),
  locationsCase(
    "integers and floats beyond binary64",
    '["A", "B", "C", "D"]',
    `{"electrode_positions": {"A": [${FOUR_HUNDRED_DIGITS}, 1, 1], "B": [1, -${FOUR_HUNDRED_DIGITS}, 1], "C": [1, 1, 1e400], "D": [1, 1, -1E+999]}, ${CAP}}`,
  ),
  locationsCase(
    "a boolean beside numbers",
    '["A", "B", "C", "D"]',
    `{"electrode_positions": {"A": [true, 1, 1], "B": [1, false, 1], "C": [1, 1, true], "D": [1, 1, 1]}, ${CAP}}`,
  ),
  locationsCase(
    "values that are not numbers",
    '["A", "B", "C", "D", "E"]',
    `{"electrode_positions": {"A": ["1", 1, 1], "B": [null, 1, 1], "C": [[1], 1, 1], "D": [{"x": 1}, 1, 1], "E": [1, 1, 1]}, ${CAP}}`,
  ),
  locationsCase(
    "two channels with one label",
    '["A", "A"]',
    `{"electrode_positions": {"A": [1, 2, 3]}, ${CAP}}`,
  ),
  locationsCase(
    "an empty label",
    '["A", "", "C"]',
    `{"electrode_positions": {"A": [1, 2, 3], "": [4, 5, 6], "C": [7, 8, 9]}, ${CAP}}`,
  ),
  locationsCase(
    "labels joined by exact text",
    '["\\u00e9", "E", "e\\u0301", "e"]',
    `{"electrode_positions": {"\\u00e9": [1, 2, 3], "e\\u0301": [4, 5, 6], "e": [7, 8, 9]}, ${CAP}}`,
  ),
  locationsCase("positions an empty object", '["A"]', `{"electrode_positions": {}, ${CAP}}`),
  locationsCase("no attributes at all", '["A"]', "{}"),
  locationsCase("positions a number", '["A"]', `{"electrode_positions": 5, ${CAP}}`),
  locationsCase("positions true", '["A"]', `{"electrode_positions": true, ${CAP}}`),
  locationsCase("positions false", '["A"]', `{"electrode_positions": false, ${CAP}}`),
  locationsCase("positions a string", '["A"]', `{"electrode_positions": "A", ${CAP}}`),
  locationsCase("positions an empty array", '["A"]', `{"electrode_positions": [], ${CAP}}`),
  locationsCase(
    "a system that is not text",
    '["A"]',
    '{"electrode_positions": {"A": [1, 2, 3]}, "electrode_coordinate_system": 5, "electrode_coordinate_units": ["mm"]}',
  ),
  locationsCase(
    "a system of whitespace",
    '["A"]',
    '{"electrode_positions": {"A": [1, 2, 3]}, "electrode_coordinate_system": " ", "electrode_coordinate_units": "\\t"}',
  ),
  locationsCase(
    "a system with a line feed and no positions",
    '["A"]',
    '{"electrode_coordinate_system": "Cap\\nTrak", "electrode_coordinate_units": "m\\rm"}',
  ),
  locationsCase(
    "a system with a lone surrogate and no positions",
    '["A"]',
    '{"electrode_positions": null, "electrode_coordinate_system": "\\ud800", "electrode_coordinate_units": "\\udc00"}',
  ),
  locationsCase(
    "a system with a carriage return",
    '["A"]',
    '{"electrode_positions": {"A": [1, 2, 3]}, "electrode_coordinate_system": "Cap\\rTrak", "electrode_coordinate_units": "mm"}',
  ),
  locationsCase(
    "units with a lone surrogate",
    '["A"]',
    '{"electrode_positions": {"A": [1, 2, 3]}, "electrode_coordinate_system": "CapTrak", "electrode_coordinate_units": "m\\ud800"}',
  ),
  locationsCase(
    "a system that is a valid surrogate pair",
    '["A"]',
    '{"electrode_positions": {"A": [1, 2, 3]}, "electrode_coordinate_system": "\\ud83d\\ude00", "electrode_coordinate_units": "mm"}',
  ),
  locationsCase(
    "provenance and other attributes",
    '["A"]',
    `{"electrode_positions": {"A": [1, 2, 3]}, ${CAP}, "electrode_positions_source": "dataset", "electrode_positions_file": "electrodes.tsv", "electrode_coordsystem_file": "coordsystem.json", "sampling_frequency": 250}`,
  ),
  locationsCase("attributes null", '["A"]', "null"),
  locationsCase("attributes a string", '["A"]', '"electrode_positions"'),
  locationsCase("attributes a number", '["A"]', "5"),
  locationsCase("labels empty", "[]", `{"electrode_positions": {"A": [1, 2, 3]}, ${CAP}}`),
  locationsCase("labels null", "null", `{"electrode_positions": {"A": [1, 2, 3]}, ${CAP}}`),
  locationsCase("labels a string", '"A"', `{"electrode_positions": {"A": [1, 2, 3]}, ${CAP}}`),
  locationsCase(
    "a label that is a number",
    '["A", 1]',
    `{"electrode_positions": {"A": [1, 2, 3]}, ${CAP}}`,
  ),
  locationsCase(
    "a label that is a list",
    '["A", ["B"]]',
    `{"electrode_positions": {"A": [1, 2, 3]}, ${CAP}}`,
  ),
  locationsCase(
    "a label that is a boolean",
    '["A", false]',
    `{"electrode_positions": {"A": [1, 2, 3]}, ${CAP}}`,
  ),
  locationsCase(
    "labels with a line feed that is never written",
    '["A\\nB", "C"]',
    `{"electrode_positions": {"C": [1, 2, 3]}, ${CAP}}`,
  ),
  locationsCase(
    "three labels and two entries",
    '["A", "B", "C"]',
    `{"electrode_positions": {"A": [1, 2, 3], "C": [7, 8, 9]}, ${CAP}}`,
  ),
];

const EXTRA_DIGESTS: string[] = [
  digestCase("none", `[${row('"a"', '"none"')}]`),
  digestCase("a digest", `[${row('"a"', JSON.stringify(HEX_B))}]`),
  digestCase("locations NONE", `[${row('"a"', '"NONE"')}]`),
  digestCase("locations None", `[${row('"a"', '"None"')}]`),
  digestCase("locations none and a line feed", `[${row('"a"', '"none\\n"')}]`),
  digestCase("locations a leading space", `[${row('"a"', '" none"')}]`),
  digestCase("locations empty", `[${row('"a"', '""')}]`),
  digestCase("locations 63 digits", `[${row('"a"', JSON.stringify("b".repeat(63)))}]`),
  digestCase("locations 65 digits", `[${row('"a"', JSON.stringify("b".repeat(65)))}]`),
  digestCase("locations uppercase digits", `[${row('"a"', JSON.stringify("B".repeat(64)))}]`),
  digestCase(
    "locations 64 digits and a line feed",
    `[${row('"a"', JSON.stringify(`${HEX_B}\n`))}]`,
  ),
  digestCase("locations prefixed", `[${row('"a"', JSON.stringify(`sha256:${HEX_B}`))}]`),
  digestCase("locations missing", `[${row('"a"', undefined)}]`),
  digestCase("locations null", `[${row('"a"', "null")}]`),
  digestCase("locations a number", `[${row('"a"', "5")}]`),
  digestCase("locations true", `[${row('"a"', "true")}]`),
  digestCase("locations a list", `[${row('"a"', '["none"]')}]`),
  digestCase("locations an object", `[${row('"a"', '{"none": true}')}]`),
  digestCase("no rows", "[]"),
  digestCase("rows null", "null"),
  digestCase("rows a string", '"rows"'),
  digestCase("a row null", `[${row('"a"', '"none"')}, null]`),
  digestCase("a row a number", "[1]"),
  digestCase("a row a list", "[[]]"),
  digestCase("a row a list of four", `[["a", "eeg", "${HEX_A}", "none"]]`),
  digestCase("a row a list beside a good row", `[${row('"a"', '"none"')}, []]`),
  digestCase(
    "path missing",
    `[{"group": "eeg", "content_sha256": "${HEX_A}", "locations": "none"}]`,
  ),
  digestCase("path empty", `[${row('""', '"none"')}]`),
  digestCase("path a number", `[${row("5", '"none"')}]`),
  digestCase("path with a tab", `[${row('"a\\tb"', '"none"')}]`),
  digestCase("path with a line feed", `[${row('"a\\nb"', '"none"')}]`),
  digestCase("path with a carriage return", `[${row('"a\\rb"', '"none"')}]`),
  digestCase("path with a lone surrogate", `[${row('"a\\ud800"', '"none"')}]`),
  digestCase("group empty", `[${row('"a"', '"none"', '""')}]`),
  digestCase("group with a tab", `[${row('"a"', '"none"', '"e\\teg"')}]`),
  digestCase("group with a lone surrogate", `[${row('"a"', '"none"', '"e\\udc00"')}]`),
  digestCase("content uppercase", `[${row('"a"', '"none"', '"eeg"', "A".repeat(64))}]`),
  digestCase("content 63 digits", `[${row('"a"', '"none"', '"eeg"', "a".repeat(63))}]`),
  digestCase(
    "a repeated path",
    `[${row('"a"', '"none"')}, ${row('"a"', JSON.stringify(HEX_B), '"meg"')}]`,
  ),
  digestCase(
    "two fields wrong: the first in order is named",
    `[${row('"a"', '"NONE"', '""', "x")}]`,
  ),
  digestCase(
    "content and locations wrong: content is named",
    `[${row('"a"', '"NONE"', '"eeg"', "x")}]`,
  ),
  digestCase(
    "paths in code point order, given out of order",
    `[${row('"ab"', '"none"', '"eeg"', HEX_B)}, ${row('"a b"', JSON.stringify(HEX_B), '"eeg"', HEX_A)}, ${row('"a/b"', '"none"')}, ${row('"a\\u00e9"', '"none"', '"eeg"', HEX_B)}, ${row('"a"', JSON.stringify(HEX_A))}, ${row('"\\uff61"', '"none"')}, ${row('"\\ud83d\\ude00"', '"none"')}, ${row('"\\ue000"', '"none"')}]`,
  ),
];

/** One extra version 3 case as JSON text: the read rows and the unread rows, each as JSON text. */
function v3Case(name: string, read: string, unread: string): string {
  return `{"name": ${JSON.stringify(name)}, "read": ${read}, "unread": ${unread}}`;
}

/** An unread row as JSON text, with the code as JSON text or left out when `undefined`. */
function unreadRow(path: string, code: string | undefined, group = '"eeg"'): string {
  const items = [`"path": ${path}`, `"group": ${group}`];
  if (code !== undefined) items.push(`"code": ${code}`);
  return `{${items.join(", ")}}`;
}

const EXTRA_DIGESTS_V3: string[] = [
  v3Case(
    "one read and one unread",
    `[${row('"a"', '"none"')}]`,
    `[${unreadRow('"b"', '"read_failed"')}]`,
  ),
  v3Case(
    "a code of 40 characters",
    `[${row('"a"', '"none"')}]`,
    `[${unreadRow('"b"', JSON.stringify("z".repeat(40)))}]`,
  ),
  v3Case("a code of digits and underscores", "[]", `[${unreadRow('"b"', '"0_9"')}]`),
  v3Case("a code that is the unread mark", "[]", `[${unreadRow('"b"', '"unread"')}]`),
  v3Case("no rows", "[]", "[]"),
  v3Case(
    "kinds mixed in code point order, given out of order",
    `[${row('"ab"', '"none"', '"eeg"', HEX_B)}, ${row('"\\ud83d\\ude00"', '"none"')}, ${row('"a"', JSON.stringify(HEX_A))}]`,
    `[${unreadRow('"\\uff61"', '"read_failed"')}, ${unreadRow('"a b"', '"convert_failed"', '"ieeg"')}, ${unreadRow('"\\ue000"', '"x"')}, ${unreadRow('"a\\u00e9"', '"time_budget"')}]`,
  ),
  v3Case("a code with a carriage return", "[]", `[${unreadRow('"b"', '"read_failed\\r"')}]`),
  v3Case("a code with a leading space", "[]", `[${unreadRow('"b"', '" read_failed"')}]`),
  v3Case("a code of 41 characters", "[]", `[${unreadRow('"b"', JSON.stringify("z".repeat(41)))}]`),
  v3Case("a code null", "[]", `[${unreadRow('"b"', "null")}]`),
  v3Case("a code a list", "[]", `[${unreadRow('"b"', '["read_failed"]')}]`),
  v3Case("a code with a non-ASCII letter", "[]", `[${unreadRow('"b"', '"read_f\\u00e4iled"')}]`),
  v3Case("an unread path missing", "[]", `[{"group": "eeg", "code": "read_failed"}]`),
  v3Case("an unread group missing", "[]", `[{"path": "b", "code": "read_failed"}]`),
  v3Case(
    "an unread path with a carriage return",
    "[]",
    `[${unreadRow('"b\\r"', '"read_failed"')}]`,
  ),
  v3Case("an unread group with a tab", "[]", `[${unreadRow('"b"', '"read_failed"', '"e\\teg"')}]`),
  v3Case(
    "an unread group with a lone surrogate",
    "[]",
    `[${unreadRow('"b"', '"read_failed"', '"\\udc00"')}]`,
  ),
  v3Case("an unread row null", "[]", "[null]"),
  v3Case("an unread row a string", "[]", '["b"]'),
  v3Case("unread rows null", "[]", "null"),
  v3Case("unread rows an object", "[]", "{}"),
  v3Case("read rows null", "null", "[]"),
  v3Case("read rows an object", "{}", "[]"),
  v3Case("both lists wrong: read is named", "5", "5"),
  v3Case(
    "a read row wrong and an unread row wrong: read is named",
    `[${row('"a"', '"NONE"')}]`,
    `[${unreadRow('"b"', '"BAD"')}]`,
  ),
  v3Case(
    "a read row with the unread mark as content",
    `[${row('"a"', '"none"', '"eeg"', "unread")}]`,
    "[]",
  ),
  v3Case("a read row with locations missing", `[${row('"a"', undefined)}]`, "[]"),
  v3Case(
    "a read row with a code and no content",
    `[{"path": "a", "group": "eeg", "code": "read_failed"}]`,
    "[]",
  ),
  v3Case("an unread row with content and no code", "[]", `[${row('"a"', '"none"')}]`),
  v3Case(
    "one path read and unread",
    `[${row('"a"', '"none"')}]`,
    `[${unreadRow('"a"', '"read_failed"')}]`,
  ),
  v3Case(
    "one path unread twice",
    "[]",
    `[${unreadRow('"a"', '"read_failed"')}, ${unreadRow('"a"', '"read_failed"')}]`,
  ),
];

const EXTRA_JSON = `{"locations": [${EXTRA_LOCATIONS.join(",\n")}], "digests": [${EXTRA_DIGESTS.join(",\n")}], "digests_v3": [${EXTRA_DIGESTS_V3.join(",\n")}]}`;

interface ExtraCase {
  name: string;
  labels?: unknown;
  attributes?: unknown;
  rows?: unknown;
  read?: unknown;
  unread?: unknown;
}

const EXTRA = JSON.parse(EXTRA_JSON) as {
  locations: ExtraCase[];
  digests: ExtraCase[];
  digests_v3: ExtraCase[];
};

type LocationsAnswer = { text: string; sha256: string } | { refused: true } | { crash: string };

type DigestAnswer =
  | { text: string; digest: string }
  | { refused: true; field: string | undefined }
  | { crash: string };

interface Answers {
  locations: LocationsAnswer[];
  variants: LocationsAnswer[][];
  digests: DigestAnswer[];
  refused_locations: LocationsAnswer[];
  refused_digests: DigestAnswer[];
  extra_locations: LocationsAnswer[];
  extra_digests: DigestAnswer[];
  digests_v3: DigestAnswer[];
  refused_digests_v3: DigestAnswer[];
  extra_digests_v3: DigestAnswer[];
  keys: KeyAnswer[];
  refused_keys: KeyAnswer[];
}

type KeyAnswer = { text: string; key: string } | { refused: true } | { crash: string };

async function moduleKey(fields: unknown): Promise<KeyAnswer> {
  const given = fields as DerivativeKeyFields;
  try {
    return { text: derivativeKeyText(given), key: await derivativeKey(given) };
  } catch (error) {
    if (error instanceof DerivativeContractError) return { refused: true };
    throw error;
  }
}

/** The module's answer, in the harness's shape. A refusal is a `DerivativeContractError`, nothing else. */
async function moduleLocations(input: {
  labels?: unknown;
  attributes?: unknown;
}): Promise<LocationsAnswer> {
  const given = input as Parameters<typeof storeLocationsText>[0];
  try {
    const text = storeLocationsText(given);
    return { text, sha256: await storeLocationsSha256(given) };
  } catch (error) {
    if (error instanceof DerivativeContractError) return { refused: true };
    throw error;
  }
}

async function moduleDigest(rows: unknown): Promise<DigestAnswer> {
  const given = rows as StoreRowV2[];
  try {
    const text = inputDigestV2Text(given);
    return { text, digest: await inputDigestV2(given) };
  } catch (error) {
    if (error instanceof DerivativeContractError) return { refused: true, field: error.field };
    throw error;
  }
}

async function moduleDigestV3(read: unknown, unread: unknown): Promise<DigestAnswer> {
  const givenRead = read as StoreRowV2[];
  const givenUnread = unread as StoreUnreadRow[];
  try {
    const text = inputDigestV3Text(givenRead, givenUnread);
    return { text, digest: await inputDigestV3(givenRead, givenUnread) };
  } catch (error) {
    if (error instanceof DerivativeContractError) return { refused: true, field: error.field };
    throw error;
  }
}

const uvAvailable = toolOrFail("uv", spawnSync("uv", ["--version"]).status === 0);

describe.skipIf(!uvAvailable)(
  "the Python implementation agrees on every vector and edge case",
  () => {
    let python: Answers;

    beforeAll(() => {
      const run = spawnSync(
        "uv",
        ["run", "--no-project", "--python", "3.12", "python", "-I", "-c", HARNESS, VECTORS_PATH],
        { input: EXTRA_JSON, encoding: "utf8", timeout: 300_000 },
      );
      if (run.status !== 0) {
        throw new Error(`the Python harness failed (status ${run.status}): ${run.stderr}`);
      }
      python = JSON.parse(run.stdout) as Answers;
    }, 310_000);

    FILE.store_locations.forEach((vector, index) => {
      test(`store locations ${vector.name}: Python, the module and the file give one text and digest`, async () => {
        expect(python.locations[index]).toEqual({ text: vector.text, sha256: vector.sha256 });
        expect(python.locations[index]).toEqual(await moduleLocations(vector));
        // The vector's variants (an empty label for a null one, units that are not text) give the same text.
        const variants = vector.also_with ?? [];
        expect(python.variants[index].length).toBe(variants.length);
        for (const answer of python.variants[index]) {
          expect(answer).toEqual({ text: vector.text, sha256: vector.sha256 });
        }
      });
    });

    FILE.refused.store_locations.forEach((vector, index) => {
      test(`store locations refused, ${vector.name}: Python and the module both refuse`, async () => {
        expect(python.refused_locations[index]).toEqual({ refused: true });
        expect(await moduleLocations(vector)).toEqual({ refused: true });
      });
    });

    FILE.input_digest_v2.forEach((vector, index) => {
      test(`input digest v2 ${vector.name}: Python, the module and the file give one text and digest`, async () => {
        expect(python.digests[index]).toEqual({ text: vector.text, digest: vector.digest });
        expect(python.digests[index]).toEqual(await moduleDigest(vector.rows));
      });
    });

    FILE.derivative_key.forEach((vector, index) => {
      test(`derivative key ${vector.name}: Python, the module and the file give one text and key (version 1 and 2, ADR 0140)`, async () => {
        expect(python.keys[index]).toEqual({ text: vector.text, key: vector.key });
        expect(await moduleKey(vector.fields)).toEqual({ text: vector.text, key: vector.key });
      });
    });

    FILE.refused.derivative_key.forEach((vector, index) => {
      test(`derivative key refused, ${vector.name}: Python and the module both refuse`, async () => {
        expect(python.refused_keys[index]).toEqual({ refused: true });
        expect(await moduleKey(vector.fields)).toEqual({ refused: true });
      });
    });

    test("the key vectors are not vacuous: both versions are replayed", () => {
      expect(FILE.derivative_key.map((v) => v.text.split("\n")[0])).toEqual([
        "nemar.derivative-key.v1",
        "nemar.derivative-key.v1",
        "nemar.derivative-key.v2",
        "nemar.derivative-key.v2",
      ]);
    });

    FILE.refused.input_digest_v2.forEach((vector, index) => {
      test(`input digest v2 refused, ${vector.name}: both refuse with the field ${vector.field}`, async () => {
        expect(python.refused_digests[index]).toEqual({ refused: true, field: vector.field });
        expect(await moduleDigest(vector.rows)).toEqual({ refused: true, field: vector.field });
      });
    });

    FILE.input_digest_v3.forEach((vector, index) => {
      test(`input digest v3 ${vector.name}: Python, the module and the file give one text and digest`, async () => {
        expect(python.digests_v3[index]).toEqual({ text: vector.text, digest: vector.digest });
        expect(python.digests_v3[index]).toEqual(await moduleDigestV3(vector.read, vector.unread));
      });
    });

    FILE.refused.input_digest_v3.forEach((vector, index) => {
      test(`input digest v3 refused, ${vector.name}: both refuse with the field ${vector.field}`, async () => {
        expect(python.refused_digests_v3[index]).toEqual({ refused: true, field: vector.field });
        expect(await moduleDigestV3(vector.read, vector.unread)).toEqual({
          refused: true,
          field: vector.field,
        });
      });
    });

    EXTRA.digests_v3.forEach((extra, index) => {
      test(`extra input digest v3 case, ${extra.name}: Python and the module answer alike`, async () => {
        const answer = python.extra_digests_v3[index];
        expect(answer).not.toHaveProperty("crash");
        expect(answer).toEqual(await moduleDigestV3(extra.read, extra.unread));
      });
    });

    test("the version 3 cases are not vacuous: what must be accepted is, and every refusal names its field", () => {
      const accepted = EXTRA.digests_v3
        .filter((_, index) => "text" in python.extra_digests_v3[index])
        .map((extra) => extra.name);
      expect(accepted).toEqual([
        "one read and one unread",
        "a code of 40 characters",
        "a code of digits and underscores",
        "a code that is the unread mark",
        "no rows",
        "kinds mixed in code point order, given out of order",
      ]);
      const fields = Object.fromEntries(
        EXTRA.digests_v3.map((extra, index) => {
          const answer = python.extra_digests_v3[index];
          return [extra.name, "field" in answer ? answer.field : null];
        }),
      );
      expect(fields).toMatchObject({
        "both lists wrong: read is named": "stores_content",
        "a read row wrong and an unread row wrong: read is named": "locations",
        "unread rows null": "stores_unread_rows",
        "an unread row null": "stores_unread_rows",
        "a read row with a code and no content": "content_sha256",
        "an unread row with content and no code": "code",
        "one path read and unread": "path",
      });
      const mixed =
        python.extra_digests_v3[
          EXTRA.digests_v3.findIndex(
            (extra) => extra.name === "kinds mixed in code point order, given out of order",
          )
        ];
      expect("text" in mixed && mixed.text.split("\n").map((l) => l.split("\t")[0])).toEqual([
        "nemar.input-digest.v3",
        "a",
        "a b",
        "ab",
        "a\u00e9",
        "\ue000",
        "\uff61",
        "\ud83d\ude00",
        "",
      ]);
      expect(FILE.input_digest_v3.length).toBeGreaterThanOrEqual(6);
      expect(FILE.refused.input_digest_v3.length).toBeGreaterThanOrEqual(10);
    });

    EXTRA.locations.forEach((extra, index) => {
      test(`extra locations case, ${extra.name}: Python and the module answer alike`, async () => {
        const answer = python.extra_locations[index];
        expect(answer).not.toHaveProperty("crash");
        expect(answer).toEqual(await moduleLocations(extra));
      });
    });

    EXTRA.digests.forEach((extra, index) => {
      test(`extra input digest case, ${extra.name}: Python and the module answer alike`, async () => {
        const answer = python.extra_digests[index];
        expect(answer).not.toHaveProperty("crash");
        expect(answer).toEqual(await moduleDigest(extra.rows));
      });
    });

    test("the extra cases are not vacuous: the cases that must be accepted and refused are", () => {
      const refusedLocations = EXTRA.locations
        .filter((_, index) => "refused" in python.extra_locations[index])
        .map((extra) => extra.name);
      const acceptedLocations = EXTRA.locations
        .filter((_, index) => "text" in python.extra_locations[index])
        .map((extra) => extra.name);
      expect(refusedLocations).toEqual([
        "positions a number",
        "positions true",
        "positions false",
        "positions a string",
        "positions an empty array",
        "a system with a carriage return",
        "units with a lone surrogate",
        "attributes null",
        "attributes a string",
        "attributes a number",
        "labels empty",
        "labels null",
        "labels a string",
        "a label that is a number",
        "a label that is a list",
        "a label that is a boolean",
      ]);
      expect(acceptedLocations.length + refusedLocations.length).toBe(EXTRA.locations.length);
      expect(acceptedLocations).toContain("a system with a line feed and no positions");
      expect(acceptedLocations).toContain("a system with a lone surrogate and no positions");
      expect(acceptedLocations).toContain("a system that is a valid surrogate pair");
      const acceptedDigests = EXTRA.digests
        .filter((_, index) => "text" in python.extra_digests[index])
        .map((extra) => extra.name);
      expect(acceptedDigests).toEqual([
        "none",
        "a digest",
        "paths in code point order, given out of order",
      ]);
    });

    test("Python reads the vectors' hard cases as the definition says", () => {
      const at = (name: string) => FILE.store_locations.findIndex((vector) => vector.name === name);
      const zeros = python.locations[at("zeros and integers")];
      expect("text" in zeros && zeros.text).not.toContain("8000000000000000");
      const entries = python.locations[at("entries with no position")];
      expect(
        "text" in entries && entries.text.split("\n").filter((l) => l !== "position").length,
      ).toBe(
        // the header, system, units, one located channel, and the empty last line
        5,
      );
      const huge = python.locations[at("an integer too large for binary64")];
      expect("text" in huge && huge.text.split("\n").slice(3, 5)).toEqual([
        "position",
        "position 3ff8000000000000 4004000000000000 400c000000000000",
      ]);
    });
  },
);
