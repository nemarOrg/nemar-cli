-- Every held OpenNeuro mirror carries one named cause, and the server acknowledges a mirror's
-- unread formats and image or document files (ADR 0153, epic #2713, #2715).
--
--   held_cause                       why the request is held, one word of `HELD_CAUSES`
--                                    (`shared/contract/publish-metrics.ts`); NULL is not decided.
--                                    Written by the server's release (`import-release.ts`) and its
--                                    automatic acknowledgment (`import-auto-ack.ts`). No CHECK: the
--                                    list is closed in code (`isHeldCause` on every read), and a
--                                    word added later must not need a rebuild of this table.
--   held_detail                      the word behind the cause: the refusal, the release outcome,
--                                    or `retry: ...` for a read that failed, which the tick tries
--                                    again.
--   held_at                          when the cause was last stamped; a stamp older than the
--                                    request's screen (`identifier_screen_at`) is not read.
--   held_since                       when the server first held the request (the Worker's clock);
--                                    kept across later causes, so the queue's hours are the
--                                    request's whole wait.
--   identifier_screen_ack_automated  1 when the recorded acknowledgment is the server's own act
--                                    for a mirror (`identifier_screen_ack_by` is then the import's
--                                    administrator account, the release's attribution, ADR
--                                    0152); 0 for a person's.
--
-- A re-screen clears the cause, its detail and its time with the rest of the screen's columns
-- (`RESET_SCREEN_COLUMNS_SQL`); `held_since` stays.
--
-- The flag is read only beside `identifier_screen_ack_at`. The trigger keeps it true to the
-- acknowledgment on record whoever writes the columns: an UPDATE that sets or clears
-- `identifier_screen_ack_at` without itself raising the flag (a person's acknowledgment over the
-- server's, the reset of a re-screen, `RESET_SCREEN_COLUMNS_SQL`) lowers it. The automatic
-- acknowledgment raises it in the same statement that records the acknowledgment, from 0 (it
-- requires no acknowledgment on record, so the flag is 0 then), and the trigger leaves that alone.

ALTER TABLE publication_requests ADD COLUMN held_cause TEXT;
ALTER TABLE publication_requests ADD COLUMN held_detail TEXT;
ALTER TABLE publication_requests ADD COLUMN held_at TEXT;
ALTER TABLE publication_requests ADD COLUMN held_since TEXT;
ALTER TABLE publication_requests ADD COLUMN identifier_screen_ack_automated INTEGER NOT NULL DEFAULT 0
  CHECK (identifier_screen_ack_automated IN (0, 1));

CREATE TRIGGER IF NOT EXISTS publication_requests_ack_automated_follows_ack
AFTER UPDATE OF identifier_screen_ack_at ON publication_requests
WHEN NEW.identifier_screen_ack_automated = 1 AND OLD.identifier_screen_ack_automated = 1
BEGIN
  UPDATE publication_requests SET identifier_screen_ack_automated = 0 WHERE id = NEW.id;
END;
