# G4a deposit path: plan

Manager: `g4a-deposit-path` (not started; this pack is the brief).
Program plan: `.context/plans/program-2026-12/plan.md` on branch `chore/program-2026-12` (section 3, G4; section 5, the 22 rules; section 7.5, milestone 0.10.77).
Goal: an upload that says complete is complete, a credential lists only its own dataset, and an exit code tells a script the truth.
Milestone 0.10.77, issues #1934, #2600, #941, #2141, #2219, #2212, #2669, #2607.
State lives on `board.md`; history in `board-log.md`; cards in `cards/` (preamble `cards/README.md`); the measurements behind every verdict in `research/remeasure-2026-12-05.md`.

## 0. How the manager uses this plan

- One epic, opened with `/project:epic-dev` under milestone 0.10.77.
  The cards write the epic branch as `feature/issue-2911-epic-g4a-deposit-path`; the manager replaces it in each card when the epic issue exists (the form is `feature/issue-N-epic-g4a-deposit-path`).
- Merge authority: the manager squash-merges a phase pull request (PR) into the epic branch after its `project:pr-review-toolkit` review converged (at most two rounds) and `gh pr checks` exits 0 on the final head.
  The epic-to-`dev` merge and the release belong to the lead.
- Security first (program rule 19): D1, D2, S0, S1, S2 and S3 touch data integrity, the location log or credentials.
  Each gets an advisor consult before the fix is written, and D1 and S0 are the first two cards dispatched.
- Territory: `src/lib/upload/`, `src/lib/git-annex/`, `src/commands/dataset.ts`, `src/commands/sandbox.ts`, `src/lib/update-check.ts`, `src/lib/admin-command.ts`, `src/index.ts` (the root hook only), the `requireAuth` helper in `src/commands/admin.ts` and `src/commands/admin-pr-reviews.ts`, `backend/src/services/sts.ts`, `backend/src/routes/datasets/upload.ts`, `backend/src/middleware/cliVersion.ts`, and new files under `shared/` and `test/`.
  Anything else is a patch note for its owner (section 7).
- Hot files and their one writer in this epic:
  `src/commands/admin.ts` (A1 only), `.github/workflows/test.yml` (T1 only), `shared/openapi.json` and `backend/wrangler-sccn.toml` (S2 only), the Architecture Decision Record (ADR) index (S0 only; the number comes from the program board), `CHANGELOG.md` (DOC only), `test/unit-pure-timings.json` (rows are added at their key-sorted position by the card that adds the test; T1 checks them).
  In the plan's tables "timings" means that file.
  `backend/src/index.ts` is not touched by any card.
  The manager asks the lead for each token before the card is dispatched.
- One writer at a time on `src/lib/upload/transfer.ts`: D1, then D2, then L1, then S1 (section 3).
- No production or staging command by any agent.
  Everything that needs a real bucket or the dev Worker is an owner step in section 5, written as a command, an expected result and a time.
- Tiers are the board's: `simple`, `implement` (straightforward) and `hard`; `lead` is the manager's own work.
- Cards S2 and S3 are outlines: `manager_board.py card` reports them as not dispatchable on purpose, until the lead completes them from the accepted decision record.

## 1. What was measured

Every issue was re-measured against `origin/dev` at `4f291079` on 2026-12-05; the record is `research/remeasure-2026-12-05.md`.

| Issue | Verdict | Consequence for the cards |
| --- | --- | --- |
| #1934 | Present and reproduced: a 1,000-byte object under a 4,096-byte key passes `git annex copy` and `git annex fsck --fast --from`. | D1 detects, D2 repairs through git-annex (measured), S1 removes the per-key asks that cannot see size. |
| #2600 | Present at `src/lib/upload/finalize.ts:321-329`. | P1; its twin in `nemar dataset update` is P2. |
| #941 | Present at `backend/src/services/sts.ts:112-116` and `:144-148`; git-annex sends a list with no prefix, not HeadBucket, and only in `initremote` on a new prefix. | S0 pins the measurement and writes the decision record; S1 is buildable now; S2 and S3 wait on Q3 and Q4. |
| #2141 | Parts 1 and 2 are fixed on `dev` since 0.10.68 (PR #2630): `nemar dataset push` copies through `copyAnnexedForPush` with renewal, before the git push, and a finished upload keeps its tracking stamp. Part 3 (the validation runs on every invocation) and the optional `--resume-data-only` remain. | No card for part 3 here (Q9). P2 gives `dataset update` the same renewing copy. |
| #2219 | Not reproducible as stated: no 30-minute value exists in the deposit path of any version read, and the reporter was on 0.8.75 (see #2212). What remains is one file that outlasts one 2-hour lease. | L1 names the file and the limit; a longer lease is Q5. |
| #2212 | Present at `src/lib/update-check.ts:183`. Also `backend/src/middleware/cliVersion.ts:59`, `:72` and `:84` tell an old CLI to install a package named `nemar`, which is not this one, and `backend/src/routes/admin/datasets-lifecycle.ts:2015` repeats the banner's command. | U1 declares the command once. |
| #2669 | Present at `src/commands/admin.ts:340-347` (64 call sites), `src/commands/admin-pr-reviews.ts:594` and three places in `src/commands/sandbox.ts`. A correct helper exists (`requireSignedIn`). | A1. |
| #2607 | Present: no command rethrows `ConfigCorruptError`, and `datasetLookupFailure` calls it a network failure. | C1 checks the file once, before any command runs. |

