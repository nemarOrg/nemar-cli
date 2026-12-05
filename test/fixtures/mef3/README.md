# MEF3 fixtures for the MEF3 reader

These segments test `shared/readers/mef3.ts` (`test/readers-mef3.test.ts`).
Each `.tmet` has the fields pymef printed for it beside it, `<file>.tmet.oracle.json`.
Regenerate an oracle file with:

```sh
uv run --no-project --with 'biosigio[mef3]' python -I scripts/dev/mef3-oracle.py <tmet> > <tmet>.oracle.json
```

The committed oracle files were printed by biosigio 1.2.14 with its `mef3` extra (MNE 1.13.2 and pymef 1.4.8, which wraps the MEF 3.0 reference library).
pymef reads a whole segment, so every `.tmet` keeps its `.tidx` and `.tdat` beside it; the reader itself opens only the `.tmet`.
CI does not run Python; the tests read the committed JSON.

The 21 segment files and 7 oracle files total 281,138 bytes.
They are committed as plain git blobs, not git-annex pointers (`git -c annex.largefiles=nothing add`).

## Real segments

Both are whole segments as OpenNeuro serves them (`https://s3.amazonaws.com/openneuro.org/<dataset>/<path>`), unchanged, downloaded on 2026-12-03.
Each dataset's `dataset_description.json` gives its license as CC0.
The session directory keeps its BIDS name; the subject and session directories above it are dropped.

| Segment | Dataset | Bytes (`.tmet`, `.tidx`, `.tdat`) | What it shows |
|---|---|---|---|
| `sub-c02_ses-Longterm_task-Stimulation_acq-Stim612001_run-72_ieeg.mefd/state_ImplantStimulation.timd/state_ImplantStimulation-000000.segd` | ds004624 (`sub-c02/ses-Longterm/ieeg/`), "Intracranial recordings using BCI2000 and the CorTec BrainInterchange" | 16,384, 1,192, 1,984 | Times stored negative (offset applied) with an offset of 0, so a reader shows the 2024 acquisition date; meflib's "decrypted" mark (-1, -2) left on disk; placeholders `none` and `None` |
| `sub-2_ses-ieeg01_task-ccep_run-12_ieeg.mefd/DigitalInput10.timd/DigitalInput10-000000.segd` | ds004977 (`sub-2/ses-ieeg01/ieeg/`), "CARLA: Adjusted common average referencing for cortico-cortical evoked potential" | 16,384, 22,416, 120,208 | Times shifted to 1 January 1970; placeholders `not_entered`; no encryption; a session name that is not the directory's (a pre-BIDS subject code in a BIDS-like name), which the session-name rule leaves alone |

The smallest segment of each dataset was taken, so no file was cut.
No public encrypted MEF3 exists to commit: the encryption bytes of one `.tmet` per session, over all 640 sessions of the seven public MEF3 datasets on OpenNeuro, are `-1, -2` (ds004624) or `0, 0` (the other six).

SHA-256 of the `.tmet` files:

- ds004624: `0fc2d599d31255b115c9fe337d60ba49072092b50c58e3a3c31b007b3836e0b7`
- ds004977: `06d9003669393407babf7b0478c8fa302fbd9b2313ccb49d876109fb39318f7d`

## Edited copies

Five copies of the ds004624 segment, under `edited/` in a session directory of the real session's name (so the session name the header holds is the directory's own, as in the real file), each with its files renamed to its own segment name (pymef finds the files by the directory's name).
The values are made up.
`scripts/dev/mef3-oracle.py --edit` wrote them; it overwrites fields of the `.tmet` at their MEF 3.0 offsets and leaves the CRCs as they were (pymef does not check them):

```sh
A=test/fixtures/mef3/sub-c02_ses-Longterm_task-Stimulation_acq-Stim612001_run-72_ieeg.mefd/state_ImplantStimulation.timd/state_ImplantStimulation-000000.segd
E=test/fixtures/mef3/edited/sub-c02_ses-Longterm_task-Stimulation_acq-Stim612001_run-72_ieeg.mefd
python3 -I scripts/dev/mef3-oracle.py --edit $A $E/subject.timd/subject-000000.segd subject_name_1=Avery subject_name_2=Marlow "subject_ID=Avery Marlow"
python3 -I scripts/dev/mef3-oracle.py --edit $A $E/freetext.timd/freetext-000000.segd "recording_location=Ward 4, phone +1 555 010 0123" "session_description=copied from /Users/amarlow/mef" "channel_description=ask avery.marlow@example.org"
python3 -I scripts/dev/mef3-oracle.py --edit $A $E/offset.timd/offset-000000.segd recording_time_offset=31536000000000
python3 -I scripts/dev/mef3-oracle.py --edit $A $E/encrypted.timd/encrypted-000000.segd section_3_encryption=2 subject_name_1=Avery
python3 -I scripts/dev/mef3-oracle.py --edit $A $E/utf8.timd/utf8-000000.segd "recording_location=Ward"$'\xff'"4"
# then, in each new segment directory, rename the three files to <name>-000000.<ext>
# (and delete a copied .oracle.json; regenerate it with the oracle)
```

| Segment | Edit | What it tests |
|---|---|---|
| `subject.timd/subject-000000.segd` | `subject_name_1` `Avery`, `subject_name_2` `Marlow`, `subject_ID` `Avery Marlow` | Three `mef3-subject-name` (identifier): both names, and the subject ID read as a name |
| `freetext.timd/freetext-000000.segd` | A phone number in `recording_location`, a home path in `session_description`, an email address in `channel_description` | Three `mef3-freetext` (review) |
| `offset.timd/offset-000000.segd` | `recording_time_offset` set to 365 days | A reader adds the offset back to the negative times: the start date shown, and pymef's, is a year later |
| `encrypted.timd/encrypted-000000.segd` | `section_3_encryption` set to 2 (level 2), a name in `subject_name_1` | Section 3 is not read: `partial` (`encrypted`), no finding; pymef, given no password, prints the section's bytes as text. The only encrypted file here: no public MEF3 is encrypted (above) |
| `utf8.timd/utf8-000000.segd` | `recording_location` is `Ward`, the byte 0xFF (not UTF-8), `4` | The reader and the oracle both decode it as `Ward`, U+FFFD, `4` |
