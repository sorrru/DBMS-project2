BEGIN;

ALTER TABLE watch_logs ADD CONSTRAINT watch_logs_rating_key UNIQUE (id, user_id, work_id, stars);

ALTER TABLE ratings
    DROP CONSTRAINT ratings_watch_log_fk,
    ADD CONSTRAINT ratings_watch_stars_fk
        FOREIGN KEY (watch_log_id, user_id, work_id, stars)
        REFERENCES watch_logs (id, user_id, work_id, stars) ON DELETE CASCADE
        DEFERRABLE INITIALLY DEFERRED;

COMMIT;
