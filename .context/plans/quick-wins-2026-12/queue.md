# Queue and collisions

One slot pool (`claude-worker`, max 3). The board's Steps order is the priority order: lane A, then B, C, D, E interleaved by the order rows appear.
`status` dispatches the first ready step whose dependencies are `done`.

## Collisions

Every "after" rule is encoded as `Depends` on the board.

| Pair | Shared | Rule |
| --- | --- | --- |
| A4, A5 | upload credential renewal path | A5 after A4 |
| B2, B6, B7, B8, B11 | `.github/workflows/test.yml` | B6 after B2; B7 after B6; B8 after B7; B11 after B8 |
| B1, B3 | backend test timeouts | B3 after B1 |
| B11, B12 | many files across the tree | outline until CP3; each runs with no other step active |
| C2, C5, C6 | `src/lib/api/client.ts`, `src/lib/cli-output.ts` | C5 after C2; C6 after C5 |
| C3, C4 | `src/commands/auth.ts`, `src/index.ts` | C4 after C3 |
| C4, D6, D14 | `src/commands/admin.ts` | D6 and D14 after C4 |
| C7, D11, D12 | `backend/src/mcp/tools/search-datasets.ts`, `shared/contract/mcp.ts` | D11 after C7; D12 after D11 |
| D4, D7 | `backend/src/routes/users.ts` | D7 after D4 |
| D5, D22, D23 | `backend/src/services/s3.ts` | D22 after D5; D23 after D22 |
| D13, D23 | `backend/src/services/data-router.ts` | D23 after D13 |
| D16, D19 | `backend/src/services/enrich-dataset.ts` | D19 after D16 |
| D22, E9 | `backend/src/routes/data.ts`, manifest services | E9 after D22 |
| D10, E10 | `backend/src/routes/admin/exemplar.ts` | E10 after D10 |
| E1, E2 | `scripts/zarr/generate_zarr.py` | E2 after E1 |

Two steps not listed here that turn out to share a file: the second to merge takes `origin/dev` in and reruns its gates; the manager logs the pair so the lead adds it here at the next checkpoint.
