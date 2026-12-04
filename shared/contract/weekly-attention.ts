/**
 * Does this week need a person to look? One rule, shared by the weekly report's headline
 * (backend/src/services/import-weekly-summary.ts) and by `nemar admin import weekly`'s exit
 * code (src/commands/admin.ts), so the two cannot drift (ADR 0054; epic #1586, phase 6).
 *
 * Before this file the command restated the rule by hand, and the Neurobagel reasons were added
 * to the headline and not to the command: an issue flagged a week for Neurobagel reasons and the
 * command exited 0 for the same week. A rule written twice is a rule that disagrees with itself.
 *
 * Pure, with no imports. The Neurobagel part carries VERDICTS AND COUNTS ONLY: the weekly report is
 * filed on a public-facing repository, and a dataset behind a finding may be an anonymous deposit,
 * so nothing here names a dataset, says what kind of finding a count is, or says which dataset
 * it concerns.
 */

export type WeeklyVerdict = "healthy" | "alarm" | "unknown" | "unchecked";

/** The four checks of the Neurobagel verification sweep. */
export const WEEKLY_NEUROBAGEL_CHECKS = ["store", "node", "registration", "drift"] as const;
export type WeeklyNeurobagelCheck = (typeof WEEKLY_NEUROBAGEL_CHECKS)[number];

/** Days by verdict. */
export interface VerdictDays {
  healthy: number;
  alarm: number;
  unknown: number;
  unchecked: number;
}

/**
 * The daily runs the Neurobagel verification sweep wrote in the window. The sweep runs once a
 * day, so a window of seven days expects this many rows; a cron that died on day two leaves
 * fewer, and silence is evidence only when there was work to do (ADR 0053).
 */
export const NEUROBAGEL_EXPECTED_DAILY_RUNS = 7;

/**
 * Daily runs allowed to be absent before the week asks for attention. One, because the window
 * ends at the moment the weekly job starts, which is the moment the day's own run starts, and
 * which of the two writes first is not defined.
 */
export const NEUROBAGEL_MISSED_RUNS_TOLERATED = 1;

export interface NeurobagelWeekly {
  /** Daily runs recorded in the window, and how many of them failed outright. */
  runs: number;
  failedRuns: number;
  /** Runs by their overall verdict. */
  days: VerdictDays;
  /** Days by verdict, for each check, so "not checked" can be said with a count. */
  checkDays: Record<WeeklyNeurobagelCheck, VerdictDays>;
  /** The most recent run in the window. */
  latest: {
    at: string;
    overall: WeeklyVerdict;
    checks: Record<WeeklyNeurobagelCheck, { verdict: WeeklyVerdict; reason: string }>;
  };
}

// The RFC clock's week (RFC program card R3). Declared here, with no imports, because the Worker
// writes it and `nemar admin import weekly` reads it.

/** A listed RFC: opened and not decided. */
export interface RfcListed {
  /** Four digits, as the index prints it. */
  number: string;
  /** Sanitized for a public report. */
  title: string;
  /** `open` while the close is ahead of the report's instant, `closed` once it has passed. */
  phase: "open" | "closed";
  /** The close instant, UTC, to the minute. */
  closesAt: string;
  /** The close plus 14 days, UTC, to the minute: the decision is due by then. */
  dueBy: string;
  /** The decision is due by an instant the report's instant has passed. */
  overdue: boolean;
}

/** What the index says, as of the report's instant. */
export interface RfcIndexReading {
  listed: RfcListed[];
  /** Records with no `opened_at` yet. */
  drafts: number;
  /** Records decided (accepted or rejected) or withdrawn. */
  decided: number;
}

export interface RfcClockRun {
  /** ISO 8601, as GitHub wrote it. */
  createdAt: string;
  /** `success`, `failure`, ... or `null` while the run has not ended. */
  conclusion: string | null;
  /** A link into the repository's runs, or `null` when GitHub gave none of that shape. */
  url: string | null;
}

/**
 * The RFC clock's week. Each part is `null` when its read failed (unknown, never zero), and
 * `attention` holds one phrase per reason a person should look, decided here at the report's
 * instant, so that the headline and `nemar admin import weekly` repeat them and cannot disagree.
 */
