# Risks

| Risk | Observation | Read by | If bad | Decides |
| --- | --- | --- | --- | --- |
| Stale triage: issues already fixed get re-fixed | a worker reports "already fixed on dev" | every report | close with evidence, drop the step | manager (closing is authorized) |
| Dev moves fast (another session's epics land daily) | a step PR goes CONFLICTING | every tick | the worker merges origin/dev in and reruns gates | manager |
| Flaky CI blocks the merge gate | the same check fails without the diff twice | every tick | one rerun, then an issue with the log; a gate is never relaxed | manager, lead if twice in 7 days |
| A "quick win" hides a design decision | a worker stops on "design looks wrong" or needs an ADR | every report | the step goes to `owner` or the lead rewrites the card | lead |
| Agents touch production by accident | any command in a report against api.nemar.org, a real bucket or a real repo | every report | stop the worker, report to the owner at once | owner |
| Disk fills from worktrees and bun installs | `df -h ~` under 30 GiB | each dispatch | no dispatch; remove merged worktrees; ask | manager |
| Release PR reruns from many dev merges | passwordless-auth-test or the auth email budget trips on the owner's release PR | each checkpoint | tell the owner; B6 addresses it | owner |
| Outside PRs drift further from Bru's intent | fixes change behavior Bru designed | A4/A5 review | ask the owner whether to involve Bru before merging | owner |
