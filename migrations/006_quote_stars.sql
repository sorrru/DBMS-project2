BEGIN;
ALTER TABLE imported_quotes ADD COLUMN stars smallint
    CHECK (stars IS NULL OR (source_kind = 'short_comment' AND stars BETWEEN 1 AND 5));
COMMIT;
