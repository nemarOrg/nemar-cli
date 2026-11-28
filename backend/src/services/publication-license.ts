/**
 * The publication's LICENSE (ADR 0142, owner amendment of 2026-11-28): when a dataset is published
 * without a license file and its `License` field names a license whose official text NEMAR holds,
 * the publication adds LICENSE to `main` before the version tag, so the published version, and the
 * version DOI's manifest made from that tag, contain it.
 *
 * The rule of what is written is `shared/standard-edits/license.ts`; this module only reads the
 * repository and writes the file. It never replaces a file: a root license file of any spelling
 * means nothing is added, and the write itself is create-only (`createFileIfAbsent`), so a file
 * pushed between the read and the write is kept too.
 */

import {
  PUBLICATION_LICENSE_PATH,
  isRootLicenseFile,
  publicationLicenseFile,
  publicationLicenseIdOf,
} from "../../../shared/standard-edits/license.js";
import { createFileIfAbsent, getBlobContent, getTreeAtRef } from "./github";

/** What the step did, in closed words; the audit row and the log line carry it. */
export type PublicationLicenseOutcome =
  /** LICENSE was added with the official text of `spdx`. */
  | { outcome: "added"; spdx: string }
  /** The depositor's license file is kept as it is (`path`, the root file found). */
  | { outcome: "present"; path: string }
  /** The License field names no license NEMAR holds the official text for: nothing is added. */
  | { outcome: "no_text" }
  /** `dataset_description.json` is missing, unreadable or has no License: nothing is added. */
  | { outcome: "no_field" };

/** The commit subject of the added file. */
export function publicationLicenseCommitMessage(spdx: string): string {
  return `Add LICENSE (${spdx}) as declared in dataset_description.json`;
}

/**
 * Add the publication's LICENSE to `repo`'s `main` when the rule says to, and say what happened.
 * Throws only when GitHub cannot be read or written; the caller fails the step then, before the
 * tag, so a resumed run tries again.
 */
export async function addPublicationLicense(
  repo: string,
  pat: string,
): Promise<PublicationLicenseOutcome> {
  const tree = await getTreeAtRef(repo, "main", pat);
  const existing = tree.find((e) => !e.path.includes("/") && isRootLicenseFile(e.path));
  if (existing) return { outcome: "present", path: existing.path };

  const desc = tree.find((e) => e.path === "dataset_description.json" && e.type === "blob");
  if (!desc) return { outcome: "no_field" };
  let field: unknown;
  try {
    const parsed = JSON.parse(await getBlobContent(repo, desc.sha, pat)) as unknown;
    field =
      parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>).License
        : undefined;
  } catch (err) {
    if (err instanceof SyntaxError) return { outcome: "no_field" };
    throw err;
  }
  if (typeof field !== "string" || field.trim() === "") return { outcome: "no_field" };

  const spdx = publicationLicenseIdOf(field);
  const content = spdx === null ? null : publicationLicenseFile(spdx);
  if (spdx === null || content === null) return { outcome: "no_text" };

  const written = await createFileIfAbsent(
    repo,
    PUBLICATION_LICENSE_PATH,
    content,
    publicationLicenseCommitMessage(spdx),
    pat,
    "main",
  );
  return written === "created"
    ? { outcome: "added", spdx }
    : { outcome: "present", path: PUBLICATION_LICENSE_PATH };
}
