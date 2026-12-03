# Risks

| Risk | Observation | Read by | If bad | Decides |
| --- | --- | --- | --- | --- |
| Double approval mints two DOIs | P1 race test; production audit rows `import_auto_release` per request after deploy | P1 review; C3 | stop the sweep (revert P1's tick wiring) and file | lead, then owner |
| Uncapped dispatch hits GitHub secondary rate limits or the org's concurrent-job limit | backoff rows and queued runs after deploy | C3 | raise the brake `AUTO_IMPORT_MIN_INTERVAL_MIN` (owner) | owner |
| Auto-acknowledge passes something identifying | P2 tests; the first 20 automated acknowledgments read by the lead after deploy | C3 | turn the classifier's acknowledge path off by revert | lead, then owner |
| A new reader floods review findings | FP gate per reader (at most 5 review findings per 100 files) | each reader's PR | the reader does not merge | lead |
| Website or observability deploy before the API has the routes | both render "not yet available" on 404 or missing columns | P5a, P5b tests | none needed | manager |
