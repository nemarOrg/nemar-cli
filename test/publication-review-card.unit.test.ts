/**
 * The short card of `nemar admin dataset publish next` (owner request of 2026-11-28) and what hangs
 * off it: the "Missing or wrong" list, "Holds approval", the model's notes under their items, the
 * prompt, the draft of a denial reason, and `d`, which still prints the whole review.
 *
 * The details are the real ones: the reasons come from the Worker's table, the decision card from
 * the Worker's `buildDecisionCard`, the report from the production parser, so a word the shared
 * tables change changes here. Golden strings are the owner's layout.
 *
 * CI TIER: unit-pure.
 */

import { describe, expect, test } from "bun:test";
import { PassThrough } from "node:stream";
import { buildDecisionCard } from "../backend/src/services/decision-card";
import type { PublicationReviewDetail } from "../shared/contract/publication-review-admin";
import { REASONS, type ReasonCode } from "../shared/publication-review";
import { detailsLines } from "../src/commands/admin-publish-next";
import { LineReader } from "../src/lib/prompt-lines";
import { type ReviewRead, reasonViewLine } from "../src/lib/publication-review-approve";
import { NOTE_MAX, denialDraft, missingItems, noteText } from "../src/lib/publication-review-card";
import { answerPrompt, cardLines, yAnswer } from "../src/lib/publication-review-next";
import { GATE_CLEAR, SNAPSHOT, detailOf, reasonView } from "./helpers/decision-card-fixtures";
import { row } from "./helpers/review-fixtures";

