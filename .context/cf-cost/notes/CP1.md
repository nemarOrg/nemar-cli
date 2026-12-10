# CP1 note: the D1 index gate reading (lead, 2026-12-03)

Reading: nemar-api Observability query builder, full UTC day 2026-12-02 (00:00 to 24:00 UTC), filter `$workers.event.request.url` starts with `https://data.nemar.org/`, read by the lead in the owner's dashboard on 2026-12-03 at the owner's request (the owner moved the read day from 2026-12-03 to 2026-12-02).
Logs were sampled at 100% until about 23:00 UTC and at 20% after; the gate is a ratio, so sampling cancels.

Measured:
- Sall (CPU sum, all data.nemar.org invocations): 71,951,497 ms over 929,584 invocations.
- S302: 21,032,209 ms; N302: 393,933 (median 12 ms).
- Other statuses, for context: 200: 378,188 / 22,939,197 ms (median 28); 206: 55,070 / 17,485,703 ms (median 278); 503: 50,474 / 9,337,534 ms (median 128); 500: 28,361 / 87,382 ms; 404: 21,439 / 865,912 ms.

302 medians by dataset (count / CPU sum / median / mean):
- nm000229 (1,470 entries, 526,581 bytes): 30,264 / 470,172 / 6 / 15.54
- nm000254 (8,696 entries, 3.4 MB): 2,842 / 233,455 / 70 / 82.14
- on003825: 5,796 / 763,654 / 123 / 132
- on006110: 2,346 / 1,870,984 / 693 / 798
No dataset with over 50,000 files was looked up separately.

Gate (computed): (S302 - 6 x N302) / Sall = (21,032,209 - 2,363,598) / 71,951,497 = 25.9%, below the owner's 30% (D1).
The medians do rise with manifest size, but both conditions are required, so the gate fails.

Ruling, per the pre-registered rule (plan section 4, D1; ADR 0150): no path index is built.
S3, S5, S6, S7 and O4 (the index epic) are dropped; S2C (the per-path answer cache for manifests of at least 256 KiB) already merged and shipped in 0.10.68, so S11 runs: ADR 0150 becomes accepted with this reading.
Not re-litigated here: the 503s' CPU (9.3 M ms) and the 206s' (17.5 M ms) are outside this gate; O5 measures the per-request CPU target after the release.
