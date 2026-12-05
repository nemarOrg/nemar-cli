/**
 * The "Time to publish" section of the weekly import summary and of the import coverage issue
 * (epic #2713, #2717). Pure: it imports only the shape (`shared/contract/publish-metrics.ts`), so
 * the two report modules that print it load no service code.
 *
 * Counts are plain numbers in that shape; every figure that can be unknown (the median, the 90th
 * percentile, the age of the availability figures) is null and prints as `unknown`, never 0.
 */

import { MISS_CAUSES, type PublishMetrics } from "../../../shared/contract/publish-metrics.js";

/**
 * A count as the reports print one: `unknown` for null, never 0. The same rule as `count` in
 * `import-weekly-summary.ts`, restated here because that module imports this one.
 */
function count(n: number | null): string {
  return n === null ? "unknown" : String(n);
}

/** Hours as the section prints them, or unknown. */
function hoursText(h: number | null): string {
  return h === null ? "unknown" : `${h} h`;
}

/**
 * The time-to-publish section: the first imports of the last 30 days in buckets, the median and the
 * 90th percentile, the open misses of the 24-hour target by cause, and availability. Counts and
 * fixed words only, no dataset named (the report is filed on a public-facing repository); the names
 * are one command away. `null` is unknown, never zero. The weekly report and the coverage issue both
 * print it, so the two cannot describe the same figures differently.
 */
export function publishMetricsSection(m: PublishMetrics | null): string[] {
  if (m === null) {
    return [
      "Time to publish could not be computed for this report. This is **unknown**, not zero.",
    ];
  }
  const b = m.first_imports.buckets;
  const a = m.availability;
  const open = m.open;
  const lines = [
    `First imports published over the past ${m.window_days}-day window, timed from the OpenNeuro snapshot (or from when NEMAR first saw it, if later). The target is ${m.target_hours} hours.${m.measured_since === null ? " **No discovery scan has recorded a snapshot time yet**, so every first import is backlog." : ""}`,
    "",
    "| | |",
    "|---|---|",
    `| Under 6 hours | ${count(b.under_6h)} |`,
    `| 6 to 24 hours | ${count(b["6h_to_24h"])} |`,
    `| **Over 24 hours** | **${count(b.over_24h)}** |`,
    `| Time unknown | ${count(b.unknown)} |`,
    `| Median | ${hoursText(m.first_imports.median_hours)} |`,
    `| 90th percentile | ${hoursText(m.first_imports.p90_hours)} |`,
    `| Backlog (snapshot older than the measurement), not timed | ${count(m.first_imports.backlog_published)} |`,
    `| Re-pulled versions, not timed | ${count(m.repull_versions)} |`,
    "",
  ];
  if (open === null) {
    lines.push("Open misses could not be read: **unknown**, not zero.");
  } else {
    lines.push(
      `Not public ${m.target_hours} hours after the snapshot: **${count(open.misses.length)}** (of which ${count(open.misses.filter((x) => x.backlog).length)} backlog). Not public yet, inside the ${m.target_hours} hours: ${count(open.within_target)}. Not public, start unknown: ${count(open.unknown_start)}.`,
      "",
      "| cause | open misses |",
      "|---|---|",
      ...MISS_CAUSES.map((c) => `| \`${c}\` | ${count(open.misses_by_cause[c])} |`),
    );
  }
  lines.push(
    "",
    `Availability over ${count(a.mirrors)} mirrors: complete ${count(a.complete)}, under 90 percent of bytes ${count(a.under_90_pct)}, 90 percent or more but incomplete ${count(a.incomplete_90_pct_or_more)}, unknown ${count(a.unknown)}. The figures are ${hoursText(a.generated_at_age_hours.median)} old at the median and ${hoursText(a.generated_at_age_hours.oldest)} at the oldest.`,
    "",
    "Names and causes: `nemar admin import metrics`.",
  );
  return lines;
}
