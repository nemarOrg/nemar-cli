"""The NIfTI reader's oracle (card R2): what nibabel reads of a file's header and extensions.

    uv run --no-project --with 'nibabel==5.5.0' python -I scripts/dev/nifti-oracle.py <file> > <file>.oracle.json

Prints sorted JSON, read by nibabel's header class (`Nifti1Header` or `Nifti2Header`): the format (nifti1 or nifti2), the byte order, vox_offset, the header text
fields (descrip, aux_file, intent_name, and for NIfTI-1 db_name and data_type) as Latin-1 with
trailing NULs dropped, the extensions (code and size on disk) and, for a gzip file, its member
header's FNAME and FCOMMENT. `test/readers-nifti.test.ts` compares `readNiftiHeader` against the
committed output (`test/fixtures/nifti/*.oracle.json`). nibabel reads the gzip member through
Python's gzip module, which does not expose FNAME or FCOMMENT, so those two are parsed here from
RFC 1952 directly. Dev-only; the screen never imports nibabel (rule of 2026-11-25).
"""

import json
import sys

import nibabel as nib
from nibabel.openers import ImageOpener


def gzip_fields(path):
    with open(path, "rb") as f:
        head = f.read(64 * 1024)
    if head[:2] != b"\x1f\x8b":
        return None
    flags = head[3]
    at = 10
    if flags & 0x04:
        at += 2 + int.from_bytes(head[at : at + 2], "little")
    out = {}
    for flag, key in ((0x08, "fname"), (0x10, "fcomment")):
        if flags & flag:
            end = head.index(b"\x00", at)
            out[key] = head[at:end].decode("latin-1")
            at = end + 1
    return out


def main(path):
    # The header class's own reader, not nib.load: an image's header is a copy whose vox_offset
    # nibabel resets, and a CIFTI-2 file loads as a Cifti2Image. sizeof_hdr picks the class.
    with ImageOpener(path) as f:
        sizeof = f.read(4)
        f.seek(0)
        two = 540 in (int.from_bytes(sizeof, "little"), int.from_bytes(sizeof, "big"))
        hdr = (nib.Nifti2Header if two else nib.Nifti1Header).from_fileobj(f)
    names = ["descrip", "aux_file", "intent_name"] + (
        [] if two else ["db_name", "data_type"]
    )
    out = {
        "format": "nifti2" if two else "nifti1",
        "endian": "little" if hdr.endianness == "<" else "big",
        "vox_offset": float(hdr["vox_offset"]),
        "fields": {n: bytes(hdr[n].item()).decode("latin-1") for n in names},
        "extensions": [
            {"code": int(e.get_code()), "size": int(e.get_sizeondisk())}
            for e in hdr.extensions
        ],
    }
    gz = gzip_fields(path)
    if gz:
        out["gzip"] = gz
    print(json.dumps(out, sort_keys=True, indent=1))


if __name__ == "__main__":
    main(sys.argv[1])
