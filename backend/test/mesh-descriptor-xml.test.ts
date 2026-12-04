/**
 * `parseMeshDescriptors` on a verbatim excerpt of NLM's desc2026 (14 records, header and footer
 * byte for byte; provenance in fixtures/mesh/README.md), delivered plain and gzip-compressed, in
 * one piece and one byte per chunk, whole and cut short.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type MeshDescriptorRecord,
  MeshXmlError,
  decodeXmlText,
  parseMeshDescriptors,
} from "../src/services/mesh/descriptor-xml";

const FIXTURE = new Uint8Array(
  readFileSync(join(import.meta.dir, "fixtures/mesh/desc2026-excerpt.xml")),
);
const FIXTURE_TEXT = new TextDecoder().decode(FIXTURE);

const UIS = [
  "D000001",
  "D000346",
  "D001288",
  "D002363",
  "D004569",
  "D004576",
  "D005074",
  "D005260",
  "D005387",
  "D008568",
  "D012890",
  "D015225",
  "D018913",
  "D058256",
];

function streamOf(bytes: Uint8Array, chunkSize = bytes.byteLength): ReadableStream<Uint8Array> {
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.byteLength) {
        controller.close();
        return;
      }
      controller.enqueue(bytes.slice(offset, offset + chunkSize));
      offset += chunkSize;
    },
  });
}

async function gzipped(bytes: Uint8Array): Promise<Uint8Array> {
  const out = streamOf(bytes).pipeThrough(
    new CompressionStream("gzip") as unknown as TransformStream<Uint8Array, Uint8Array>,
  );
  return new Uint8Array(await new Response(out).arrayBuffer());
}

async function collect(
  body: ReadableStream<Uint8Array>,
  opts?: { skip?: number },
): Promise<MeshDescriptorRecord[]> {
  const out: MeshDescriptorRecord[] = [];
  for await (const r of parseMeshDescriptors(body, opts)) out.push(r);
  return out;
}

/** Run the parser to its end, returning what it yielded and the error it threw. */
async function collectUntilError(
  body: ReadableStream<Uint8Array>,
): Promise<{ records: MeshDescriptorRecord[]; error: unknown }> {
  const records: MeshDescriptorRecord[] = [];
  try {
    for await (const r of parseMeshDescriptors(body)) records.push(r);
  } catch (error) {
    return { records, error };
  }
  return { records, error: null };
}

function encode(s: string): Uint8Array {
  return new TextEncoder().encode(s);
}

describe.each([
  ["plain", async () => FIXTURE],
  ["gzip", async () => gzipped(FIXTURE)],
])("parseMeshDescriptors on the %s fixture", (_name, bytes) => {
  test("yields the 14 records with their UIs in file order", async () => {
    const records = await collect(streamOf(await bytes()));
    expect(records.map((r) => r.ui)).toEqual(UIS);
  });

  test("reads D004569's preferred label and its entry term EEG", async () => {
    const records = await collect(streamOf(await bytes()));
    const eeg = records.find((r) => r.ui === "D004569");
    expect(eeg?.label).toBe("Electroencephalography");
    expect(eeg?.terms).toContain("EEG");
    expect(eeg?.terms).toContain("Electroencephalography");
  });

  test("keeps a non-ASCII entry term of D005387", async () => {
    const records = await collect(streamOf(await bytes()));
    expect(records.find((r) => r.ui === "D005387")?.terms).toContain("Åland Islands");
  });

  test("takes terms only from the concept list, never qualifier or related names", async () => {
    const records = await collect(streamOf(await bytes()));
    const calcimycin = records.find((r) => r.ui === "D000001");
    expect(calcimycin?.label).toBe("Calcimycin");
    expect(calcimycin?.terms).toContain("Calcimycin");
    expect(calcimycin?.terms).not.toContain("administration & dosage");
    expect(calcimycin?.terms).not.toContain("administration &amp; dosage");
    for (const r of records) {
      expect(r.terms).toContain(r.label);
    }
  });

  test("skip: 10 yields the last four records", async () => {
    const records = await collect(streamOf(await bytes()), { skip: 10 });
    expect(records.map((r) => r.ui)).toEqual(UIS.slice(10));
  });

  test("a stream delivered one byte per chunk parses identically", async () => {
    const whole = await collect(streamOf(await bytes()));
    const byByte = await collect(streamOf(await bytes(), 1));
    expect(byByte).toEqual(whole);
  });
});

