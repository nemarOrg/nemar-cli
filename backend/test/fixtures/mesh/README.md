# Fixture provenance

`desc2026-excerpt.xml` is a verbatim excerpt of NLM's `desc2026.gz` (downloaded 2026-12-03 from `https://nlmpubs.nlm.nih.gov/projects/mesh/MESH_FILES/xmlmesh/desc2026.gz`; `Last-Modified: Wed, 12 Aug 2026 18:33:47 GMT`, `ETag: "1008a44-658ddd3fe86cb"`, 16,812,612 bytes, sha256 `ccd4d0d33bebfd4c836a59e7dd0c635b1d4e20c4f5a6abc55e2eb0ba4c8716dd`).
It keeps the file's header (XML declaration, DOCTYPE, root element) and footer byte for byte, and these 14 records in file order:
D000001 Calcimycin (first record; `&amp;` in qualifier names), D000346 Afghanistan (class 4), D001288 Attention, D002363 Case Reports (class 2), D004569 Electroencephalography (entry term EEG), D004576 Electromyography, D005074 Evoked Potentials, Visual, D005260 Female (class 3), D005387 Finland (a non-ASCII entry term), D008568 Memory, D012890 Sleep, D015225 Magnetoencephalography, D018913 Event-Related Potentials, P300, D058256 Brain Waves.
The excerpt itself is 79,991 bytes, sha256 `411a1140d306dc5be7624431c9ea73d473f5cbf27705302b397d91ac418db508`; `backend/test/mesh-descriptor-xml.test.ts` and `backend/test/mesh-store-d1.test.ts` read it.

Cut with this Bun script (`bun run cut-fixture.ts <desc2026.gz> <out.xml> <UI>...`):

```ts
// Cut a verbatim excerpt of NLM's desc<year> file: the header, the chosen records in file order, the footer.
const [path, outPath, ...uis] = process.argv.slice(2);
const want = new Set(uis);
const stream = Bun.file(path).stream().pipeThrough(new DecompressionStream("gzip")).pipeThrough(new TextDecoderStream());
let buf = ""; let header: string | null = null; const parts: string[] = [];
for await (const chunk of stream) { buf += chunk;
  if (header === null) { const i = buf.indexOf("<DescriptorRecord "); if (i === -1) continue; header = buf.slice(0, i); buf = buf.slice(i); }
  let end: number;
  while ((end = buf.indexOf("</DescriptorRecord>")) !== -1) {
    const start = buf.indexOf("<DescriptorRecord ");
    const rec = buf.slice(start, end + 19); buf = buf.slice(end + 19);
    const ui = rec.match(/<DescriptorUI>([^<]+)</)![1];
    if (want.has(ui)) parts.push(rec);
  } }
if (!buf.includes("</DescriptorRecordSet>")) throw new Error("no footer");
await Bun.write(outPath, `${header}${parts.join("\n")}\n</DescriptorRecordSet>\n`);
console.log(parts.length, "records");
```
