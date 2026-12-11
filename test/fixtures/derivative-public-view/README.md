# Products for the runner-fact contract

- `nemar-floor/` is a real nemar-floor `1.0.0-b5` product.
  It was produced locally by nemarOrg/nemar-process at tag `v0.1.10` (commit 8df99f0e8905f55a9aec446a50a761fd17616139, the first release with `RECIPE_VERSION = "1.0.0-b5"`), with `nemar-recipe run nemar-floor` on that repository's `tests/fixtures/eeg/dataset`.
  The arguments were: dataset `on007823` version `v1.0.0`, the tests' stand-in image digest `sha256:bbbb...` (64 `b`), run id `run-d6-fixture`, and the CPU environment (`uv sync --group runtime --extra cpu`).
  It was checked for host facts by card NP2's rules (no address literal, no user path, no host or user member, no local host or user name) before it was committed.
- `nemar-ica/` is nemarOrg/nemar-process `tests/fixtures/ica-views/product/` byte for byte, at commit 48353d6a377882c7fd48cccbf2820df12a873c2b (the files last changed in 8f542b966c970d10da572607b1a29b87a3c4f2fe).

`test/contract-derivative-public-view.unit.test.ts` reads them.
Nothing in either product is a runner file: no recipe release writes one yet (card NP2).
