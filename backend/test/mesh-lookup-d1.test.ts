/**
 * Lookups against the MeSH mirror on Miniflare D1 (the implementation `wrangler --local` runs)
 * with every migration applied. The served release is the committed desc2026 excerpt, loaded and
 * activated by the production store functions; no row is inserted by hand.
 *
 * CI TIER: unit-pure. Offline: no network at all.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Miniflare } from "miniflare";
import { lookupMeshInMirror, searchMeshDescriptors } from "../src/services/mesh/lookup";
import { type MeshMirrorState, readMeshMirrorState } from "../src/services/mesh/store";
import { loadMeshFixture } from "./helpers/mesh-mirror";
import { applyMigrations, migrationFiles } from "./helpers/miniflare-d1";

const NOW = new Date("2026-12-03T12:00:00Z");
const DB_COUNT = 4;

let mf: Miniflare;
let counter = 0;
let db: D1Database;
let generation: number;
let state: MeshMirrorState;

async function freshD1(): Promise<D1Database> {
  counter += 1;
  if (counter > DB_COUNT) throw new Error("raise DB_COUNT");
  const d1 = (await mf.getD1Database(`DB${counter}`)) as unknown as D1Database;
  await applyMigrations(d1, migrationFiles());
  return d1;
}

beforeAll(async () => {
  mf = new Miniflare({
    modules: true,
    script: "export default { fetch() { return new Response('ok'); } }",
    d1Databases: Object.fromEntries(
      Array.from({ length: DB_COUNT }, (_, i) => [`DB${i + 1}`, `mesh-lookup-${i + 1}`]),
    ),
  });
  db = await freshD1();
  generation = await loadMeshFixture(db, NOW);
  state = await readMeshMirrorState(db);
});

afterAll(async () => {
  await mf.dispose();
});

const lookup = (term: string) => lookupMeshInMirror(db, term, state);

describe("lookupMeshInMirror", () => {
  test("a preferred label matches on the label rung", async () => {
    expect(await lookup("electroencephalography")).toEqual({
      status: "found",
      ui: "D004569",
      label: "Electroencephalography",
      matched: "label",
    });
  });

  test("an entry term, in any case and spacing, corrects to its descriptor", async () => {
    for (const term of ["EEG", "eeg", " EEG "]) {
      expect(await lookup(term)).toEqual({
        status: "found",
        ui: "D004569",
        label: "Electroencephalography",
        matched: "entry",
      });
    }
  });

  test("a non-ASCII entry term matches, normalized the same way on both sides", async () => {
    expect(await lookup("Åland Islands")).toEqual({
      status: "found",
      ui: "D005387",
      label: "Finland",
      matched: "entry",
    });
  });

  test("a term inside a label, punctuation included, matches on the contains rung", async () => {
    // "potentials, visual" is neither a label nor an entry term of the excerpt.
    expect(await lookup("potentials, visual")).toEqual({
      status: "found",
      ui: "D005074",
      label: "Evoked Potentials, Visual",
      matched: "contains",
    });
  });

  test("of two equally long labels containing the term, the lower normalized label wins", async () => {
    // electroencephalography and magnetoencephalography are both 22 characters long.
    expect(await lookup("encephalog")).toEqual({
      status: "found",
      ui: "D004569",
      label: "Electroencephalography",
      matched: "contains",
    });
  });

  test("a term under three characters never reaches the contains rung", async () => {
    // "ep" is inside "Sleep" and "Evoked Potentials, Visual", but a two-character term is too short.
    expect(await lookup("ep")).toEqual({ status: "not_found" });
    // The same letters plus one reach it.
    expect((await lookup("eep")).status).toBe("found");
  });

  test("a term in no label and no entry term is not found", async () => {
    expect(await lookup("BrainWaveStuff123NotReal")).toEqual({ status: "not_found" });
  });

  test("an empty mirror is unavailable, not a miss", async () => {
    const empty = await freshD1();
    const emptyState = await readMeshMirrorState(empty);
    expect(await lookupMeshInMirror(empty, "EEG", emptyState)).toEqual({
      status: "unavailable",
      reason: "mirror_empty",
    });
  });

  test("a database error is unavailable with its message", async () => {
    const broken = await freshD1();
    await loadMeshFixture(broken, NOW);
    const brokenState = await readMeshMirrorState(broken);
    await broken.prepare("DROP TABLE mesh_terms").run();
    const got = await lookupMeshInMirror(broken, "EEG", brokenState);
    expect(got.status).toBe("unavailable");
    expect(got.status === "unavailable" && got.reason).toStartWith("mirror_error: ");
    expect(got.status === "unavailable" && got.reason).toContain("mesh_terms");
  });

  test("an entry term shared by two descriptors corrects nothing", async () => {
    // desc2026 has no entry term that names two descriptors, so the second owner of "EEG" is a
    // synthetic record written through the same batch writer as the excerpt.
    const ambiguous = await freshD1();
    await loadMeshFixture(ambiguous, NOW, [
      { ui: "D999999", label: "Synthetic Recording", terms: ["Synthetic Recording", "EEG"] },
    ]);
    const ambiguousState = await readMeshMirrorState(ambiguous);
    expect(await lookupMeshInMirror(ambiguous, "EEG", ambiguousState)).toEqual({
      status: "not_found",
    });
    // Its own label still matches.
    expect(
      (await lookupMeshInMirror(ambiguous, "synthetic recording", ambiguousState)).status,
    ).toBe("found");
  });
});

describe("searchMeshDescriptors", () => {
  const uis = async (term: string, match: "exact" | "contains" | "startswith", limit = 10) => {
    const got = await searchMeshDescriptors(db, generation, term, match, limit);
    if (got.status !== "ok") throw new Error(`refused: ${JSON.stringify(got)}`);
    return got.descriptors.map((d) => d.ui);
  };

  test("exact matches a preferred label only, never an entry term", async () => {
    expect(
      await searchMeshDescriptors(db, generation, "Electroencephalography", "exact", 10),
    ).toEqual({ status: "ok", descriptors: [{ ui: "D004569", label: "Electroencephalography" }] });
    expect(await uis("EEG", "exact")).toEqual([]);
  });

  test("contains lists labels shortest first, then by normalized label, and honors limit", async () => {
    expect(await uis("encephalog", "contains")).toEqual(["D004569", "D015225"]);
    expect(await uis("encephalog", "contains", 1)).toEqual(["D004569"]);
    // Shorter label first: "electromyography" (16) before "electroencephalography" (22).
    expect(await uis("electro", "contains")).toEqual(["D004576", "D004569"]);
  });

  test("startswith lists labels by prefix in the same order", async () => {
    expect(await uis("evoked", "startswith")).toEqual(["D005074"]);
    expect(await uis("ele", "startswith")).toEqual(["D004576", "D004569"]);
    expect(await uis("ele", "startswith", 1)).toEqual(["D004576"]);
    // A label that merely contains the prefix is not listed.
    expect(await uis("encephalog", "startswith")).toEqual([]);
  });

  test("contains and startswith refuse a term under three characters", async () => {
    for (const match of ["contains", "startswith"] as const) {
      expect(await searchMeshDescriptors(db, generation, "ep", match, 10)).toEqual({
        status: "refused",
        reason: "term_too_short",
        minLength: 3,
      });
    }
    // exact has no length floor.
    expect(await uis("ep", "exact")).toEqual([]);
  });
});