export interface RfcWeekFacts {
  index: RfcIndexReading | null;
  /** The workflow's `state`, or `null` when it could not be read. */
  workflow: { state: string } | null;
  /** `latest` is `null` when the workflow has never run; the whole value is `null` when unread. */
  run: { latest: RfcClockRun | null } | null;
  attention: string[];
}

// The support tickets' week (#1967; ADR 0112, "Inbound mail becomes support tickets"). Declared
// here, with no imports, because the Worker writes it and `nemar admin import weekly` reads it.

/**
 * Days an escalated ticket may go without a staff action before the week asks for attention. A
 * ticket handed to its escalation owner and then left alone for a week is the one ticket the
 * report names as a reason to look; the rest of the section is reported, not attention.
 */
export const TICKET_ESCALATED_IDLE_DAYS = 7;

/** The kinds `mail_tickets.filtered` holds (migration 0111), in the order the report lists them. */
export const TICKET_FILTERED_KINDS = ["bulk", "auto_reply", "bounce", "rate_limited"] as const;
export type TicketFilteredKind = (typeof TICKET_FILTERED_KINDS)[number];

/**
 * The support tickets' week, as COUNTS ONLY, over the tickets every administrator may see: not
 * restricted (neither by its row nor by its queue's tag) and with no excluded account. The report
 * is filed on a public-facing repository, so no reference, subject, address, assignee or queue is
 * carried, and a ticket an administrator may not know exists is not counted at all, not even as a
 * number. Every count is measured; the whole value is `null` when the read failed.
 */
export interface TicketWeekFacts {
  /** Tickets in each working status now. */
  open: number;
  pending: number;
  escalated: number;
  /** Of those three statuses, the tickets nobody holds. */
  unassigned: number;
  /** Tickets created in the window that are neither spam nor filtered. */
  arrived: number;
  /** Whole days since the oldest ticket in a working status was created; `null` when there is none. */
  oldestOpenDays: number | null;
  /**
   * Escalated tickets with no staff action (an event an administrator made) for more than
   * {@link TICKET_ESCALATED_IDLE_DAYS} days; a requester's message does not count as one.
   */
  escalatedIdle: number;
  /** Tickets created in the window, not spam, filed quietly, by why. */
  filtered: Record<TicketFilteredKind, number>;
  /** Tickets created in the window that are spam now. */
  spam: number;
}

/** The reasons the ticket week asks for attention: an unknown week, and an escalation left idle. */
export function ticketAttention(t: TicketWeekFacts | null | undefined): string[] {
  if (t === null || t === undefined) return ["support ticket counts could not be determined"];
  if (t.escalatedIdle > 0) {
    return [
      `${t.escalatedIdle} escalated ticket(s) with no staff action for ${TICKET_ESCALATED_IDLE_DAYS} days`,
    ];
  }
  return [];
}

export interface HeartbeatWeekFacts {
  rows: {
    id: string;
    source: string;
    status: "on_time" | "late" | "failing" | "not_wired" | "unreadable";
    lastOkAt: string | null;
    lastOutcome: string | null;
  }[];
  late: number;
  failing: number;
  notWired: number;
}

export interface D1TickWeekFacts {
  cron: string;
  ticks: number;
  medianCalls: number | null;
  maxCalls: number | null;
  medianStatements: number | null;
  maxStatements: number | null;
  overThreshold: number;
  unmeasured?: number;
}

/** Public counts only. Credential labels and probe dates belong to the admin ledger. */
export interface CredentialWeekFacts {
  ok: number;
  expiring: number;
  expired: number;
  rejected: number;
  noExpiry: number;
  stale: number;
}

export function hasRecordedCredentialState(f: CredentialWeekFacts): boolean {
  return f.ok + f.expiring + f.expired + f.rejected + f.noExpiry > 0;
}