Already fixed, with the evidence the manager posts (section 5):
- #2141 part 1: `src/commands/dataset.ts:5990-6137` on `origin/dev`, tests `test/push-copy-renewal.test.ts` and `test/dataset-push-cli.test.ts`.
- #2141 part 2: `retainTrackingAfterSuccess`, `src/lib/upload/finalize.ts:418`, test `test/upload-retain-tracking.test.ts`.
- #2219 for every case but one oversized file: the renewing copy, 0.10.16 for uploads and 0.10.68 for push.

## 2. Cards

| Card | Issue | One line | Tier | Depends | Hot files |
| --- | --- | --- | --- | --- | --- |
| `PS.md` | all | Post the pre-screen evidence; no code. | lead (the manager itself) | none | none |
| `D1.md` | #1934 | An upload or push completes only when a listing of the dataset's prefix shows every annexed key at its declared size; an unavailable listing is never clean. | hard | none | timings |
| `D2.md` | #1934 | A wrong-size object is retracted in the location log and sent again with `--fast`, once per run; a key already there at its size is registered, not sent. | hard | D1, Q1 | none |
| `P1.md` | #2600 | A refused git-annex branch push fails the upload's push step, which stays unstamped; every caller of `pushToGitHub` must read its warning. | implement | none | timings |
| `P2.md` | #2600, #2141 | `nemar dataset update` copies through the renewing, size-checked path and stops before the pull request on a failed copy or branch push. | implement | D2, Q10 | timings |
| `A1.md` | #2669 | Admin and sandbox commands exit 1 when nobody is signed in. | simple | Q7 for sandbox | `src/commands/admin.ts`, timings |
| `C1.md` | #2607 | A corrupt `config.json` is reported, with its path, before any command runs. | implement | Q8 | none |
| `U1.md` | #2212 | One declared update command that crosses a minor version, used by the banner and by the Worker's messages. | implement | none | timings |
| `L1.md` | #2219 | A file that outlasts one credential lease is named, with its size and the lease length. | implement | D2 | timings |
| `S0.md` | #941 | Pin what git-annex asks of S3 as a test, write the owner's canary and the decision record for prefix-only credentials. | hard | none | ADR index, timings |
| `S1.md` | #941, #1934 | The copy path asks S3 only for objects and for a listing of its own prefix: every copy is `--fast`, and presence comes from the listing. | hard | D2, then L1 (file order) | timings |
| `S2.md` | #941 | Session policies list only their own prefix (Worker side). Outline until Q3 and Q4. | hard | S0, Q3, Q4 | `shared/openapi.json`, `backend/wrangler-sccn.toml` |
| `S3.md` | #941 | A new remote is set up without a bucket-wide request (CLI side). Outline until Q3. | hard | S1, S2, Q3 | timings |
| `T1.md` | all | The new git-annex tests join the `annex-gate` job; timings rows checked. | simple | every code card | `.github/workflows/test.yml`, timings |
| `DOC.md` | all | One documentation PR that says what the CLI now says. | implement | every code card | `CHANGELOG.md` |
| `GATE.md` | all | Seam review and the epic-to-`dev` PR. | hard | all | none |

Every fix card names its problem class from the program plan (P3, an effect recorded before it is confirmed; P4, an infrastructure error read as a verdict; P5, a first page read as the whole; P8, a hand-kept copy) and the guard that fails on the next instance.

## 3. Order, and what runs in parallel

Three implementer slots.

- **Wave 1, in parallel, no shared file:** D1, S0 and P1 first (security first), then A1, C1 and U1 as slots free.
  Six cards, six disjoint file sets.
- **The `transfer.ts` chain, strictly in sequence:** D1, D2, L1, S1.
  Each starts from the epic branch after the one before it merged.
