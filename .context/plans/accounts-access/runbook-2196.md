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
- Every command below acts on the one named account and nothing else.

## 1. Dry run

```sh
nemar admin users collaborations USERNAME
```

It reads GitHub for the first 50 datasets and writes nothing.
Each row is a dataset, the state GitHub shows now (`accepted`, `pending`, `expired`, `absent`, or `-` when GitHub could not be read) and the outcome.
The `states:` line counts the grants by state, and `remaining` counts the datasets this call did not reach.
To see what the batch would send without sending it, add `--reinvite`.
A dry run records nothing, so running it again reads the same first datasets, not the next ones.

## 2. Re-invite in batches

```sh
nemar admin users collaborations USERNAME --reinvite --apply --limit 50
```

It re-creates the invitations GitHub shows as `expired` or `absent` and prints `renewed` and `remaining`.
It exits 1 while `remaining` is above zero or a repository could not be read.

## 3. Repeat until nothing remains

Run the same command again while `remaining` is above zero.
A call that stopped early (`stopped=github_unavailable`, `renewal_cap`, `deadline` or `record_failed`) goes on where it ended when it is run again.
If `GitHub could not be read for:` names the same datasets on two runs in a row, stop and look at those repositories before running it again.

## 4. Ask the collaborator to accept

When `remaining` is 0, ask the collaborator to run:

```sh
nemar dataset invitations --accept
```

It accepts every pending dataset invitation on their GitHub account.

## 5. Dry run again

```sh
nemar admin users collaborations USERNAME
```

Every row is expected to show `pending` or `accepted`.
The dry run reads only the first 50 datasets (`--limit 100` at most), and repeating it reads the same ones.
To read every dataset, run it with `--apply` and without `--reinvite`, which records the states and sends nothing, and repeat that until `remaining` is 0:

```sh
nemar admin users collaborations USERNAME --apply --limit 100
```

A row still `expired` or `absent` goes back to step 2 for that dataset alone, with `--dataset ID`.
