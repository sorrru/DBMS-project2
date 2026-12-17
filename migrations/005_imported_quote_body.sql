BEGIN;

-- Imported text may predate the current short-comment length limit.
ALTER TABLE imported_quotes
    DROP CONSTRAINT IF EXISTS imported_quotes_body_check,
    ADD CONSTRAINT imported_quotes_body_nonblank CHECK (btrim(body) <> '');

COMMIT;
