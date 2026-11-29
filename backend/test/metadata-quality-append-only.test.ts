/**
 * `dataset_quality_records` is append-only (ADR 0146 decision 12, epic #2524 phase 1a.2): no statement in
 * `backend/src` updates, replaces or deletes a row, except the one deletion of a dataset's rows in
 * `services/deletion.ts`; and that deletion, run for real, removes the dataset's records and no other's.
 *
 * The scan reads every string the compiler sees (literals, templates and concatenations folded by
 * helpers/ts-scan.ts), so a statement built from pieces is caught too, and it is proven to fire on a
 * planted statement before it is trusted to stay quiet.
 */

import { describe, expect, test } from "bun:test";
import { deleteDatasetCascade } from "../src/services/deletion";
import { INSERT_QUALITY_RECORD_SQL, storeQualityRecord } from "../src/services/quality-records";
import type { Bindings } from "../src/types/bindings";
import { freshDb, realD1 } from "./helpers/d1";
import { type GithubStandIn, startGithubStandIn } from "./helpers/metadata-quality-harness";
import { SRC, type Tree, createTree, foldedStrings, parse, rel } from "./helpers/ts-scan";

/** A statement that changes or removes an existing row of the table. */
const WRITE =
  /\b(UPDATE(\s+OR\s+\w+)?|DELETE\s+FROM|REPLACE\s+INTO|INSERT\s+OR\s+REPLACE\s+INTO)\s+dataset_quality_records\b/i;

/** Every file and string in `backend/src` that holds such a statement. */
function writers(tree: Tree): { file: string; text: string }[] {
  const out: { file: string; text: string }[] = [];
  for (const file of tree.walk(SRC)) {
    for (const text of foldedStrings(parse(tree, file))) {
      if (WRITE.test(text)) out.push({ file: rel(file), text: text.replace(/\s+/g, " ").trim() });
    }
  }
  return out;
}

describe("the source", () => {
  test("only the deletion batch removes a row, and nothing updates or replaces one", () => {
    expect(writers(createTree())).toEqual([
      {
        file: "services/deletion.ts",
        text: "DELETE FROM dataset_quality_records WHERE dataset_id = ?",
      },
    ]);
  });

  test("the scan fires on an update built from pieces (it is not vacuous)", () => {
    const planted = createTree({
      "services/planted.ts":
        'const t = "dataset_quality_records";\nexport const s = `UPDATE ${"dataset_quality_records"} SET document = ?`;\nexport const r = "REPLACE INTO " + "dataset_quality_records VALUES (1)";\nvoid t;\n',
    });
    expect(writers(planted).map((w) => w.file)).toEqual([
      "services/deletion.ts",
      "services/planted.ts",
      "services/planted.ts",
    ]);
  });

  test("the insert the result route runs never replaces: a duplicate key does nothing", () => {
    expect(INSERT_QUALITY_RECORD_SQL).toMatch(/ON CONFLICT \([^)]+\) DO NOTHING/);
    expect(INSERT_QUALITY_RECORD_SQL).not.toMatch(/DO UPDATE|OR REPLACE/i);
  });
});

describe("the deletion of a dataset", () => {
  test("removes its records and no other dataset's", async () => {
    const db = freshDb();
    db.run(
      "INSERT INTO users (username, email, password_hash, status, role, email_verified) VALUES ('mqdel', 'mqdel@example.org', 'x', 'approved', 'admin', 1)",
    );
    for (const id of ["on099991", "on099992"]) {
      db.run(
        "INSERT INTO datasets (dataset_id, name, owner_user_id, source, source_id) VALUES (?, ?, 1, 'openneuro', 'ds099991')",
        [id, id],
      );
      await storeQualityRecord(realD1(db), {
        datasetId: id,
        datasetVersion: "1.0.0",
        namespace: "metadataQuality",
        checkerName: "nemar-metadata",
        checkerVersion: "1.0.0",
        sourceCommit: "c".repeat(40),
        toolCommit: "7".repeat(40),
        inputSha256: "1".repeat(64),
        document: '{"level":"dataset"}',
        facts: null,
        computedAt: "2026-12-01T00:00:00Z",
      });
    }
    // A non-production Worker refuses to cascade an id it does not own (the repository is shared
    // with production), so this runs as production. The cascade deletes the GitHub repository first:
    // the loopback stand-in answers it, and the id is one no mirror holds.
    const gh: GithubStandIn = startGithubStandIn();
    let result: Awaited<ReturnType<typeof deleteDatasetCascade>>;
    try {
      result = await deleteDatasetCascade(
        realD1(db),
        { ENVIRONMENT: "production", GITHUB_ADMIN_PAT: "ghp_mq_cascade" } as unknown as Bindings,
        "on099991",
        { skipS3: true },
      );
    } finally {
      gh.stop();
    }
    expect(result.steps.d1.success).toBe(true);
    expect(db.query("SELECT dataset_id FROM dataset_quality_records").all()).toEqual([
      { dataset_id: "on099992" },
    ]);
  });
});