- **Beside the chain:** P2 after D2 (it calls the function D2 finishes, and edits `src/commands/dataset.ts`, which D1 and D2 touch only in the push action's output lines).
- **Owner-gated:** S2 after S0's decision record is accepted (Q3, Q4); S3 after S1 and S2.
  If the owner has not answered when everything else is merged, the epic goes to `dev` without S2 and S3 (program rule 17), and #941 stays open with S0 and S1 done.
- **Last:** T1, DOC, then GATE.

| Pair | Together | Why |
| --- | --- | --- |
| D1 with S0, P1, A1, C1, U1 | yes | disjoint files |
| D2, L1, S1 with each other | no | one writer on `src/lib/upload/transfer.ts` |
| P2 with L1 or S1 | yes | `dataset.ts` update action against `transfer.ts` |
| A1 with anything | yes | needs the `admin.ts` token; a one-function edit |
| S2 with S3 | in sequence | the CLI reads what the Worker starts sending |

## 4. Decisions that are the owner's

None of these is decided here.
A card that depends on one says so, and the recommended answer is what the card is written for.
Only Q9 is of a class that may take its default at the deadline (program question Q7); the rest change what a person sees, a credential, or policy.

| ID | Card | Question | Recommended answer |
| --- | --- | --- | --- |
| Q1 | D2 | When the CLI finds an object at the wrong size, may it withdraw the location-log record and send the file again through git-annex (which writes a new version over the short object), once per run, with the uploader's ordinary credentials? | Yes. It needs no new permission: the same credential can already write that key. The alternative is detection only (D1), after which an administrator removes the object by hand. |
| Q2 | D1 | Run the existing fleet audit for recorded keys at the wrong size across every dataset (`nemar admin rework annex key-registration`, read-only without `--apply`), and ask the reporter of #1934 to report the multipart truncation to git-annex upstream? | Yes to both. The owner runs the audit (section 5); the manager posts the request on #1934. |
| Q3 | S2, S3 | How does a new dataset's first `initremote` run once credentials no longer list the bucket? (a) An empty bucket used only for that one command, after which the remote is pointed at the real bucket (measured locally: no request reaches the real bucket). (b) A second, 15-minute credential that may list, issued only while the dataset has no marker. (c) The Worker writes the marker and the remote's record when it creates the dataset. | (a). It uses two documented git-annex commands and closes the listing completely; it costs one empty bucket per environment, created by the owner. (b) leaves a 15-minute listing window to anyone who can create a dataset, sandbox included. (c) has the Worker write git-annex's internal files. S0's decision record carries the evidence. |
| Q4 | S2 | Old CLIs (0.8.75 is in the field) send `HEAD` before each copy and run a plain `initremote`, so a prefix-only upload policy may break them. Roll out by: download policy for everyone at once; upload policy only for a CLI that asks for it; then an owner switch that makes it unconditional on a date? | Yes, with the switch 30 days after 0.10.77 and a notice. Until the switch, a caller can still obtain the old policy by not asking, so #941 closes at the switch, not at the release. |
| Q5 | L1 | Raise the longest upload lease above 2 hours (a federation token may last 36) for a batch that holds a very large file? | Not in 0.10.77. No measurement shows a single file outlasting a lease in the field; L1 makes the case visible, and the reporter of #2219 is asked for the version and the error text first. |
| Q6 | U1 | Add a `nemar update` command, as #2212 suggests? | No. The banner names the command; a command that runs a package manager for the person is a new surface (ADR 0039 kept the update check small). |
| Q7 | A1 | Should `nemar sandbox`, `sandbox status` and `sandbox reset` also exit 1 when nobody is signed in, and should queries such as `nemar auth status` keep exit 0? | Yes and yes. A command that could not do its work fails; a command whose answer is "nobody is signed in" has answered. |
| Q8 | C1 | Refuse every command, before it starts, while `config.json` is not valid JSON (`--help`, `--version` and shell completion excepted), instead of patching each catch? | Yes. It is one check, and the next broad catch cannot bring the mislabel back. Commands that read no configuration then fail too, with the same recovery instruction. |
| Q9 | none | Move the rest of #2141 (reuse a passing BIDS validation for an unchanged tree, `--resume-data-only`) to milestone 0.10.80 with the other upload performance work, and never reuse the identifier preflight (ADR 0087 runs it twice on purpose)? | Yes. |
| Q10 | P2 | In `nemar dataset update`, once upload credentials were issued, a failed copy or a refused git-annex branch push stops before the pull request with exit 1 (as `dataset push` does since PR #2630); a contributor who is refused credentials continues as today? | Yes. |
| Q11 | U1 | Installed CLIs older than 0.10.77 keep printing the old banner. Publish a system notice naming `bun install -g nemar-cli@latest`? | Yes, once, by the owner, after 0.10.77 is on npm. Notices have no version filter today, so everyone sees it until it is cleared. |

## 5. Steps for the owner and the lead

Agents run none of these.

| ID | Who | When | What | Expected |
| --- | --- | --- | --- | --- |
| O1 | manager | at start | Post on #2141: parts 1 and 2 are on `dev` since 0.10.68, with the file and test names of section 1. Post on #2219: the re-measure, and ask for the CLI version and the error text. Post on #1934: Q2's upstream request. | Three comments; no issue closed. |
| O2 | owner | any time | `nemar admin rework annex key-registration --prefix nm` and the same with `--prefix on`, without `--apply`. | A count of keys recorded at the remote without an object at their declared size. Any is a dataset to repair. |
| O3 | owner | after S0 merges | The session-policy canary on the dev bucket with the test fixture, by `scripts/sts-policy-canary.ts` and its runbook (S0 writes both). | A table of request against status for each candidate policy; it goes into the decision record before Q3 and Q4 are answered. |
| O4 | owner | after Q3 is answered (a) | Create the empty bucket in each environment (private, no public access, objects expire after one day) and name it in the Worker's variables through the PR S2 opens. | S2's tests pass against the stand-in; the dev Worker names the bucket. |
| O5 | owner | after the epic is on `dev` | The real dev upload canary (program plan, #1741): upload a small dataset with one file over 1 GiB to the dev Worker, change one file and `nemar dataset push`, then overwrite one object with a shorter one using owner credentials and run the upload again. | First run "Upload complete!"; the push copies one file; the last run reports one object at the wrong size, sends it again, and completes. |
| O6 | owner | after 0.10.77 is on npm | Q11's notice, with `nemar admin notice set`. | Old CLIs print the working command. |
| O7 | lead | before the release PR | Close or move every open issue of milestone 0.10.77 (0.10.70 shipped with nine still open): #2141 moves if Q9 is yes; #941 stays open until Q4's switch. | No open issue in the milestone at release. |

## 6. What the seam review of the epic-to-`dev` PR must check

1. **No path says complete before the size check.**
   Read every success line of `dataset upload`, `dataset push` and `dataset update` and trace each to a listing that was read in this run or to a stamp D1 defines.
2. **No copy without `--fast` is left in the three commands** once S1 is in.
   A copy without `--fast` records a short object as present again (measured), so one left behind undoes D2.
   Copies in other territories (`src/lib/e2e-test.ts`, `src/lib/normalize-dataset.ts`, `src/lib/exemplar-clone.ts`) are listed, not changed.
3. **Stamps from older CLIs are not trusted.**
   A progress file written by 0.10.76 with `s3_upload` or `github_push` stamped is checked again on its first run under the new code.
4. **One declaration each:** the key-size rule (`shared/annex-key.ts`; no parser left in `src/lib/upload/`), the update command (`shared/cli-update.ts`), the not-signed-in helper (`requireSignedIn`).
   Each has its scan test, and each scan was watched failing.
5. **Unavailable is never clean:** a listing that failed, was cut short or exceeded its page limit ends in "could not verify", with nothing stamped and nothing retracted.
6. **Exit codes from the built bundle,** not only from source: `bun run build`, then three admin commands, one sandbox command and one corrupt-config run, each with an empty configuration directory.
7. **The banner and the Worker agree** on the update command, and the Worker's minimum-version message names `nemar-cli`.
8. **Credentials (if S2 and S3 are in):** the policy JSON against O3's table; the old CLI's path still works until the switch; the switch is absent from `backend/wrangler-sccn.toml` unless the owner's PR added it; the empty bucket's name never reaches a pushed `remote.log`.
9. **Both git-annex versions ran every new test file** (the `annex-gate` list), none skipped.
10. **Documentation and changelog:** the documentation PR quotes the new messages word for word; the changelog names the three behavior changes a script can observe (unauthenticated admin commands now exit 1, `dataset update` now stops where it warned, an upload can now fail on a size mismatch).
11. **Territory:** no edit outside section 0's list; every patch note of section 7 was delivered.
12. **Owner steps:** O5 is scheduled; O3 ran if S2 is in.

## 7. Found outside this group's territory (patch notes, not cards)

- `src/lib/e2e-test.ts:249` logs a failed git-annex branch push and goes on; the fleet end-to-end test uploads through the one-shot `copyToAnnexRemote`, so it does not exercise the user's upload path at all.
  O5 is the canary for that path.
- `backend/src/routes/admin/datasets-lifecycle.ts:2015` (G3's file) repeats the banner's command; U1 changes that one string only with the lead's word, else hands G3 the line.
- The upload policy grants no `s3:AbortMultipartUpload`, so an abandoned multipart upload keeps its parts until a bucket lifecycle rule removes them; whether such a rule exists is an owner read.
- `datasetLookupFailure` calls every error that is not an `ApiError` a network failure; C1 removes the corrupt-configuration case only.
- The environment-credential fallback of `nemar dataset push` (`src/commands/dataset.ts:6138-6153`, no NEMAR credentials) keeps the one-shot copy and gets no size check; it has no dataset prefix to list with.
