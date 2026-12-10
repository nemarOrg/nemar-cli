"""Write the expected public copies of the private-full files under ``public/``.

An implementation independent of ``shared/contract/derivative-public-view.ts``, in the recipes' own
JSON writer settings (nemar-process ``common/files.py``): remove the listed members and columns, then
rewrite every reference to a file whose public bytes differ, to a fixpoint.
The lists are copied from the TypeScript module; the test compares the two byte for byte.

    uv run --no-project python -I test/fixtures/derivative-public-view/generate_public.py
"""

from __future__ import annotations

import hashlib
import json
import pathlib
import sys

HERE = pathlib.Path(__file__).resolve().parent
PRODUCTS = ("nemar-ica", "nemar-floor")
KEYS = {
    "gpu_name",
    "gpu_memory_cap_mb",
    "gpu_allocator_limit_mb",
    "allocator_limit_mb",
    "parallel_width",
    "width_before",
    "width_after",
    "baseline_bytes",
    "baseline_mib",
    "others_bytes",
    "others_mib",
    "threads",
    "num_threads",
    "onnxruntime_threads",
    "max_threads",
    "MKL_NUM_THREADS",
    "NUMEXPR_NUM_THREADS",
    "OMP_NUM_THREADS",
    "OPENBLAS_NUM_THREADS",
}
PARENTED = {"parallel": {"width"}}
COLUMNS = {"record_content_sha256"}
PRIVATE_FULL = ("_signalJourney.json", "_ica.json", "_recordings.tsv", "_dataquality.json")
PASSES = 8


def dump(value: object) -> str:
    return json.dumps(value, sort_keys=True, indent=2, ensure_ascii=False, allow_nan=False) + "\n"


def strip(value: object, parent: str | None = None) -> object:
    if isinstance(value, dict):
        local = PARENTED.get(parent, set()) if parent is not None else set()
        out = {k: strip(v, k) for k, v in value.items() if k not in KEYS and k not in local}
        return drop_table_columns(out)
    if isinstance(value, list):
        return [strip(v) for v in value]
    return value


def drop_table_columns(value: dict) -> dict:
    """The listed columns leave a ``{name}_table`` member's ``columns`` and the sibling ``{name}`` rows."""
    for key in list(value):
        table = value[key]
        if not key.endswith("_table") or not isinstance(table, dict):
            continue
        columns = table.get("columns")
        if not isinstance(columns, list):
            continue
        drop = {i for i, name in enumerate(columns) if name in COLUMNS}
        if not drop:
            continue
        table["columns"] = [c for i, c in enumerate(columns) if i not in drop]
        rows = value.get(key[: -len("_table")])
        if isinstance(rows, list):
            for n, row in enumerate(rows):
                assert len(row) == len(columns)
                rows[n] = [c for i, c in enumerate(row) if i not in drop]
    return value


def rewrite(value: object, table: dict[str, tuple[str, int]]) -> object:
    def swap(text: object) -> tuple[object, int | None]:
        if not isinstance(text, str):
            return text, None
        prefix = "sha256:" if text.startswith("sha256:") else ""
        found = table.get(text[len(prefix) :])
        return (text, None) if found is None else (prefix + found[0], found[1])

    if isinstance(value, list):
        return [swap(v)[0] if swap(v)[1] is not None else rewrite(v, table) for v in value]
    if isinstance(value, dict):
        out: dict[str, object] = {}
        sizes: set[int] = set()
        for k, v in value.items():
            new, size = swap(v)
            if size is not None:
                sizes.add(size)
                out[k] = new
            else:
                out[k] = rewrite(v, table)
        if sizes:
            assert len(sizes) == 1
            for k in ("size", "bytes"):
                if k in out:
                    out[k] = next(iter(sizes))
        return out
    return value


def redact_tsv(text: str) -> str:
    lines = text.split("\n")
    assert lines[-1] == ""
    header = lines[0].split("\t")
    kept = [i for i, name in enumerate(header) if name not in COLUMNS]
    return "\n".join("\t".join(line.split("\t")[i] for i in kept) for line in lines[:-1]) + "\n"


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def main() -> int:
    for product in PRODUCTS:
        root = HERE / product
        files = {
            str(f.relative_to(root)): f.read_bytes() for f in sorted(root.rglob("*")) if f.is_file()
        }
        private = {p for p in files if p.endswith(PRIVATE_FULL)}
        values: dict[str, object] = {}
        base: dict[str, bytes] = {}
        for path, data in files.items():
            if path not in private:
                base[path] = data
            elif path.endswith(".json"):
                value = json.loads(data)
                assert dump(value).encode() == data, f"{path} does not round-trip"
                values[path] = strip(value)
                base[path] = dump(values[path]).encode()
            else:
                base[path] = redact_tsv(data.decode()).encode()
        current = dict(base)
        for _ in range(PASSES):
            table = {
                sha(files[p]): (sha(current[p]), len(current[p]))
                for p in files
                if current[p] != files[p]
            }
            following = dict(base)
            for path, value in values.items():
                following[path] = dump(rewrite(value, table)).encode()
            if following == current:
                break
            current = following
        else:
            raise SystemExit("the references did not settle")
        for path in sorted(private):
            out = HERE / "public" / product / path
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_bytes(current[path])
            print(product, path, len(files[path]), len(current[path]))
    return 0


if __name__ == "__main__":
    sys.exit(main())
