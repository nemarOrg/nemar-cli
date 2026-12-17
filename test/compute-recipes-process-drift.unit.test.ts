/**
 * The terminal exits and memory sizing NEMAR still compares with nemar-process.
 * NEMAR_PROCESS_DIR names the checkout. NEMAR_REQUIRE_PROCESS_RECIPES=1 makes a
 * missing checkout or file fail in CI.
 *
 * Each recipe's `terminalEntryExits` (#2065; ADR 0118, amendment of 2026-12-02) copies the "nothing to process"
 * exits of `recipes/nemar_process/cli.py`, which both recipes share: `EXIT_NO_RECORDINGS` and `EXIT_NO_COMPATIBLE`,
 * and never `EXIT_NONE_SUCCEEDED`, which stays a counted failure. `nemar-ica` adds its data gate's
 * (`EXIT_ICA_DATA_GATED`, cli.py's `GATED_EXITS`), whose word `NEMAR_ICA_GATED_EXITS` copies.
 *
 * A `nemar-floor` job on the Zarr input is granted memory sized from its dataset by nemar-process's own width rule
 * (ADR 0163; `backend/src/services/compute-floor-memory.ts`), so its constants, its formulas and the rule that picks
 * the stores it sizes are copies of `recipes/nemar_process/nemar_floor/parallel.py`, `common/width.py` and
 * `common/zarr_input.py`, compared here as text from the same checkout. The job's read bound is checked
 * against nemar-process's documentation only. Every EEG store with a known size contributes to the grant.
 *
 * The parsing helpers are pinned on literal text by the first cases below.
 */

import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  FLOOR_BASE_MIB,
  FLOOR_BYTES_PER_CHANNEL_SAMPLE,
  FLOOR_MARGIN,
  FLOOR_MAX_WIDTH,
  FLOOR_PARENT_MIB,
  FLOOR_ZARR_CPU_PERCENT,
} from "../backend/src/services/compute-floor-memory";
import { NEMAR_ICA_GATED_EXITS, findRecipe } from "../shared/compute-recipes";

/**
 * The integer `EXIT_<NAME> = <n>` constants of a Python module, by name, or an empty map: an assignment at the
 * start of a line, with or without a type annotation and a trailing comment. A commented-out line is not one.
 */