/** The facts the verdict reads. Every field a consumer may lack is allowed to be absent or null. */
export interface WeeklyAttentionFacts {
  week: string;
  coverageStatus: "healthy" | "alarm" | "unknown" | null;
  autoImportEnabled: boolean | null;
  dispatchLost: boolean | null;
  issuesClosed: number | null;
  /** The daily Neurobagel runs; null (or absent) when none was recorded in the window. */
  neurobagel?: NeurobagelWeekly | null;
  /**
   * Findings that need a person, counted over the window and over what stands, from every place
   * the feature records one. A count only: null when it could not be counted, and absent when
   * the consumer predates it, which is also unknown.
   */
  neurobagelFindings?: number | null;
  /**
   * The upstream freshness pass (epic #1046 phase 4b, ADR 0111): null when it did not run or
   * failed, absent when the consumer predates it, which is also unknown. Stale mirrors are NOT a
   * reason to ask for attention (an expected backlog until the scheduled re-pull exists, and a
   * permanent alarm gets muted: ADR 0053); only not seeing is. A mirror that could not be
   * compared, or a pass that stopped early, reaches the headline through `errors`.
   */
  upstream?: { counts: unknown } | null;
  /**
   * The upstream re-pulls' week (epic #1046 phase 7, ADR 0111): null when it could not be read,
   * absent when the consumer predates it, which is also unknown. `attention` holds the phrases the
   * Worker decided, one per reason a person should look, and only a person's work raises one: a
   * scheduler that stopped while a switch is on, a scheduler that waits for the two first re-pulls
   * to be run by hand while a switch is on, a dispatch nobody answered or that GitHub did
   * not accept, a claim to merge held for an hour, a re-pull that ended failed, a re-pull that used
   * all its resumes or all its finish runs, a cap that cannot be read. A switch that is off, every other hold (a gate waited
   * on, a fault the path saw) and a run's refusal raise none (ADR 0053).
   */
  repulls?: { attention: readonly string[] } | null;
  /**
   * The RFC clock's week (RFC program card R3, risk K1): null when it could not be read, absent
   * when the consumer predates it, which is also unknown. `attention` holds the phrases the Worker
   * decided, one per reason a person should look: a list of RFCs, a workflow state or a last run
   * that could not be read, a workflow GitHub no longer has enabled (it switches a scheduled
   * workflow off after 60 days without repository activity), a clock whose newest run is older
   * than 48 hours or absent, a newest run that failed, and an RFC past its decision due date.
   * A quiet week, with nothing open, an active workflow and a recent run that did not fail, raises
   * none.
   */
  rfcs?: { attention: readonly string[] } | null;
  /**
   * The support tickets' week (#1967): null when it could not be read, absent when the consumer
   * predates it, which is also unknown. Only an escalated ticket idle for a week asks for
   * attention; the other counts are reported, not attention (ADR 0053).
   */
  tickets?: TicketWeekFacts | null;
  heartbeats?: HeartbeatWeekFacts | null;
  d1Ticks?: D1TickWeekFacts[] | null;
  /** Production triggers expected in this report, including any with no rows at all. */
  expectedD1Triggers?: readonly string[];
  credentials?: CredentialWeekFacts | null;
  errors: { stage: string; error: string }[];
}

export interface WeeklyAttention {
  attention: boolean;
  /** One phrase per reason, in the order the headline lists them. */
  problems: string[];
  /** The Neurobagel checks that did not run on at least one day of the week. */
  notChecked: WeeklyNeurobagelCheck[];
}

/** The checks that were `unchecked` on at least one day, which a headline must not call normal. */
export function neurobagelNotChecked(n: NeurobagelWeekly): WeeklyNeurobagelCheck[] {
  return WEEKLY_NEUROBAGEL_CHECKS.filter((c) => n.checkDays[c].unchecked > 0);
}

