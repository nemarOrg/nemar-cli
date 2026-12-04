"""The NIfTI reader's oracle (card R2): what nibabel reads of a file's header and extensions.

    uv run --no-project --with 'nibabel==5.5.0' --with 'pydicom==3.0.1' python -I scripts/dev/nifti-oracle.py <file> > <file>.oracle.json

Prints sorted JSON, read by nibabel's header class (`Nifti1Header` or `Nifti2Header`): the format (nifti1 or nifti2), the byte order, vox_offset, the header text
fields (descrip, aux_file, intent_name, and for NIfTI-1 db_name and data_type) as Latin-1 with
trailing NULs dropped, the extensions (code and size on disk) and, for a gzip file, its member
header's FNAME and FCOMMENT. `test/readers-nifti.test.ts` compares `readNiftiHeader` against the
committed output (`test/fixtures/nifti/*.oracle.json`). nibabel reads the gzip member through
Python's gzip module, which does not expose FNAME or FCOMMENT, so those two are parsed here from
RFC 1952 directly. Dev-only; the screen never imports nibabel (rule of 2026-11-25).
"""

import io
import json
import struct
import sys
import warnings

import nibabel as nib
from nibabel.openers import ImageOpener


class Recorder:
    """A file object that keeps every 8-byte read nibabel makes: the extension heads."""

    def __init__(self, f):
        self.f = f
        self.heads = []

    def read(self, n=-1):
        data = self.f.read(n)
        if n == 8:
            self.heads.append(data)
        return data

    def seek(self, *args):
        return self.f.seek(*args)

    def tell(self):
        return self.f.tell()

    def esizes(self, endianness):
        order = "little" if endianness == "<" else "big"
        return [int.from_bytes(h[:4], order, signed=True) for h in self.heads]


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


# Transfer syntaxes whose dataset is deflated: only the file meta is read. Explicit VR Big
# Endian is read big-endian; every other UID (the compressed pixel encodings too) is explicit VR
# little endian with encapsulated pixel data (PS3.5 A.4).
DEFLATED = {"1.2.840.10008.1.2.1.99", "1.2.840.10008.1.2.4.95", "1.2.840.10008.1.2.8.1"}


def read_clean(data, implicit, little, read_dataset, known):
    """The dataset pydicom reads, or None when it warns, fails, or names a tag it does not know."""
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error")
            ds = read_dataset(io.BytesIO(data), implicit, little)
            tags = [e.tag for e in ds.iterall()]
    except (
        Warning,
        ValueError,
        KeyError,
        EOFError,
        OSError,
        NotImplementedError,
        struct.error,
    ):
        return None
    return ds if tags and all(known(t) for t in tags) else None


def dicom_tags(data):
    """pydicom's tags of a DICOM extension, file meta and nested elements included, sequences not.

    A Part 10 stream is read by dcmread. Otherwise a leading group 0002 is read as file meta
    (explicit VR little endian) and the dataset in the order its Transfer Syntax names (none for a
    deflated one, big-endian for Explicit VR Big Endian, little-endian otherwise); with no
    transfer syntax, explicit VR little endian, implicit VR little endian and explicit VR big
    endian are tried in turn, and the first that pydicom reads without a warning, every tag in its
    data dictionary, is taken. Trailing NUL padding (an extension's 16-byte alignment) is dropped first.
    """
    import pydicom
    from pydicom.datadict import dictionary_has_tag
    from pydicom.filereader import read_dataset

    data = data.rstrip(b"\x00")
    elements = []
    if data[128:132] == b"DICM":
        ds = pydicom.dcmread(io.BytesIO(data), force=True)
        sets = [ds.file_meta, ds]
    else:
        fp = io.BytesIO(data)
        meta = None
        if data[:2] == b"\x02\x00":
            meta = read_dataset(
                fp, False, True, stop_when=lambda tag, vr, length: tag.group != 2
            )
        rest = data[fp.tell() :]
        uid = str(meta.get("TransferSyntaxUID", "")) if meta is not None else ""
        if uid == "":
            orders = [(False, True), (True, True), (False, False)]
        elif uid in DEFLATED:
            orders = []
        else:
            orders = {
                "1.2.840.10008.1.2": [(True, True)],
                "1.2.840.10008.1.2.2": [(False, False)],
            }.get(uid, [(False, True)])
        ds = next(
            (
                d
                for o in orders
                if (d := read_clean(rest, *o, read_dataset, dictionary_has_tag))
            ),
            None,
        )
        sets = [s for s in (meta, ds) if s is not None]
    for dataset in sets:
        for elem in dataset.iterall():
            # The reader's walk stops at pixel data (7FE0,0010).
            if elem.VR != "SQ" and elem.tag < 0x7FE00010:
                elements.append(f"{elem.tag.group:04X},{elem.tag.element:04X}")
    return elements


def main(path):
    # The header class's own reader, not nib.load: an image's header is a copy whose vox_offset
    # nibabel resets, and a CIFTI-2 file loads as a Cifti2Image. sizeof_hdr picks the class.
    with ImageOpener(path) as raw:
        sizeof = raw.read(4)
        raw.seek(0)
        two = 540 in (int.from_bytes(sizeof, "little"), int.from_bytes(sizeof, "big"))
        f = Recorder(raw)
        hdr = (nib.Nifti2Header if two else nib.Nifti1Header).from_fileobj(f)
    names = ["descrip", "aux_file", "intent_name"] + (
        [] if two else ["db_name", "data_type"]
    )
    out = {
        "format": "nifti2" if two else "nifti1",
        "endian": "little" if hdr.endianness == "<" else "big",
        "vox_offset": float(hdr["vox_offset"]),
        "fields": {n: bytes(hdr[n].item()).decode("latin-1") for n in names},
        # Each extension's esize as nibabel read it: nibabel keeps only the content with its
        # trailing NULs dropped, and for a DICOM extension get_sizeondisk() re-encodes it through
        # pydicom, so neither gives the size stored in the file.
        "extensions": [
            {"code": int(e.get_code()), "size": size}
            for e, size in zip(hdr.extensions, f.esizes(hdr.endianness), strict=True)
        ],
    }
    # The extension's bytes as stored (`_raw`, nibabel 5.5): with pydicom installed nibabel parses
    # a DICOM extension itself, in the header's byte order, which need not be the data's.
    dicom = [dicom_tags(e._raw) for e in hdr.extensions if e.get_code() == 2]
    if dicom:
        out["dicom"] = dicom
    gz = gzip_fields(path)
    if gz:
        out["gzip"] = gz
    print(json.dumps(out, sort_keys=True, indent=1))


if __name__ == "__main__":
    main(sys.argv[1])