function exitConstantsOf(py: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const m of py.matchAll(/^(EXIT_[A-Z0-9_]+)\s*(?::[^=\n]+)?=\s*(\d+)\s*(?:#.*)?$/gm)) {
    out.set(m[1] as string, Number(m[2]));
  }
  return out;
}

/**
 * The `"<word>": EXIT_<NAME>` entries of the `GATED_EXITS = {...}` literal of a Python module, as [word, name]
 * pairs in order, or null when there is none; comments ignored.
 */
function gatedExitsOf(py: string): [string, string][] | null {
  const m = /^GATED_EXITS\s*(?::[^=\n]+)?=\s*\{([^}]*)\}/m.exec(py);
  if (m === null) return null;
  const body = (m[1] as string).replace(/#[^\n]*/g, "");
  return [...body.matchAll(/["']([a-z0-9_]+)["']\s*:\s*(EXIT_[A-Z0-9_]+)/g)].map(
    (x) => [x[1] as string, x[2] as string] as [string, string],
  );
}

/**
 * The value of a plain `NAME = <number>` or `NAME = <expression>` assignment at the start of a line of a Python
 * module, as its text with the whitespace collapsed, or null; an annotation and a trailing comment are allowed.
 */
function assignmentOf(py: string, name: string): string | null {
  const m = new RegExp(`^${name}\\s*(?::[^=\\n]+)?=\\s*([^#\\n]+?)\\s*(?:#.*)?$`, "m").exec(py);
  return m === null ? null : (m[1] as string).replace(/\s+/g, " ");
}

/**
 * The body of a `def <name>(...)` of a Python module, at the top level or indented (a method), up to the next
 * non-blank line indented no deeper than the `def`, or null; the first such def wins. Whitespace is collapsed, and
 * none is kept just inside brackets, so a reformat that only moves line breaks reads the same.
 */
function functionBodyOf(py: string, name: string): string | null {
  const start = new RegExp(`^([ \\t]*)(?:async )?def ${name}\\(`, "m").exec(py);
  if (start === null) return null;
  const indent = (start[1] as string).length;
  const lines = py.slice(start.index).split("\n");
  let end = 1;
  for (; end < lines.length; end++) {
    const line = lines[end] as string;
    if (line.trim() === "") continue;
    const depth = line.length - line.trimStart().length;
    // A signature over several lines closes at the def's own depth (`) -> Plan:`): that is not the next statement.
    if (depth <= indent && !line.trimStart().startsWith(")")) break;
  }
  return lines
    .slice(0, end)
    .join("\n")
    .replace(/\s+/g, " ")
    .replace(/([([{]) /g, "$1")
    .replace(/ ([)\]}])/g, "$1")
    .trim();
}

/** The floor's width rule, the helpers it reads sizes through, the Zarr input whose constants it reads, and the docs. */
const FLOOR_PARALLEL = "recipes/nemar_process/nemar_floor/parallel.py";
const ICA_PARALLEL = "recipes/nemar_process/nemar_ica/parallel.py";
const WIDTH_RULES = "recipes/nemar_process/common/width.py";
const ZARR_INPUT = "recipes/nemar_process/common/zarr_input.py";
const RECIPES_DOC = "docs/recipes.md";

/** The recipes' shared entry module, whose exit codes `terminalEntryExits` copies. */
const RECIPE_CLI = "recipes/nemar_process/cli.py";

describe("the parsing of the nemar-process sources", () => {
  test("EXIT_ constants are read with an annotation and a trailing comment, never from a comment", () => {
    const py =
      "EXIT_OK = 0\nEXIT_NO_RECORDINGS: int = 3  # none\n# EXIT_NO_COMPATIBLE = 9\nEXIT_NO_COMPATIBLE: Final[int] = 7\nNOT_EXIT = 5\n";
    expect([...exitConstantsOf(py)]).toEqual([
      ["EXIT_OK", 0],
      ["EXIT_NO_RECORDINGS", 3],
      ["EXIT_NO_COMPATIBLE", 7],
    ]);
    expect(exitConstantsOf("x = 1\n").size).toBe(0);
  });

  test("GATED_EXITS is read as word and constant pairs, on one line or several, never from a comment", () => {
    expect(
      gatedExitsOf(
        'GATED_EXITS = {\n    "a_word": EXIT_A,  # one\n    # "b": EXIT_B,\n    \'c\': EXIT_C,\n}\n',
      ),
    ).toEqual([
      ["a_word", "EXIT_A"],
      ["c", "EXIT_C"],
    ]);
    expect(gatedExitsOf('# GATED_EXITS = {"a": EXIT_A}\n')).toBeNull();
  });

  test("an assignment is read as its collapsed text, with an annotation and a trailing comment, never from a comment", () => {
    expect(assignmentOf("BASE_MIB = 256\n", "BASE_MIB")).toBe("256");
    expect(assignmentOf("MARGIN: float = 1.25  # margin\n", "MARGIN")).toBe("1.25");
    expect(assignmentOf('CPU_PERCENT = {"zarr": 31,  "bids": 100}\n', "CPU_PERCENT")).toBe(
      '{"zarr": 31, "bids": 100}',
    );
    expect(assignmentOf("# BASE_MIB = 9\n", "BASE_MIB")).toBeNull();
    expect(assignmentOf("OTHER_BASE_MIB = 9\n", "BASE_MIB")).toBeNull();
  });

  test("a function's body is read up to the next top-level line, whitespace collapsed", () => {
    const py =
      'def a(x: int) -> int:\n    """Doc."""\n    return max(1,\n        x)\n\n\ndef b():\n    pass\n';
    expect(functionBodyOf(py, "a")).toBe('def a(x: int) -> int: """Doc.""" return max(1, x)');
    expect(functionBodyOf(py, "c")).toBeNull();
    const signature = "def p(\n    x: int,\n) -> int:\n    return x\n\n\nY = 1\n";
    expect(functionBodyOf(signature, "p")).toBe("def p(x: int,) -> int: return x");
    // A method: its body ends at the next line no deeper than its def.
    const method =
      "class C:\n    @staticmethod\n    def m(s):\n        return [\n            x for x in s\n        ]\n\n    def n(self):\n        pass\n";
    expect(functionBodyOf(method, "m")).toBe("def m(s): return [x for x in s]");
  });
});

describe("the terminal exits match nemar-process's cli.py", () => {
  const DIR = process.env.NEMAR_PROCESS_DIR;
  const required = process.env.NEMAR_REQUIRE_PROCESS_RECIPES === "1";
  const cliPath = DIR ? join(DIR, RECIPE_CLI) : null;

  test.skipIf(!required && cliPath === null)(
    "every recipe's terminal entry exits are cli.py's EXIT_NO_RECORDINGS and EXIT_NO_COMPATIBLE (and nemar-ica's its GATED_EXITS), never EXIT_NONE_SUCCEEDED (#2065)",
    () => {
      if (cliPath === null)
        throw new Error("NEMAR_REQUIRE_PROCESS_RECIPES=1 needs NEMAR_PROCESS_DIR");
      const cli = readFileSync(cliPath, "utf8");
      const exits = exitConstantsOf(cli);
      const gated = gatedExitsOf(cli);
      expect(gated, "cli.py's GATED_EXITS").not.toBeNull();
      const gatedNumbers = (gated ?? []).map(([, name]) => exits.get(name));
      expect(
        Object.fromEntries((gated ?? []).map(([word, name]) => [String(exits.get(name)), word])),
        "NEMAR_ICA_GATED_EXITS",
      ).toEqual(Object.fromEntries(Object.entries(NEMAR_ICA_GATED_EXITS)));
      const noRecordings = exits.get("EXIT_NO_RECORDINGS");
      const noCompatible = exits.get("EXIT_NO_COMPATIBLE");
      const noneSucceeded = exits.get("EXIT_NONE_SUCCEEDED");
      expect([noRecordings, noCompatible, noneSucceeded], "cli.py's exit codes").toEqual([3, 7, 4]);
      for (const name of ["nemar-floor", "nemar-ica"]) {
        const recipe = findRecipe(name);
        if (recipe === null) throw new Error(`${name} is not in the registry`);
        const own = name === "nemar-ica" ? (gatedNumbers as number[]) : [];
        expect(
          [...recipe.terminalEntryExits].sort((a, b) => a - b),
          recipe.name,
        ).toEqual([noRecordings as number, noCompatible as number, ...own].sort((a, b) => a - b));
        expect(recipe.terminalEntryExits, recipe.name).not.toContain(noneSucceeded as number);
      }
    },
  );
});

describe("the floor's memory rule matches nemar-process's width rule (ADR 0163)", () => {
  const DIR = process.env.NEMAR_PROCESS_DIR;
  const required = process.env.NEMAR_REQUIRE_PROCESS_RECIPES === "1";
  const files = DIR
    ? [FLOOR_PARALLEL, ICA_PARALLEL, WIDTH_RULES, ZARR_INPUT, RECIPES_DOC].map((f) => join(DIR, f))
    : null;
  const present = files?.every((f) => existsSync(f)) ?? false;

  test.skipIf(!required && !present)(
    "the constants and the three formulas of nemar_floor/parallel.py and common/zarr_input.py are the ones the grant mirrors",
    () => {
      expect(DIR, "no checkout to compare with").toBeDefined();
      for (const f of files ?? []) expect(existsSync(f), `${f} is not there`).toBe(true);
      const parallel = readFileSync(join(DIR as string, FLOOR_PARALLEL), "utf8");
      const ica = readFileSync(join(DIR as string, ICA_PARALLEL), "utf8");
      const zarr = readFileSync(join(DIR as string, ZARR_INPUT), "utf8");
      const width = readFileSync(join(DIR as string, WIDTH_RULES), "utf8");
      const doc = readFileSync(join(DIR as string, RECIPES_DOC), "utf8");
      expect(assignmentOf(parallel, "BASE_MIB")).toBe(String(FLOOR_BASE_MIB));
      expect(assignmentOf(parallel, "BYTES_PER_CHANNEL_SAMPLE")).toBe(
        String(FLOOR_BYTES_PER_CHANNEL_SAMPLE),
      );
      expect(assignmentOf(parallel, "MARGIN")).toBe(String(FLOOR_MARGIN));
      expect(assignmentOf(parallel, "PARENT_MIB")).toBe("BASE_MIB");
      expect(FLOOR_PARENT_MIB).toBe(FLOOR_BASE_MIB);
      expect(assignmentOf(parallel, "CPU_PERCENT")).toContain(`"zarr": ${FLOOR_ZARR_CPU_PERCENT}`);
      expect(assignmentOf(parallel, "MAX_WIDTH")).toBe("zarr_input.MAX_CONCURRENT_READS");
      expect(assignmentOf(zarr, "MAX_CONCURRENT_READS")).toBe(String(FLOOR_MAX_WIDTH));
      // Each recipe's read bound follows the memory granted to the job.
      expect(
        doc.split("\n").find((line) => line.startsWith("The longest store the Zarr input reads")),
      ).toBe(
        "The longest store the Zarr input reads in a job of 16,384 MiB is `parallel.largest(16384)`, 150,689,903 channel-samples, the most whose one-worker peak fits beside the command's own process; at that length the run count is 150,689,903 / (channels times 1.02 times the rate), and the record is largest for few channels at a low rate.",
      );
      // A mebibyte, which R divides by.
      expect(assignmentOf(width, "MIB")).toBe("1 << 20");
      // A store is sized by its one EEG group; none or several is an unknown size.
      // The stores the Zarr input runs: those with ANY EEG group, in index order.
      expect(functionBodyOf(zarr, "is_eeg")).toContain(
        "return any(group.modality.upper() == EEG for group in store.groups)",
      );
      expect(functionBodyOf(zarr, "eeg_stores")).toContain(
        "return [store for store in self.index.stores if self.is_eeg(store)]",
      );
      expect(assignmentOf(zarr, "EEG")).toBe('"EEG"');
      const dimensions = functionBodyOf(width, "store_dimensions");
      expect(dimensions).toContain(
        'groups = [group for group in store.groups if group.modality.upper() == "EEG"]',
      );
      expect(dimensions).toContain("if len(groups) != 1: return None");
      // The stores sized: an unknown size kept as None, a store over the bound dropped; R only when every one is known.
      const plan = functionBodyOf(parallel, "plan_for");
      expect(plan).toContain("if found is None or found[0] * found[1] <= limit");
      expect(functionBodyOf(ica, "plan_for")).toContain(
        "if most_loaded is None or found is None or found[0] * found[1] <= most_loaded",
      );
      expect(plan).toContain(
        "if loaded and all(size is not None for size in loaded): r = worker_mib(max(size for size in loaded if size is not None))",
      );
      expect(parallel).toContain(`def largest(memory_mib: int) -> int:
    """The most channel-samples one worker holds beside the command's own process."""
    numerator, denominator = MARGIN.as_integer_ratio()
    available = (memory_mib - PARENT_MIB) * denominator - BASE_MIB * numerator
    return max(0, available * width_rules.MIB // (BYTES_PER_CHANNEL_SAMPLE * numerator))
`);
      expect(ica).toContain(`def largest(memory_mib: int, stored_bytes: int) -> int:
    """The most channel-samples one fit holds beside the command's own process."""
    numerator, denominator = MARGIN.as_integer_ratio()
    available = (memory_mib - PARENT_MIB - 2 * stored_mib(stored_bytes)) * denominator
    available -= HOST_BASE_MIB * numerator
    return max(0, available * width_rules.MIB // (HOST_BYTES_PER_CHANNEL_SAMPLE * numerator))
`);
      // The formulas, as text: one worker's peak, the cores' width and the memory fit.
      expect(functionBodyOf(parallel, "worker_mib")).toContain(
        "return math.ceil(MARGIN * (BASE_MIB + BYTES_PER_CHANNEL_SAMPLE * channel_samples / width_rules.MIB))",
      );
      expect(functionBodyOf(parallel, "cpu_width")).toContain(
        "return max(1, cores * 100 // CPU_PERCENT[input_kind])",
      );
      expect(functionBodyOf(parallel, "memory_width")).toContain(
        "return max(1, (memory_mib - PARENT_MIB) // r_mib)",
      );
      // The width is the least of the read budget, the cores' width and the count, then the memory fit.
      expect(functionBodyOf(parallel, "plan_for")).toContain(
        "bound = min(MAX_WIDTH, cpu_width(cores, input_kind), most)",
      );
    },
  );
});
