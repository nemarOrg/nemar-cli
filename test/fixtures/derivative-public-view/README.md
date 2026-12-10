# Products for the public-view contract

Source: nemarOrg/nemar-process at commit 48353d6a377882c7fd48cccbf2820df12a873c2b (the files last changed in 8f542b966c970d10da572607b1a29b87a3c4f2fe).

- `nemar-ica/` is `tests/fixtures/ica-views/product/` byte for byte.
- `nemar-floor/` is `tests/recipes/golden/nemar-floor-1.0.0-b5/` byte for byte.
- `public/` holds the expected public copies of the private-full files of `nemar-ica/` (the floor golden has none), written by `generate_public.py`.
  It is an implementation independent of the TypeScript module, using the recipes' own JSON settings (`json.dumps(value, sort_keys=True, indent=2, ensure_ascii=False, allow_nan=False) + "\n"`, as `common/files.py` writes).
  It removes every listed member (by name, or under its parent), drops the listed columns from the TSV tables and from the tables a record embeds, then rewrites every reference to a file whose public bytes differ to that file's public digest and size, repeating until nothing changes.
  Each source JSON file round-trips through that call unchanged.

`test/contract-derivative-public-view.unit.test.ts` reads them.
To refresh, copy all the products from one nemar-process commit, update the commit above, and run `uv run --no-project python -I test/fixtures/derivative-public-view/generate_public.py` from the repository root.
