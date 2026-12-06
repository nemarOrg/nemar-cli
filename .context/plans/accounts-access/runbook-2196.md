# Runbook: re-invite the blocked collaborator of #2196

For the owner, after the release that carries `nemar admin users collaborations` is in production.
Nobody runs it before the owner decides to.

`USERNAME` below stands for the collaborator's NEMAR username, taken from the issue;
this file names no person.

## Before the first command

- Run it only after the lead's read of one affected repository (plan section 5, read 3) has confirmed the cause:
  an invitation GitHub marks expired, or none at all for a recorded grant.
- Each batch with `--reinvite --apply` makes GitHub send up to 50 invitation messages to this one person,
  one per dataset re-invited.
  Tell the collaborator before the first batch, so the messages are expected.
- Re-invitations go only to the named account.
  `--apply` also records the state GitHub shows for every collaborator of each dataset it reads, not only the named account's;
  it sends nothing to them.

## How a pass moves

The command reads the account's datasets in dataset id order, `--limit` at a time.
While datasets remain, it ends with `Next batch:` and the exact command for the next batch, carrying `--after`.
The pass is over when a run prints no next command.
Each batch is a command the owner runs and reads before the next one; there is no loop to leave running.

The exit code speaks for that batch only:
0 when nothing remains after it, every repository it read could be read, and every grant in it is settled, so nothing is left to send.
A dataset an earlier batch could not read is named in that batch's output; the owner repairs it from there (step 4), and later exit codes do not remember it.
A plain read without `--reinvite` reports states, and its exit code does not judge them.

## 1. Dry run

```sh
nemar admin users collaborations USERNAME
```

It reads GitHub for the first 50 datasets and writes nothing.
Each row is a dataset, the state GitHub shows now (`accepted`, `pending`, `expired`, `absent`, or `-` when GitHub could not be read) and the outcome.
The `states:` line counts the grants by state.
To see what a batch would send without sending it, add `--reinvite`.
Run each printed next command until none is printed, to read every dataset.

## 2. Re-invite, one batch

```sh
nemar admin users collaborations USERNAME --reinvite --apply --limit 50
```

It re-creates this account's invitations that GitHub shows as `expired` or `absent`, and prints `renewed` and `remaining`.
Read the batch before going on:

- `Not settled:` counts the grants that did not end settled, by outcome (for example `github_refused`).
- `GitHub could not be read for:` names datasets that were passed over with nothing recorded; note them for step 4.
- `Stopped early:` means the call ended before its limit; the next command resumes after the last dataset it finished.
- `The outcome is unknown` means the call got no answer, so invitations may have been sent.
  Run the dry run it prints for the same batch, or the same command again: an invitation already sent reads as `pending`, and nothing is sent for it.

## 3. The next batches

Run the command printed under `Next batch:`, which is the same command with `--after` set, and read it as in step 2.
Repeat until a run prints no next command.

## 4. The datasets a batch could not finish

For each dataset named under `GitHub could not be read for:`, or with a grant not settled, run that dataset alone:

```sh
nemar admin users collaborations USERNAME --dataset ID --reinvite --apply
```

If the same dataset fails twice in a row, stop and look at its repository before running it again.

## 5. Ask the collaborator to accept

When the pass is over, ask the collaborator to run:

```sh
nemar dataset invitations --accept
```

It accepts every pending dataset invitation on their GitHub account.

## 6. The final check: a re-invite dry run over the whole pass

```sh
nemar admin users collaborations USERNAME --reinvite --limit 100
```

It sends nothing; it says what a re-invite would still send.
Run each printed next command until none is printed.
The repair is done when the last batch exits 0 and no batch named a dataset under `GitHub could not be read for:`.
A row with `would_renew` (still `expired` or `absent`) goes back to step 4 for that dataset.
To also record these states, add `--apply` without `--reinvite`: it records GitHub's state for every collaborator of each dataset read, and sends nothing.
