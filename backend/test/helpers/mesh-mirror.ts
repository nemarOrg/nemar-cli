/**
 * Load the committed desc2026 excerpt into a migrated D1 as the served MeSH release, through the
 * production path: `parseMeshDescriptors`, `beginMeshGeneration`, `writeMeshDescriptorBatch` and
 * `activateMeshGeneration`. Only the activation floors are lowered, since the excerpt holds 14
 * descriptors and a real file 31,110.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { D1Database } from "@cloudflare/workers-types";
import {
  type MeshDescriptorRecord,
  parseMeshDescriptors,
} from "../../src/services/mesh/descriptor-xml";
import {
  type MeshSource,
  activateMeshGeneration,
  beginMeshGeneration,
  writeMeshDescriptorBatch,
} from "../../src/services/mesh/store";

const FIXTURE = new Uint8Array(
  readFileSync(join(import.meta.dir, "../fixtures/mesh/desc2026-excerpt.xml")),
);

export const MESH_TEST_FLOORS = { minDescriptors: 1, minTerms: 1, minShareOfActive: 0.9 };

export const MESH_SOURCE_2026: MeshSource = {
  meshYear: 2026,
  url: "https://nlmpubs.nlm.nih.gov/projects/mesh/MESH_FILES/xmlmesh/desc2026.gz",
  lastModified: "Wed, 12 Aug 2026 18:33:47 GMT",
  etag: '"1008a44-658ddd3fe86cb"',
};

/** The excerpt's records, parsed. */
export async function meshFixtureRecords(): Promise<MeshDescriptorRecord[]> {
  const records: MeshDescriptorRecord[] = [];
  for await (const r of parseMeshDescriptors(new Blob([FIXTURE]).stream())) records.push(r);
  return records;
}

/**
 * Serve the excerpt, plus `extra` records written after it, as the active release; answers its
 * generation.
 */
export async function loadMeshFixture(
  db: D1Database,
  now: Date,
  extra: MeshDescriptorRecord[] = [],
): Promise<number> {
  const begun = await beginMeshGeneration(db, MESH_SOURCE_2026, now);
  if (!("generation" in begun)) throw new Error(`no new generation: ${JSON.stringify(begun)}`);
  const records = [...(await meshFixtureRecords()), ...extra];
  const written = await writeMeshDescriptorBatch(
    db,
    begun.generation,
    records,
    records.length,
    now,
  );
  if (!written.written) throw new Error("the fixture batch was not written");
  const activated = await activateMeshGeneration(db, begun.generation, now, MESH_TEST_FLOORS);
  if (!activated.activated) throw new Error(`not activated: ${JSON.stringify(activated)}`);
  return begun.generation;
}
