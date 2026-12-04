"""Reference reading of one MEF3 segment's metadata, for the MEF3 reader's tests (card R3).

    uv run --no-project --with 'biosigio[mef3]' python -I scripts/dev/mef3-oracle.py <tmet>
    python3 -I scripts/dev/mef3-oracle.py --edit <segd> <new segd> <field>=<value> ...

biosigio is the oracle, never a dependency of the screen (rule of 2026-11-25: the screen is pure
TypeScript, with no package-registry code next to the storage credentials). biosigio's MEF3
importer reads sessions through MNE, which delegates every byte to pymef, the wrapper of the
MEF 3.0 reference C library (meflib); its `mef3` extra installs both. MNE keeps only part of
the metadata (`subject_info`, `meas_date`), so this script asks pymef, through biosigio's own
version gate (`require_mne_mef`), for the segment that holds the `.tmet`: the universal header,
section 1 (the encryption levels), and the text fields of sections 2 and 3.

pymef reads a whole segment, so the `.tidx` and `.tdat` must sit beside the `.tmet` (a lone
`.tmet` crashes the C library). Times are printed as pymef gives them, with the recording time
offset removed (meflib's `remove_recording_time_offset`): that is the time a MEF3 reader shows.

It prints one JSON object with sorted keys: the values themselves, because the fixtures it is run
on are public or edited with made-up values. Never run it on a deposit.

`--edit` writes the edited fixtures (`test/fixtures/mef3/README.md`): it copies a segment
directory and overwrites fields of its `.tmet` in place, at their MEF 3.0 offsets, with the
standard library only. A text field is written as UTF-8 (a byte that is not UTF-8 on the command line, as
the shell's `$'\xff'` gives it, is written as that byte) and padded with NULs to its length; a
number in its own width, little-endian. The CRCs are left as they were (pymef does not check them).
"""

import json
import shutil
import struct
import sys
from pathlib import Path

# The fields the reader parses, per part of the file.
UNIVERSAL_HEADER = (
    "file_type_string",
    "mef_version_major",
    "mef_version_minor",
    "byte_order_code",
    "start_time",
    "end_time",
    "channel_name",
    "session_name",
    "anonymized_name",
)
SECTION_1 = ("section_2_encryption", "section_3_encryption")
SECTION_2 = ("channel_description", "session_description", "reference_description")
SECTION_3 = (
    "recording_time_offset",
    "GMT_offset",
    "subject_name_1",
    "subject_name_2",
    "subject_ID",
    "recording_location",
)


def plain(value):
    """A JSON value: bytes as the reader decodes text, numbers as Python numbers.

    Bytes are cut at the first NUL and decoded as UTF-8 with U+FFFD for an invalid sequence, as the
    reader's `TextDecoder` does, so the two agree on a field that is not valid UTF-8.
    """
    if isinstance(value, bytes):
        return value.split(b"\0", 1)[0].decode("utf-8", "replace")
    if hasattr(value, "item"):
        return value.item()
    return value


# Where `--edit` writes a field: (offset, bytes) for text, (offset, struct format) for numbers.
TEXT_FIELDS = {
    "channel_description": (2560, 2048),
    "session_description": (4608, 2048),
    "subject_name_1": (13340, 128),
    "subject_name_2": (13468, 128),
    "subject_ID": (13596, 128),
    "recording_location": (13724, 512),
}
NUMBER_FIELDS = {
    "start_time": (16, "<q"),
    "section_2_encryption": (1024, "<b"),
    "section_3_encryption": (1025, "<b"),
    "recording_time_offset": (13312, "<q"),
}


def edit(source: Path, target: Path, assignments: list[str]) -> None:
    """Copy the segment directory `source` to `target` and set fields of its `.tmet`."""
    if target.exists():
        sys.exit(f"{target} exists")
    shutil.copytree(source, target)
    tmet = next(target.glob("*.tmet"))
    data = bytearray(tmet.read_bytes())
    for assignment in assignments:
        name, _, value = assignment.partition("=")
        if name in TEXT_FIELDS:
            offset, size = TEXT_FIELDS[name]
            # surrogateescape: a byte that is not UTF-8 on the command line is written as that byte.
            encoded = value.encode("utf-8", "surrogateescape")
            if len(encoded) >= size:
                sys.exit(f"{name} is longer than {size - 1} bytes")
            data[offset : offset + size] = encoded.ljust(size, b"\0")
        elif name in NUMBER_FIELDS:
            offset, fmt = NUMBER_FIELDS[name]
            struct.pack_into(fmt, data, offset, int(value))
        else:
            sys.exit(f"--edit does not write {name}")
    tmet.write_bytes(bytes(data))


def read(tmet: Path) -> dict:
    """The reader's fields of the segment that holds `tmet`."""
    from biosigio.importers.mef3 import require_mne_mef

    require_mne_mef()
    from pymef.mef_file import pymef3_file

    segment = tmet.parent
    for ext in (".tidx", ".tdat"):
        if not tmet.with_suffix(ext).exists():
            sys.exit(
                f"pymef reads a whole segment: {tmet.with_suffix(ext).name} is missing"
            )
    md = pymef3_file.read_mef_segment_metadata(
        str(segment), "", copy_metadata_to_dict=False
    )
    # The raw records (numpy structures over meflib's buffers), so text reaches `plain` as bytes
    # and is decoded the reader's way, not by pymef's own decoder.
    header = md["universal_headers"]["metadata"][0]
    out = {name: plain(header[name]) for name in UNIVERSAL_HEADER}
    out.update({name: plain(md["section_1"][0][name]) for name in SECTION_1})
    out.update({name: plain(md["section_2"][0][name]) for name in SECTION_2})
    out.update({name: plain(md["section_3"][0][name]) for name in SECTION_3})
    return out


if __name__ == "__main__":
    if len(sys.argv) >= 4 and sys.argv[1] == "--edit":
        edit(Path(sys.argv[2]), Path(sys.argv[3]), sys.argv[4:])
        sys.exit(0)
    if len(sys.argv) != 2:
        sys.exit(
            "usage: mef3-oracle.py <tmet> | --edit <segd> <new segd> <field>=<value> ..."
        )
    print(
        json.dumps(
            read(Path(sys.argv[1])), indent=2, sort_keys=True, ensure_ascii=False
        )
    )