describe("parseMeshDescriptors refuses what is not a complete descriptor file", () => {
  const rootClose = FIXTURE_TEXT.lastIndexOf("</DescriptorRecordSet>");

  test.each([
    ["plain", false],
    ["gzip", true],
  ])(
    "a %s copy cut before the closing root tag throws truncated after every record",
    async (_n, gz) => {
      const cut = encode(FIXTURE_TEXT.slice(0, rootClose));
      const { records, error } = await collectUntilError(streamOf(gz ? await gzipped(cut) : cut));
      expect(records.map((r) => r.ui)).toEqual(UIS);
      expect(error).toBeInstanceOf(MeshXmlError);
      expect((error as MeshXmlError).code).toBe("truncated");
    },
  );

  test("a copy cut mid-record throws and yields no partial record", async () => {
    // Cut inside D004569's concept list, after its label and some of its terms.
    const at = FIXTURE_TEXT.indexOf("<String>EEG</String>");
    expect(at).toBeGreaterThan(0);
    const { records, error } = await collectUntilError(streamOf(encode(FIXTURE_TEXT.slice(0, at))));
    expect(records.map((r) => r.ui)).toEqual(UIS.slice(0, 4));
    expect(error).toBeInstanceOf(MeshXmlError);
    expect((error as MeshXmlError).code).toBe("truncated");
  });

  test("a gzip stream cut short throws, never yielding past the cut", async () => {
    const gz = await gzipped(FIXTURE);
    const { records, error } = await collectUntilError(
      streamOf(gz.slice(0, Math.floor(gz.byteLength / 2))),
    );
    expect(error).toBeInstanceOf(MeshXmlError);
    expect(["truncated", "gzip_error"]).toContain((error as MeshXmlError).code);
    expect(records.length).toBeLessThan(UIS.length);
    expect(records.map((r) => r.ui)).toEqual(UIS.slice(0, records.length));
  });

  test("a non-XML body throws not_descriptor_xml", async () => {
    const { records, error } = await collectUntilError(
      streamOf(encode("<html><body>Moved</body></html>\n")),
    );
    expect(records).toEqual([]);
    expect((error as MeshXmlError).code).toBe("not_descriptor_xml");
  });

  test("an empty body throws not_descriptor_xml", async () => {
    const { error } = await collectUntilError(streamOf(new Uint8Array(0)));
    expect((error as MeshXmlError).code).toBe("not_descriptor_xml");
  });

  test("a large body that never opens the root stops early with not_descriptor_xml", async () => {
    const { error } = await collectUntilError(streamOf(encode("x".repeat(200_000)), 4096));
    expect((error as MeshXmlError).code).toBe("not_descriptor_xml");
  });

  test("a record without a label throws malformed_record naming its index, after the records before it", async () => {
    const broken = FIXTURE_TEXT.replace("<String>Attention</String>", "<String></String>");
    expect(broken).not.toBe(FIXTURE_TEXT);
    const { records, error } = await collectUntilError(streamOf(encode(broken)));
    expect(records.map((r) => r.ui)).toEqual(UIS.slice(0, 2));
    expect((error as MeshXmlError).code).toBe("malformed_record");
    expect((error as MeshXmlError).recordIndex).toBe(2);
  });

  test("a record whose concept list is never closed throws malformed_record", async () => {
    const broken = FIXTURE_TEXT.replace("</ConceptList>", "");
    expect(broken).not.toBe(FIXTURE_TEXT);
    const { records, error } = await collectUntilError(streamOf(encode(broken)));
    expect(records).toEqual([]);
    expect((error as MeshXmlError).code).toBe("malformed_record");
    expect((error as MeshXmlError).recordIndex).toBe(0);
  });

  test("a record that never closes stops at the size cap, without reading the body to its end", async () => {
    // The file's own header and the opening of its first record, then 10 MiB that never close it.
    const head = encode(FIXTURE_TEXT.slice(0, FIXTURE_TEXT.indexOf("<DescriptorUI>")));
    const filler = encode(" ".repeat(64 * 1024));
    const fillerChunks = 160;
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulled === 0) controller.enqueue(head);
        else if (pulled <= fillerChunks) controller.enqueue(filler);
        else controller.close();
        pulled += 1;
      },
    });
    const { records, error } = await collectUntilError(body);
    expect(records).toEqual([]);
    expect((error as MeshXmlError).code).toBe("malformed_record");
    expect((error as MeshXmlError).recordIndex).toBe(0);
    expect(pulled).toBeLessThan(fillerChunks);
  });

  test("a record without a UI throws malformed_record", async () => {
    const broken = FIXTURE_TEXT.replace("<DescriptorUI>D000346</DescriptorUI>", "");
    expect(broken).not.toBe(FIXTURE_TEXT);
    const { records, error } = await collectUntilError(streamOf(encode(broken)));
    expect(records.map((r) => r.ui)).toEqual(UIS.slice(0, 1));
    expect((error as MeshXmlError).code).toBe("malformed_record");
    expect((error as MeshXmlError).recordIndex).toBe(1);
  });
});

describe("decodeXmlText", () => {
  test("decodes the five entities and numeric references, and leaves others alone", () => {
    expect(decodeXmlText("a &amp; b &lt;c&gt; &quot;d&quot; &apos;e&apos;")).toBe(
      `a & b <c> "d" 'e'`,
    );
    expect(decodeXmlText("&#197;land &#xC5;land")).toBe("Åland Åland");
    expect(decodeXmlText("&nbsp; &#0; &#xD800;")).toBe("&nbsp; &#0; &#xD800;");
  });
});
