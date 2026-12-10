# FIF fixtures (card R1)

These files test the FIF reader (`shared/readers/fif.ts`, `test/readers-fif.test.ts`).
Each has beside it what MNE-Python reads from it, the way biosigio reads FIF, `<file>.oracle.json`, printed by:

```sh
uv run --no-project --with 'biosigio==1.2.14' --with 'mne==1.13.2' \
  python scripts/dev/fif-oracle.py test/fixtures/fif/<file> > test/fixtures/fif/<file>.oracle.json
```

CI does not run Python; the tests read the committed JSON.
The files are committed as plain git blobs, not git-annex pointers (`git -c annex.largefiles=nothing add`).

## Real files

Each is from OpenNeuro's public bucket (anonymous HTTPS), under the dataset's own license, read from its `dataset_description.json`.

| File | Bytes | Source | License | What it is |
|---|---|---|---|---|
| `sub-01_task-audiovisual_run-01_meg.fif` | 3,474,536 | [ds000248](https://openneuro.org/datasets/ds000248) `sub-01/meg/sub-01_task-audiovisual_run-01_meg.fif` (128,461,384 bytes), the MNE-Python sample data | CC0 | Raw Neuromag recording, anonymized by MNE-Python; four HPI epochs (`FIFF_EPOCH`, 734,412 bytes each) inside the measurement info; no subject block. Cut after its first data buffer |
| `sub-A0523_ses-02_task-lexicaldecision_split-02_meg.fif` | 2,218,076 | [ds005241](https://openneuro.org/datasets/ds005241) `sub-A0523/ses-02/meg/sub-A0523_ses-02_task-lexicaldecision_split-02_meg.fif` (18,666,220 bytes) | CC0 | The second part of a split raw recording (KIT system converted by MNE-Python), with its `FIFFB_REF` block naming the other part; no subject block. Cut after its first data buffer; split-01 is not committed (a missing part is not a finding) |
| `sub-003_ses-01_task-AversiveLearningReplay_proc-ICA.fif.gz` | 590,042 | [ds003682](https://openneuro.org/datasets/ds003682) `derivatives/preprocessing/sub-003/ICA/sub-003_ses-01_task-AversiveLearningReplay_proc-ICA.fif.gz`, whole | CC0 | An MNE-Python ICA solution, gzip-compressed, with its measurement info and a subject block holding `his_id` only; its gzip header carries `FNAME` |

### How the two raw files were cut

Only the first 4 MiB of each was downloaded (an HTTP range request).
The cut keeps every byte from the start of the file through the end of the first `FIFF_DATA_BUFFER` outside the measurement info, unchanged, with two edits that FIF's own rules call for:

1. The data of the `FIFF_DIR_POINTER` tag (the second tag, bytes 52 to 55) is set to -1, "no directory": the file's tag directory sat at its end and is not kept, and MNE-Python then reads the tags in order.
2. A `FIFF_BLOCK_END` tag (kind 105, type 3, size 4, next 0) is appended for each block still open at the cut, innermost first: `FIFFB_RAW_DATA` (102), then `FIFFB_MEAS` (100).

Every tag of both files follows the one before it (`next` 0), so nothing else points into the bytes cut away.
MNE-Python 1.13.2 reads both cut files as raw recordings (600 and 1,000 samples).

## Edited copies

Every value written is made up (`Quillfeather Ann Marlow`, born 1987-06-14, `qmarlow@example.org`, `/Users/qmarlow/...`, `/home/qmarlow/...`, `tel +1 555 010 7788`); no real person is named.

| File | Bytes | Edit |
|---|---|---|
| `sub-A0523_edited_meg.fif` | 162,041 | The measurement info of the split file above, read by `mne.io.read_info`, given a subject block (`id` 7, `his_id` `Marlow87`, first name `Quillfeather`, middle name `Ann`, last name `Marlow`, birthday 1987-06-14, sex 2, hand 1, weight 61.5, height 1.68) and a description holding a made-up email address and home-directory path, written by MNE-Python's `write_info` (a FIF file of the measurement info alone, with no tag directory). Then a subject comment (`FIFF_SUBJ_COMMENT`, 409, a string, which MNE-Python does not write) holding a made-up phone number was inserted by hand as the last tag of the subject block |
| `sub-A0523_edited-anonymized_meg.fif` | 161,997 | The same measurement info before the comment was inserted, passed through MNE-Python's own `anonymize_info` (defaults) and written by `write_info`. MNE-Python sets the names, experimenter and project name to `mne_anonymize` and `his_id` to `0`, moves the measurement date to 2000-01-01 and SHIFTS the birthday by the same amount (to 1964-01-08) rather than removing it |
| `sub-003_edited-gzip-header_proc-ICA.fif.gz` | 586,830 | The real ICA file's FIF bytes (inflated, unchanged), wrapped again in one gzip member (RFC 1952: flags `FNAME` and `FCOMMENT`, MTIME 0, OS 3, raw deflate at level 9, then CRC-32 and size) whose `FNAME` is a made-up home-directory path and whose `FCOMMENT` holds a made-up email address |

The edited copy fires `fif-subject-name` (three fields), `fif-subject-id`, `fif-birthday`, `fif-freetext` (the description and the comment) and `fif-meas-date`.
The anonymized copy fires nothing: its shifted birthday is still a full date, but a file with MNE-Python's anonymize marks does not fire `fif-birthday` (the owner's ruling of 2026-12-03).
The edited gzip file fires `fif-freetext` for `FNAME` and `FCOMMENT`.

### Split edited copies (card F1)

`sub-A0523_task-edited_split-01_meg.fif` (167,360 bytes) and `sub-A0523_task-edited_split-02_meg.fif` (167,408 bytes) are a split raw recording made by MNE-Python 1.13.2 from the real split part above: its first 16 channels, all 1,000 samples, given a made-up subject block (`id` 7, `his_id` `Marlowee`, first name `Quillfeather`, middle name `Ann`, last name `Marlow`, birthday 1987-06-14, sex 2, hand 1) and saved with `split_naming="bids"`, `buffer_size_sec=0.1` and a split size of 1,216,710 bytes, so each part carries its own measurement info and subject block:

```python
raw = mne.io.read_raw_fif("sub-A0523_ses-02_task-lexicaldecision_split-02_meg.fif", preload=True)
raw.pick(raw.ch_names[:16])
raw.info["subject_info"] = dict(id=7, his_id="Marlowee", last_name="Marlow", first_name="Quillfeather",
    middle_name="Ann", birthday=datetime.date(1987, 6, 14), sex=2, hand=1)
raw.save("sub-A0523_task-edited_meg.fif", split_size=1048576 + 135054 + 6416 * 5 + 2000,
    split_naming="bids", buffer_size_sec=0.1)
```

They fire `fif-subject-name` (three fields), `fif-subject-id` (identifier: `his_id` reads as a name), `fif-birthday` and `fif-meas-date`.

## What MNE-Python reads from the patched files (card F1)

`scrub/<file>.original.json` and `scrub/<file>.patched.json` are the oracle's output with `--data-checksum` (the file's SHA-256, its data tags' bytes and its decoded samples), for `sub-A0523_edited_meg.fif` and both split parts, before and after the FIF header scrub (`shared/scrub/fif-patch.ts`) patched them at `sub-A0523/meg/<file>`.
The patched files are not committed: `test/fif-patch.test.ts` makes them again and checks their SHA-256 against `file_sha256`.
To make them, write each patched file under its own name into one directory (both split parts together, so MNE-Python follows the split) and run:

```sh
uv run --no-project --with 'biosigio==1.2.14' --with 'mne==1.13.2' \
  python scripts/dev/fif-oracle.py --data-checksum <dir>/<file> > test/fixtures/fif/scrub/<file>.patched.json
```

## What MNE-Python reads after the January date patch

`dates/sub-01_task-audiovisual_run-01_meg.fif.original.json` and its `.january.json` companion are the oracle's `--data-checksum` output for the original raw fixture and the bytes from `planFifPatch` in `"dates"` mode.
To reproduce, apply the plan's date ranges with `applyPatchRanges`, write the result under the same filename in a scratch directory and run the oracle command above with `--data-checksum` on both files.
`test/fif-patch.test.ts` checks both file hashes, the patched measurement timestamp, and matching data tag and decoded sample hashes.

## SHA-256

Regenerating the edited copies is not byte-stable across library versions; update these with the files.

- `sub-01_task-audiovisual_run-01_meg.fif`: `9083ac9e44e21354ff0982df4a703b96140ad7283a6875f05f9025eec1cd2014`
- `sub-A0523_ses-02_task-lexicaldecision_split-02_meg.fif`: `766dbfe8f44994beaacf889fec2318d50fb7e35fcd087127ca8b6eb939d07e53`
- `sub-003_ses-01_task-AversiveLearningReplay_proc-ICA.fif.gz`: `9306a89a1ac91a21eabd27ee61474583accdaa6a95a1058a6c0de38854710953`
- `sub-A0523_edited_meg.fif`: `bf3f96ea8854257a606a795631ae5b5fae874a21ccd2e1c3da0f45a920961de4`
- `sub-A0523_edited-anonymized_meg.fif`: `0715ea90e1459d1ec3dffe2ebf95ca99a1aa295aa7980f639b7c989d774cf5d2`
- `sub-003_edited-gzip-header_proc-ICA.fif.gz`: `b5202bf0e40ca6fd56eb06adf1cea1bc6fa3ad2adaadd9f43620e235ed7c4149`
- `sub-A0523_task-edited_split-01_meg.fif`: `7090d0a7e52ec3d33f3bf011a7824a593a9e73078bdc9f09d58c0c4fc1023911`
- `sub-A0523_task-edited_split-02_meg.fif`: `19c14abd57821cdd9a046a2976cb6e4fa40c00273cc54de01a65d98b3dc95100`

## Oracle notes

- Names written outside ISO 8859-1 are numeric character references (`&#29579;`) in the file and in the oracle; MNE-Python decodes them only beside a six-digit one. The reader keeps them so for the oracle comparison, and its rules read them decoded; `test/readers-fif.test.ts` builds those files tag by tag, as it does the walk's error paths.
- MNE-Python does not read a subject comment (`FIFF_SUBJ_COMMENT`), so the oracle has none; the tests check the reader's comment against the value inserted above.
- `meas_date` is MNE-Python's, which falls back to the measurement id's time when a file has no `FIFF_MEAS_DATE` tag; every fixture has the tag.
- `data_tags` lists every data tag of a plain file (the HPI epochs inside the measurement info, and the data buffer kept by the cut), from MNE-Python's tag directory; the tests assert that the reader never reads inside one.
- The ICA files are not raw recordings, so they are read by `mne.io.read_info` (the oracle's `via`); the others by biosigio's MEG importer path.
