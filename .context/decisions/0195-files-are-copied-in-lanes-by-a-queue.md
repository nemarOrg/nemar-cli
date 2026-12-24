# ADR 0195: A publication's files are copied in lanes, by the consumer of a queue

**Status:** proposed
**Date:** 2026-12-24
**Owner:** Seyed Yahya Shirazi
**Amends:** ADR 0194 ("How a publication promotes": who copies the files, and when; what is proven of each file is unchanged)

## Context

ADR 0194 has a publication copy every file from `prepublish/<id>/` to `<id>/`, in calls of about twenty seconds that the CLI repeats.
One call works on one dataset at a time.
Measured in production on 2026-12-23, that is 27 small files a second, or 470 MB a second for large ones, so a dataset of 99,000 files takes hours, the largest take days, and closing the terminal stops it.
Forty datasets at once each kept that speed: the limit is one line of work per dataset, not S3.

## Decision

1. **A lane is a range of keys of one folder.**
   The first lane of a folder has no beginning and the last has no end, so together they cover every key there can be, and a file that arrives during a pass is in one of them.
   The bounds are keys of the listing that counts the files: a lane is closed after 1,000 files or 100 GB.
   Keys sort by backend and size, so bounds cannot be reckoned.
2. **One message on a Cloudflare queue is one turn of one lane.**
   The consumer takes the lane's lease, works for about 45 seconds, records the last key that is done, and sends the lane again when it is not.
   The listing is a lane too, so a very large dataset is listed in several turns, and its first lanes are at work before the listing ends.
3. **A pass is over when every lane of it is, and the copy when a whole pass copied nothing.**
   The call that finishes the last lane begins the next pass, by one conditional update.
   Lanes change who does a pass and not what it proves: every check of ADR 0194 is the same code.
4. **The state is in D1:** one row for the run of a dataset (`copy_runs`), and one for each lane (`copy_lanes`).
   A lane's row is written only by the call that holds its lease, and that call asks before each write to the bucket.
5. **Slow and dead are told apart by the lease.**
   It lasts two minutes, and a call that works renews it every thirty seconds, also while it waits for one copy of 5 GiB.
   A lane whose lease ran out belongs to a dead call.
   What that call had copied and not recorded makes its pass one that copied something, so another pass follows.
6. **No message is relied on.**
   One that comes twice, late or for a run that is over finds its lane done, held or gone, and is acknowledged.
   Two exceptions, because nobody else may be waiting for the run.
   A message that is delivered *again* and finds its lane held waits for the lease to end: the dead call may have been its own first delivery.
   One that did not get its lane and finds it free comes back: a call may have let it go, and lost the database's answer.
7. **The approval waits and reports.**
   It begins the run, sends the lanes, waits up to ten seconds, and answers in the fields of before.
   When nobody held a lane and nothing moved for two minutes, it sends the unfinished lanes again.
   A copy that ended more than ten minutes ago is not published by as it is:
   an upload session from before the promotion can write for up to two hours, and nobody would look at what it wrote.
   Such an approval begins one more pass of the same run,
   and the promotion ends only when a whole pass has again copied nothing.
   The marker before the first file, the look for files outside the known folders, the git-annex branch and the dataset's row stay the approval's, in the order of ADR 0194.
8. **The look before the row changes, and the lock step after a promotion, run in lanes as well.**
   The first belongs to one publication request: its lanes end at their next turn when that request is denied or withdrawn, and a finished look counts for 15 minutes, because files can still be uploaded.
   For a dataset that this request did not promote, the lock step is as it was.
9. **S3's 503 is waited out.**
   A request is asked again up to eight times, after growing, random pauses.
   A turn that still fails gives the lane back with its place and a delay, and eight such turns in a row without progress stop the run.
   A copy that S3 does not answer is asked for once in a turn, because it is waited for ten minutes and a call lives for fifteen.
10. **A stop is recorded once, the lowest key winning**, and the other lanes end at their next turn.
    The approval that followed the run is told of it; any later approval lets the run go on from where each lane is.
    A stop that may pass is answered with a 5xx, after which the CLI asks again by itself.
    After three of them in a row without progress it is a 409, which no CLI asks again after:
    CLI 0.10.80 begins its count of failures anew with every answer between two stops, and would never end.
    Progress is a key or a part that is done.
    In the look before the row changes it is not, because that look begins with the first file after a stop.
    A person who approves again has all three anew.
11. **Without the queue's binding everything runs as before**, and a dataset that is no more than one lane's work is copied in the approval's own call.

The table and the queue are not only for publications: `copy_runs.kind` says what a run is for, and the move of private datasets (ADR 0194, phase 5b) is to become a second kind.

## Consequences

- Up to 32 turns run at a time, for all datasets together; many publications at once share them.
- Closing the terminal stops nothing once the lanes are sent.
  The dataset still becomes public only when an approval comes back: `approve --resume` finds the copying done.
- A failure that may pass by itself is told minutes later than before, because the lane is tried again first.
- `nemar dataset publish status` shows the pass and how much is done, and `dataset_promotions.copy_seconds` how long the copying took.
- Four queues have to exist before a deploy that names them (`backend/wrangler-sccn.toml`).
- A message that ends in the dead-letter queue is not looked at by anything: the run waits for the next approval, which sends its lanes again.
  It is told by the log line `[copy-lanes] message given up` and the reason `queue-give-up` of ADR 0151,
  and `publish status` says when nobody has worked on the copy for some minutes; of the look before it and the lock step it says nothing.
- A lane has five files or parts under way and not six:
  a Worker may hold six connections, and it is not established whether a D1 query waits behind them.
- A turn makes 2,500 requests at most, so that its D1 queries stay under the 1,000 of one invocation (`backend/src/lib/invocation-budget.ts`).

## Alternatives considered

- **More copies at once in one call:** a Worker may hold six connections, so it does not scale, and closing the terminal still ends it.
- **Several approvals at once from the CLI:** needs a new CLI and an open terminal.
- **S3 Batch Operations:** copies without the size and checksum checks between the copy and the lock, and its jobs need their own role and reports.
- **Durable Objects or Workflows:** a second way to keep state beside D1, for what one conditional update does.
- **Bounds reckoned from the hash in a key:** keys sort by backend and size first, so such lanes would be very uneven.

## Receipts

- #3343; `.context/plans/prepublish/fast-copy.md` (the plan and the measurements).
- `backend/test/copy-lanes.test.ts`, `backend/test/copy-lanes-approval.test.ts` and `backend/test/copy-lanes-endings.test.ts`: a call cut off before each of its writes, messages doubled and out of order, two calls that end a pass at the same moment, and a stop that never passes.
- Not measured yet: the speed on Amazon and on Cloudflare's queue.
  The canary of the plan (100,000 small files and several of 4 to 5 GiB) comes before the release.
