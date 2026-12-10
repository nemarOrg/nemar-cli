# Products for the public-view contract

Source: nemarOrg/nemar-process at commit 48353d6a377882c7fd48cccbf2820df12a873c2b (the files last changed in 8f542b966c970d10da572607b1a29b87a3c4f2fe).

- `nemar-ica/` is `tests/fixtures/ica-views/product/` byte for byte.
- `nemar-floor/` is `tests/recipes/golden/nemar-floor-1.0.0-b5/` byte for byte.
- `public/` holds the expected public copies of the private-full files of `nemar-ica/`, written by Python's `json` with the recipes' own settings (`json.dumps(value, sort_keys=True, indent=2, ensure_ascii=False, allow_nan=False) + "\n"`, as `common/files.py` writes) after removing every member `PUBLIC_REDACTED_KEYS` lists; each source file round-trips through that call unchanged.

`test/contract-derivative-public-view.unit.test.ts` reads them.
Refresh all three from one nemar-process commit and update the commit above.
