# NIfTI fixtures (card R2)

These files test the NIfTI reader (`shared/readers/nifti.ts`, `test/readers-nifti.test.ts`).
Each has beside it what nibabel reads of its header and extensions, `<file>.oracle.json`, printed by:

```sh
uv run --no-project --with 'nibabel==5.5.0' python -I scripts/dev/nifti-oracle.py test/fixtures/nifti/<file> > test/fixtures/nifti/<file>.oracle.json
```

CI does not run Python; the tests read the committed JSON.
The files are committed as plain git blobs, not git-annex pointers (`git -c annex.largefiles=nothing add`).
No file holds an image of a head: the reader never reads the image, and faces are issue #2720.

## Real files

| File | Bytes | Source | License | What it is |
|---|---|---|---|---|
| `example4d.nii.gz` | 346,451 | nibabel 5.5.0 (PyPI wheel) `nibabel/tests/data/example4d.nii.gz`, unchanged | MIT (nibabel's `COPYING`) | NIfTI-1, little-endian, gzip without `FNAME`; two comment extensions (code 6); a 4D image of 128 x 96 x 24 x 2 voxels with no face |
| `example_nifti2.nii.gz` | 21,160 | nibabel 5.5.0 `nibabel/tests/data/example_nifti2.nii.gz`, unchanged | MIT | NIfTI-2, little-endian, gzip with `FNAME`; two comment extensions; a `descrip` with a NUL inside it |
| `row_major.dconn.nii` | 1,888 | nibabel 5.5.0 `nibabel/tests/data/row_major.dconn.nii`, unchanged | MIT | NIfTI-2 (CIFTI-2), uncompressed; one CIFTI extension (code 32), which no rule reads; 400 bytes of data after `vox_offset` (1,488) |
| `anatomical-header.nii` | 352 | nibabel 5.5.0 `nibabel/tests/data/anatomical.nii` (68,002 bytes, SHA-256 `1c089f37b6597a38bb4157a1e1b3f7f13f1bc9d4e7a8cfdfaf91d85cd8f66594`), cut at its `vox_offset` (352) | MIT | NIfTI-1, big-endian: the header and the empty extension flag, no image |
| `ds008462-T1w-header.nii.gz` | 1,595 | OpenNeuro [ds008462](https://openneuro.org/datasets/ds008462) `sub-p00ac/ses-1/anat/sub-p00ac_ses-1_T1w.nii.gz` (8,350,740 bytes, anonymous S3): its inflated first 8,224 bytes (`vox_offset`), gzipped again (one member, `FNAME` `sub-p00ac_ses-1_T1w.nii`, MTIME 0, deflate level 9) | CC0 (the dataset's `dataset_description.json`) | NIfTI-1, little-endian, with a 7,872-byte AFNI extension (code 4: the defacing history and AFNI attributes); no image |

The cut files are cut by the format's own rule: a NIfTI file's header and extensions end at `vox_offset`, and nothing before it changes.

## Edited copies

Built with nibabel 5.5.0 and numpy from `anatomical-header.nii`'s header text fields: a new NIfTI-1 single file (`n+1`) with the extensions listed and a 2 x 2 x 2 `uint8` image of zeros, written by `Nifti1Image.to_file_map`.
A DICOM extension's data is explicit-VR little-endian elements written by hand (tag, two-letter VR, 2-byte length, value padded to even length with a space).
Every value written is made up (`Marlow^Quentin`, `/home/qmarlow/...`, `q.marlow@example.org`); no real person is named.

| File | Bytes | Edit |
|---|---|---|
| `dicom-anonymized.nii` | 440 | One DICOM extension (code 2): StudyDate `20000101`, PatientName `Anonymous`, PatientID `sub-01`, PatientBirthDate `19800101`. Names nobody under `sub-01`'s path |
| `dicom-edited.nii` | 472 | One DICOM extension: AcquisitionDate `20190312`, OperatorsName `Okafor^Bea` (not scanned), PatientName `Marlow^Quentin`, PatientID `MRN4471902`, PatientBirthDate `19820417` |
| `dicom-edited-be.nii` | 472 | `dicom-edited.nii` written with a big-endian header (`Nifti1Header(endianness=">")`); the extension heads are big-endian, the DICOM data stays little-endian |
| `freetext-edited.nii.gz` | 197 | `descrip` `/home/qmarlow/scans/run1`; one comment extension (code 6) holding `contact q.marlow@example.org for the protocol`; gzipped by hand (RFC 1952: `FNAME` `/Users/qmarlow/Desktop/t1.nii`, `FCOMMENT` `sent by q.marlow@example.org`, MTIME 0) |

SHA-256:

- `example4d.nii.gz`: `42097dfbab9d2a036b41ae5c97a359591cf2cf5c3f8dc6ca6455c0b8a7f22696`
- `example_nifti2.nii.gz`: `a53e59e70eb0d8275a4fe347422a89551aee92d0eb1137a3444b1932a28c3fe2`
- `row_major.dconn.nii`: `4447cf7162bbad58a6dbe894a52f9f470c2bed4149b214f2b38c75f4f08feb6d`
- `anatomical-header.nii`: `7f5d46c0ddea2d79822306ef800428d2e29cb4bd473867e124e28201932663d1`
- `ds008462-T1w-header.nii.gz`: `fc6b14af0e1c095c76d747a3298e51c0498bfd726f4d2055a8c5fc3611ae6a43`
- `dicom-anonymized.nii`: `62b979bac55ea50519eea57ff71a60d705aac53ecbbd4b09d46ae474369aee4b`
- `dicom-edited.nii`: `57803abf2ec4d05c1e9fe647dd13dfa28ce11803c84718ded9b4995ad96bf1c6`
- `dicom-edited-be.nii`: `e390c3374540de6d7493ca28a8122d05cab3844db5e4e63073362bcdb645e2ec`
- `freetext-edited.nii.gz`: `8e1f43ddd1bd8fc826b0f8838b3adec7193f1c2419f7abdd9c098ff09a535d49`

No real public NIfTI file with a DICOM extension was found, so the DICOM fixtures are edited copies.
Of 1,538 headers sampled from the 80 in-scope OpenNeuro datasets that hold NIfTI files (2026-12-03, up to 25 per dataset), and of every uncompressed `.nii` in them (1,456), the extensions carry codes 4 (AFNI, 44 files), 6 (comment, 6 files) and 14 (FreeSurfer, 25 files) only.