export function weeklyAttention(f: WeeklyAttentionFacts): WeeklyAttention {
  const problems: string[] = [];
  if (f.coverageStatus === "alarm") problems.push("coverage is alarming");
  if (f.coverageStatus === "unknown") problems.push("coverage could not be determined");
  if (f.autoImportEnabled === false) problems.push("auto-import is OFF");
  if (f.dispatchLost === true) problems.push("dispatches are not landing");
  // An absence of sweep rows is an unknown that arrives WITHOUT an error entry, so it is the one
  // null the errors check below cannot see. The crons record every run, so no rows means they
  // did not run: the silence this epic is about.
  if (f.issuesClosed === null) {
    problems.push("no daily sweep activity was recorded, so the daily jobs may not be running");
  }

  const n = f.neurobagel ?? null;
  let notChecked: WeeklyNeurobagelCheck[] = [];
  if (n === null) {
    problems.push("no Neurobagel verification run was recorded, so that job may not be running");
  } else {
    notChecked = neurobagelNotChecked(n);
    if (n.latest.overall === "alarm") problems.push("Neurobagel verification is alarming");
    if (n.latest.overall === "unknown") {
      problems.push("Neurobagel verification could not be determined");
    }
    if (n.days.alarm > 0 && n.latest.overall !== "alarm") {
      problems.push(`Neurobagel verification alarmed on ${n.days.alarm} day(s) this week`);
    }
    if (n.days.unknown > 0 && n.latest.overall !== "unknown") {
      problems.push(`Neurobagel verification could not be determined on ${n.days.unknown} day(s)`);
    }
    if (n.failedRuns > 0) {
      problems.push(`the Neurobagel sweep itself failed on ${n.failedRuns} run(s)`);
    }
    const missed = Math.max(0, NEUROBAGEL_EXPECTED_DAILY_RUNS - n.runs);
    if (missed > NEUROBAGEL_MISSED_RUNS_TOLERATED) {
      problems.push(
        `the daily Neurobagel verification is missing for ${missed} of ${NEUROBAGEL_EXPECTED_DAILY_RUNS} day(s)`,
      );
    }
  }
  // Findings are folded in with no label of their own and no kind: the headline of a public
  // report says that something needs a person, and the audit log says what.
  if (f.neurobagelFindings === null || f.neurobagelFindings === undefined) {
    problems.push("Neurobagel findings could not be counted");
  } else if (f.neurobagelFindings > 0) {
    problems.push(
      `${f.neurobagelFindings} Neurobagel finding(s) need attention (see the audit log)`,
    );
  }
  if (f.upstream === null || f.upstream === undefined) {
    problems.push("upstream freshness could not be determined");
  }
  // The re-pull week decides its own reasons (they need the switches, the scheduler's stamp and
  // the clock); an unknown week is a reason of its own, as every other unknown is (ADR 0054).
  if (f.repulls === null || f.repulls === undefined) {
    problems.push("upstream re-pull activity could not be determined");
  } else {
    problems.push(...f.repulls.attention);
  }
  // The RFC clock decides its own reasons (they need the report's instant and GitHub's answers);
  // an unknown clock is a reason of its own, as every other unknown is (ADR 0054).
  if (f.rfcs === null || f.rfcs === undefined) {
    problems.push("the RFC clock could not be determined");
  } else {
    problems.push(...f.rfcs.attention);
  }
  // Unknown is a reason of its own, as every other unknown is (ADR 0054).
  problems.push(...ticketAttention(f.tickets));
  if (f.heartbeats == null) {
    problems.push("scheduled job states could not be determined");
  } else {
    if (f.heartbeats.late > 0) problems.push(`${f.heartbeats.late} scheduled job(s) late`);
    if (f.heartbeats.failing > 0) problems.push(`${f.heartbeats.failing} failing`);
    if (f.heartbeats.rows.some((row) => row.status === "unreadable")) {
      problems.push("some scheduled job states could not be determined");
    }
  }
  if (f.d1Ticks == null) {
    problems.push("D1 statements per tick could not be determined");
  } else {
    const recorded = new Set(f.d1Ticks.filter((tick) => tick.ticks > 0).map((tick) => tick.cron));
    if (f.d1Ticks.some((tick) => tick.overThreshold > 0)) {
      problems.push("a tick used more than 800 D1 statements");
    }
    for (const cron of f.expectedD1Triggers ?? []) {
      if (!recorded.has(cron)) problems.push(`no tick was recorded for \`${cron}\``);
    }
    const unmeasured = f.d1Ticks.reduce((total, tick) => total + (tick.unmeasured ?? 0), 0);
    if (unmeasured > 0) problems.push(`${unmeasured} tick(s) were not measured`);
    if (f.d1Ticks.some((tick) => tick.ticks > 0 && tick.unmeasured === undefined)) {
      problems.push("some D1 tick measurements could not be determined");
    }
  }
  if (f.credentials == null) {
    problems.push("credential states could not be determined");
  } else if (!hasRecordedCredentialState(f.credentials)) {
    problems.push("no credential state was recorded");
  } else {
    const { expiring, expired, rejected, stale } = f.credentials;
    if (expiring + expired + rejected + stale > 0)
      problems.push("credential states need attention");
  }
  if (f.errors.length > 0) problems.push(`${f.errors.length} part(s) of this report failed`);
  return { attention: problems.length > 0, problems, notChecked };
}