// biome-ignore lint/suspicious/noControlCharactersInRegex: matching the escape that chalk writes.
const uncolored = (text: string) => text.replace(/\u001b\[[0-9;]*m/g, "");

const NOW = Date.parse("2026-10-14T09:14:03Z");
const ID = "nm000516";

type Findings = NonNullable<PublicationReviewDetail["review"]>["findings"];
const finding = (
  question: Findings[number]["question"],
  severity: string,
  code: string,
  document: string | null,
  note: string,
): Findings[number] => ({
  question,
  severity,
  code,
  label: code,
  document,
  document_label: document,
  note,
});

/** A detail the way the Worker sends it: real reasons, a real parsed report, a real decision card. */
function detail(
  codes: ReasonCode[],
  review: Partial<NonNullable<PublicationReviewDetail["review"]>>,
  over: Partial<Omit<PublicationReviewDetail, "decision_card">> = {},
  gateOver = {},
): PublicationReviewDetail {
  const base = detailOf(
    {
      dataset_id: ID,
      reasons: codes.map(reasonView),
      outcome: codes.length === 0 ? "pass" : "fail",
      ...over,
    },
    { version: "1.0.2" },
    review,
  );
  return {
    ...base,
    decision_card: buildDecisionCard({
      detail: base,
      freshCovered: false,
      gate: { ...GATE_CLEAR, ...gateOver },
      autoDenyState: "none",
      snapshot: SNAPSHOT,
      current: null,
      freshLineage: null,
    }),
  };
}

const NOTES = {
  description: "No task, participant or device description; no file layout or usage notes.",
  changes: "CHANGES lists a 2.0 release that the dataset description does not.",
  ethics: "The ethics statement names no board or approval number.",
  provenance: "The README does not say where the recordings came from.",
  license: "dataset_description.json has no License field.",
};

/** The nm000516-like review: the owner's example of 2026-11-28. */
const FAILING = detail(
  [
    "identifier_screen_needs_acknowledgment",
    "question_failed",
    "question_unknown",
    "bids_unconcluded_at_review",
  ],
  {
    stored_verdict: "fail",
    questions: {
      complete_and_honest: "fail",
      meets_standards: "unknown",
      authors_and_license: "unknown",
      name_adequate: "pass",
    },
    findings: [
      finding(
        "complete_and_honest",
        "blocker",
        "description_incomplete",
        "readme",
        NOTES.description,
      ),
      finding(
        "complete_and_honest",
        "note",
        "evidence_incomplete",
        null,
        "Recordings were not all read.",
      ),
      finding("complete_and_honest", "concern", "changes_inconsistent", "changes", NOTES.changes),
      finding("meets_standards", "concern", "ethics_statement_inadequate", "readme", NOTES.ethics),
      finding("meets_standards", "concern", "provenance_unclear", "readme", NOTES.provenance),
      finding(
        "authors_and_license",
        "concern",
        "license_missing",
        "dataset_description",
        NOTES.license,
      ),
      // Notes and the other kind of finding are not listed.
      finding("authors_and_license", "note", "other", null, "Something minor."),
    ],
  },
);

const rowOf = () =>
  row({
    dataset_id: ID,
    requested_by_username: "bruaristimunha",
    requested_at: "2026-08-30 09:14:03",
  });

const render = (d: PublicationReviewDetail, unicode: boolean, force = false, r = rowOf()) => {
  const read: ReviewRead = { kind: "detail", detail: d };
  return uncolored(
    cardLines({
      position: 1,
      total: 366,
      row: r,
      read,
      answer: yAnswer(ID, read, force, false),
      force,
      now: NOW,
      unicode,
    }).join("\n"),
  );
};

describe("the short card, golden", () => {
  test("the nm000516-like review: what is missing or wrong, one line each, and what holds the approval", () => {
    expect(render(FAILING, true)).toBe(
      [
        "[1 of 366] nm000516  bruaristimunha  v1.0.2  requested 45d ago",
        "  Review: FAIL            Suggested: deny",
        "  Missing or wrong:",
        "    ✗ README      description incomplete",
        `        ${NOTES.description}`,
        "    ✗ CHANGES     inconsistent",
        `        ${NOTES.changes}`,
        "    ? Ethics      statement inadequate",
        `        ${NOTES.ethics}`,
        "    ? Provenance  unclear",
        `        ${NOTES.provenance}`,
        "    ? License     missing",
        `        ${NOTES.license}`,
        "  Holds approval:  identifier screen not acknowledged · BIDS validation not concluded",
      ].join("\n"),
    );
  });

  test("the same card without a terminal: x for the cross, semicolons for the dot, no escape sequences", () => {
    const text = render(FAILING, false);
    expect(text).toContain("    x README      description incomplete");
    expect(text).toContain("    ? Ethics      statement inadequate");
    expect(text).toContain(
      "  Holds approval:  identifier screen not acknowledged; BIDS validation not concluded",
    );
    expect(text).not.toContain("✗");
    expect(text).not.toContain("·");
    // The card as printed, colors and all, has only characters a log can hold.
    const raw = cardLines({
      position: 1,
      total: 1,
      row: rowOf(),
      read: { kind: "detail", detail: FAILING },
      answer: yAnswer(ID, { kind: "detail", detail: FAILING }, false, false),
      force: false,
      now: NOW,
      unicode: false,
    }).join("\n");
    expect(uncolored(raw)).not.toMatch(/[^\n\x20-\x7e]/);
  });

  test("a pass says nothing is missing and holds nothing", () => {
    const pass = detail([], {});
    expect(render(pass, true)).toBe(
      [
        "[1 of 366] nm000516  bruaristimunha  v1.0.2  requested 45d ago",
        "  Review: PASS            Suggested: approve",
        "  Missing or wrong: nothing",
      ].join("\n"),
    );
    expect(answerPrompt(yAnswer(ID, { kind: "detail", detail: pass }, false, false))).toContain(
      "y approve, n deny",
    );
  });

  test("an action_required review with gates only: nothing missing, the gates listed in a few words", () => {
    const gates = detail(
      [
        "identifier_screen_needs_acknowledgment",
        "bids_unconcluded_at_review",
        "license_lineage_unconfirmed",
        "name_differs_from_upstream",
      ],
      {},
      { outcome: "action_required" },
    );
    const text = render(gates, true);
    expect(text).toContain("  Review: ACTION REQUIRED");
    expect(text).toContain("  Missing or wrong: nothing");
    expect(text).toContain(
      "  Holds approval:  identifier screen not acknowledged · BIDS validation not concluded · license lineage needs evidence or is unresolved · name does not follow its upstream",
    );
  });

  test("an anonymous release is said, and the size line appears only for a large dataset", () => {
    expect(render(detail([], {}, { anonymous: true }), true)).toContain(
      "v1.0.2  ANONYMOUS RELEASE  requested",
    );
    expect(render(detail([], {}, { total_files: 12_400 }), true)).toContain(
      "  Size: about 12,400 files; locking them takes about 124 calls to the API",
    );
    expect(render(detail([], {}, { total_files: 40 }), true)).not.toContain("Size:");
  });

  test("a review that could not be read still has a card, from the list row", () => {
    const unread: ReviewRead = { kind: "unreadable", why: "HTTP 500" };
    const text = uncolored(
      cardLines({
        position: 2,
        total: 2,
        row: row({ dataset_id: ID }),
        read: unread,
        answer: yAnswer(ID, unread, false, false),
        force: false,
        now: NOW,
        unicode: false,
      }).join("\n"),
    );
    expect(text).toContain("[2 of 2] nm000516  alice");
    expect(text).toContain("(could not be read: HTTP 500)");
  });
});

describe("Missing or wrong", () => {
  test("a code and document once, a cross if any of its questions failed, their notes joined without repeats", () => {
    const d = detail(["question_failed"], {
      questions: {
        complete_and_honest: "fail",
        meets_standards: "unknown",
        authors_and_license: "pass",
        name_adequate: "pass",
      },
      findings: [
        finding("meets_standards", "concern", "provenance_unclear", "readme", "Source not named."),
        finding(
          "complete_and_honest",
          "blocker",
          "provenance_unclear",
          "readme",
          "Source not named.",
        ),
        finding("complete_and_honest", "blocker", "provenance_unclear", "readme", "No citation."),
      ],
    });
    expect(missingItems(d)).toEqual([
      {
        mark: "fail",
        subject: "Provenance",
        words: "unclear",
        detail: "Source not named. No citation.",
      },
    ]);
  });

  test("a failed question with no finding to say why is a line of its own, never nothing", () => {
    const d = detail(["question_failed"], {
      questions: {
        complete_and_honest: "pass",
        meets_standards: "pass",
        authors_and_license: "pass",
        name_adequate: "fail",
      },
      findings: [],
    });
    expect(missingItems(d)).toEqual([
      { mark: "fail", subject: "Name", words: "failed", detail: "" },
    ]);
  });

  test("a code a newer Worker invents is said as its own closed word", () => {
    const d = detail(["question_unknown"], {
      questions: {
        complete_and_honest: "unknown",
        meets_standards: "pass",
        authors_and_license: "pass",
        name_adequate: "pass",
      },
      findings: [finding("complete_and_honest", "concern", "new_kind_of_gap", null, "")],
    });
    expect(missingItems(d)).toEqual([
      { mark: "unknown", subject: "Finding", words: "new kind of gap", detail: "" },
    ]);
  });
});

describe("the model's note under an item", () => {
  test("whitespace is collapsed, control, format and separator characters are gone, nothing moves the cursor", () => {
    const hostile =
      "Line one\n\u2028line\u2029two\t\u001b[2Jstill here\u202e rtl\u200b zero\r\nend  ";
    const text = noteText(hostile);
    expect(text).toBe("Line one line two [2Jstill here rtl zero end");
    expect(text).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
  });

  test("a hostile note on a card prints as one plain line", () => {
    const d = detail(["question_failed"], {
      questions: {
        complete_and_honest: "fail",
        meets_standards: "pass",
        authors_and_license: "pass",
        name_adequate: "pass",
      },
      findings: [
        finding(
          "complete_and_honest",
          "blocker",
          "readme_mismatch",
          "readme",
          `Bad\n${String.fromCharCode(0x1b)}[2J${String.fromCharCode(0x202e)}text${String.fromCharCode(0x2028)}here`,
        ),
      ],
    });
    const lines = render(d, false).split("\n");
    expect(lines).toContain("    x README      does not match the dataset");
    expect(lines).toContain("        Bad [2Jtext here");
  });

  test("an over-long note is cut at the cap with an ellipsis; d keeps the whole of it", () => {
    const long = `${"word ".repeat(80)}end`;
    const cut = noteText(long);
    expect(cut.length).toBe(NOTE_MAX);
    expect(cut.endsWith("…")).toBe(true);
    const d = detail(["question_failed"], {
      questions: {
        complete_and_honest: "fail",
        meets_standards: "pass",
        authors_and_license: "pass",
        name_adequate: "pass",
      },
      findings: [finding("complete_and_honest", "blocker", "readme_mismatch", "readme", long)],
    });
    const card = render(d, false);
    expect(card).toContain(`        ${cut}`);
    expect(card).not.toContain(long.trim());
    const whole = uncolored(
      detailsLines({
        row: rowOf(),
        read: { kind: "detail", detail: d },
        answer: yAnswer(ID, { kind: "detail", detail: d }, false, false),
        input: {
          position: 1,
          total: 1,
          row: rowOf(),
          read: { kind: "detail", detail: d },
          answer: yAnswer(ID, { kind: "detail", detail: d }, false, false),
          force: false,
          now: NOW,
          unicode: false,
        },
      }).join("\n"),
    );
    expect(whole).toContain(long.trim());
  });

  test("no note, no line", () => {
    const d = detail(["question_failed"], {
      questions: {
        complete_and_honest: "fail",
        meets_standards: "pass",
        authors_and_license: "pass",
        name_adequate: "pass",
      },
      findings: [finding("complete_and_honest", "blocker", "readme_mismatch", "readme", "  \n ")],
    });
    expect(render(d, false).split("\n").slice(2)).toEqual([
      "  Missing or wrong:",
      "    x README      does not match the dataset",
    ]);
  });
});

describe("the prompt", () => {
  test("y is offered for a pass, and says how to get it for a review that is not one", () => {
    const pass: ReviewRead = { kind: "detail", detail: detail([], {}) };
    expect(answerPrompt(yAnswer(ID, pass, false, false))).toBe(
      "\n  y approve, n deny, d details, c comment, s skip, q quit > ",
    );
    const fail: ReviewRead = { kind: "detail", detail: FAILING };
    expect(answerPrompt(yAnswer(ID, fail, false, false))).toBe(
      "\n  n deny, d details, c comment, s skip, q quit   (y needs --force) > ",
    );
  });

  test("a reason nothing clears says y is not offered, not that --force would help", () => {
    const hard: ReviewRead = { kind: "detail", detail: detail(["submission_minimum_failed"], {}) };
    expect(answerPrompt(yAnswer(ID, hard, true, false))).toContain("(y not offered)");
  });
});

describe("the draft of a denial reason", () => {
  test("plain sentences the depositor can act on, the gates left out", () => {
    const draft = denialDraft(missingItems(FAILING), 2000);
    expect(draft).toBe(
      [
        "Please address the following before this dataset can be published.",
        `README: description incomplete. ${NOTES.description}`,
        `CHANGES: inconsistent. ${NOTES.changes}`,
        `Ethics: statement inadequate. ${NOTES.ethics}`,
        `Provenance: unclear. ${NOTES.provenance}`,
        `License: missing. ${NOTES.license}`,
      ].join(" "),
    );
    expect(draft).not.toContain("\n");
    expect(draft).not.toContain("identifier screen");
  });

  test("nothing missing, nothing offered", () => {
    expect(denialDraft([], 2000)).toBe("");
  });

  test("a draft over the limit drops the notes first, then items, and never exceeds it", () => {
    const items = missingItems(FAILING);
    const noNotes = denialDraft(items, 400);
    expect(noNotes).not.toContain(NOTES.description);
    expect(noNotes).toContain("License: missing.");
    const fewer = denialDraft(items, 140);
    expect(fewer.length).toBeLessThanOrEqual(140);
    expect(fewer).toContain("README: description incomplete.");
    expect(fewer).not.toContain("License");
  });
});

describe("the line editor takes the draft", () => {
  test("on a terminal the draft is on the line, and Enter sends it as it stands or as edited", async () => {
    const input = Object.assign(new PassThrough(), { isTTY: true });
    const output = new PassThrough();
    const reader = new LineReader(input, output);
    expect(reader.editable).toBe(true);
    const asked = reader.ask("Reason: ", "Please add a CHANGES entry.");
    input.write("\n");
    expect(await asked).toBe("Please add a CHANGES entry.");
    reader.close();
  });

  test("anywhere else the draft is ignored: a pipe's line is the script's own", async () => {
    const input = new PassThrough();
    const reader = new LineReader(input, new PassThrough());
    expect(reader.editable).toBe(false);
    const asked = reader.ask("Reason: ", "A draft nobody typed.");
    input.write("The script's reason\n");
    expect(await asked).toBe("The script's reason");
    reader.close();
  });
});

describe("d prints the whole review, so nothing the card left out is lost", () => {
  test("every reason's statement, cure and command, the decision card and the model's answers", () => {
    const read: ReviewRead = { kind: "detail", detail: FAILING };
    const answer = yAnswer(ID, read, false, false);
    const input = {
      position: 1,
      total: 1,
      row: rowOf(),
      read,
      answer,
      force: false,
      now: NOW,
      unicode: false,
    };
    const text = uncolored(detailsLines({ row: rowOf(), read, answer, input }).join("\n"));
    expect(text).toContain("Decision card");
    for (const r of FAILING.reasons) {
      expect(text).toContain(reasonViewLine(r));
      expect(text).toContain(REASONS[r.code].sentence);
    }
    expect(text).toContain("complete_and_honest");
    expect(text).toContain("y is not offered:");
    expect(text).toContain("Version:  1.0.2");
  });

  test("a review that could not be read says so", () => {
    const read: ReviewRead = { kind: "unreadable", why: "HTTP 500" };
    const answer = yAnswer(ID, read, false, false);
    const text = detailsLines({
      row: rowOf(),
      read,
      answer,
      input: { position: 1, total: 1, row: rowOf(), read, answer, force: false },
    }).join("\n");
    expect(text).toContain("could not be read (HTTP 500)");
  });
});
