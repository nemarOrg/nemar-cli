"""The FIF reader's oracle (card R1): what MNE-Python, as biosigio reads FIF, reads from a file.

    uv run --no-project --with 'biosigio==1.2.14' --with 'mne==1.13.2' \
        python scripts/dev/fif-oracle.py test/fixtures/fif/<file> > test/fixtures/fif/<file>.oracle.json

Prints sorted JSON of the subject and measurement fields the TypeScript reader
(`shared/readers/fif.ts`) reads, for `test/readers-fif.test.ts` to compare with:

- a raw recording is read by biosigio's MEG importer path (`MEGImporter._read_raw`, which calls
  `mne.io.read_raw_fif`), and its `raw.info` is printed (`via` says so); any other FIF file (an ICA
  solution, epochs) by `mne.io.read_info`, the same measurement-info parser;
- `data_tags`: the position and size of every data tag (`FIFF_DATA_BUFFER`, `FIFF_DATA_SKIP`,
  `FIFF_EPOCH`, `FIFF_DATA_SKIP_SAMP`) in the file's tag directory, for a plain file; the test
  asserts that the reader never reads inside one;
- `gzip`: the `FNAME` and `FCOMMENT` fields of a `.gz` file's header (RFC 1952), read here by hand
  because Python's `gzip` module does not return them.

With ``--data-checksum`` (card F1, the FIF header scrub) it also prints ``file_sha256``, the SHA-256
of the file's bytes, ``data_tags_sha256``, the SHA-256 of the bytes of every data tag in the tag
directory in file order (a plain file), and ``data_sha256``, the SHA-256 of the samples MNE-Python
reads (``raw.get_data()`` as little-endian float64; a raw recording, following its split parts),
so a test can show that a patched file's data is the original's. Without it the output is as before.

biosigio is the oracle only; the screen never imports it (rule of 2026-11-25). The values printed
come from public fixtures or are made up; CI does not run Python and reads the committed JSON.
"""

from __future__ import annotations

import hashlib
import json
import struct
import sys
from pathlib import Path

import biosigio
import mne
from biosigio.importers.meg import MEGImporter
from mne._fiff.constants import FIFF
from mne._fiff.open import fiff_open
from mne._fiff.tree import dir_tree_find
from mne.utils.numerics import _date_to_julian

DATA_KINDS = {
    FIFF.FIFF_DATA_BUFFER,
    FIFF.FIFF_DATA_SKIP,
    FIFF.FIFF_EPOCH,
    FIFF.FIFF_DATA_SKIP_SAMP,
}


def id_struct(value):
    """An id struct as plain JSON, or None."""
    if value is None:
        return None
    return {
        "machid": [int(x) for x in value["machid"]],
        "secs": int(value["secs"]),
        "usecs": int(value["usecs"]),
        "version": int(value["version"]),
    }


def gzip_text(path: str):
    """The FNAME and FCOMMENT fields of a gzip header, decoded as ISO 8859-1."""
    with open(path, "rb") as f:
        head = f.read(10)
        flags = head[3]
        if flags & 4:  # FEXTRA
            (xlen,) = struct.unpack("<H", f.read(2))
            f.read(xlen)

        def zero_terminated():
            out = bytearray()
            while (b := f.read(1)) not in (b"", b"\0"):
                out += b
            return out.decode("latin1")

        name = zero_terminated() if flags & 8 else None
        comment = zero_terminated() if flags & 16 else None
    return {"fcomment": comment, "fname": name}


RAW_BLOCKS = (FIFF.FIFFB_RAW_DATA, FIFF.FIFFB_CONTINUOUS_DATA, FIFF.FIFFB_IAS_RAW_DATA)


def info_of(path: str):
    """The file's measurement info, through biosigio's importer path when it is a raw file."""
    fid, tree, _ = fiff_open(Path(path))
    fid.close()
    if any(dir_tree_find(tree, block) for block in RAW_BLOCKS):
        raw, _ = MEGImporter()._read_raw(mne, path)
        return raw.info, "biosigio.MEGImporter"
    # Not a raw recording (an ICA solution, epochs): the measurement-info parser alone.
    return mne.io.read_info(path, verbose="ERROR"), "mne.io.read_info"


def data_checksums(path: str) -> dict:
    """The file's SHA-256, its data tags' bytes' SHA-256, and the decoded samples' SHA-256."""
    blob = Path(path).read_bytes()
    out = {"file_sha256": hashlib.sha256(blob).hexdigest()}
    if not path.endswith(".gz"):
        fid, tree, directory = fiff_open(Path(path))
        fid.close()
        tags = hashlib.sha256()
        for t in sorted(directory, key=lambda t: t.pos):
            if t.kind in DATA_KINDS:
                tags.update(blob[t.pos + 16 : t.pos + 16 + t.size])
        out["data_tags_sha256"] = tags.hexdigest()
        if any(dir_tree_find(tree, block) for block in RAW_BLOCKS):
            raw, _ = MEGImporter()._read_raw(mne, path)
            samples = raw.get_data().astype("<f8").tobytes()
            out["data_sha256"] = hashlib.sha256(samples).hexdigest()
    return out


def main(path: str, checksums: bool = False) -> None:
    info, via = info_of(path)
    meas_date = info["meas_date"]
    stamp = None
    if meas_date is not None:
        secs = int(meas_date.timestamp() // 1)
        stamp = [secs, meas_date.microsecond]
    subject = info.get("subject_info")
    subject_out = None
    if subject is not None:
        subject_out = {}
        for key in (
            "id",
            "his_id",
            "last_name",
            "first_name",
            "middle_name",
            "sex",
            "hand",
        ):
            if subject.get(key) is not None:
                subject_out[key] = subject[key]
        for key in ("weight", "height"):
            if subject.get(key) is not None:
                subject_out[key] = float(subject[key])
        if subject.get("birthday") is not None:
            subject_out["birthday"] = subject["birthday"].isoformat()
            subject_out["birthday_julian"] = int(_date_to_julian(subject["birthday"]))
    out = {
        "description": info.get("description"),
        "experimenter": info.get("experimenter"),
        "file_id": id_struct(info.get("file_id")),
        "meas_date": stamp,
        "meas_id": id_struct(info.get("meas_id")),
        "proj_id": info.get("proj_id"),
        "proj_name": info.get("proj_name"),
        "subject_info": subject_out,
        "via": via,
        "versions": {"biosigio": biosigio.__version__, "mne": mne.__version__},
    }
    if path.endswith(".gz"):
        out["gzip"] = gzip_text(path)
    else:
        fid, _tree, directory = fiff_open(Path(path))
        fid.close()
        out["data_tags"] = [
            [int(t.pos), int(t.size)] for t in directory if t.kind in DATA_KINDS
        ]
    if checksums:
        out.update(data_checksums(path))
    print(json.dumps(out, sort_keys=True, indent=1, ensure_ascii=True))


if __name__ == "__main__":
    args = sys.argv[1:]
    flag = "--data-checksum" in args
    main(next(a for a in args if a != "--data-checksum"), flag)
