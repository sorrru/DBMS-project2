BEGIN;

ALTER TABLE watch_logs
    ADD COLUMN stars smallint CHECK (stars BETWEEN 1 AND 5),
    ADD CONSTRAINT watch_logs_owner_work_key UNIQUE (id, user_id, work_id);

ALTER TABLE ratings
    ADD COLUMN watch_log_id integer,
    ADD CONSTRAINT ratings_watch_log_fk FOREIGN KEY (watch_log_id, user_id, work_id)
        REFERENCES watch_logs (id, user_id, work_id) ON DELETE CASCADE;

ALTER TABLE reviews
    ADD COLUMN watch_log_id integer UNIQUE,
    ADD CONSTRAINT reviews_watch_log_fk FOREIGN KEY (watch_log_id, user_id, work_id)
        REFERENCES watch_logs (id, user_id, work_id) ON DELETE CASCADE;

COMMIT;
