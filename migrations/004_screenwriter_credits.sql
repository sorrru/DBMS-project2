BEGIN;

ALTER TABLE work_credits
    DROP CONSTRAINT IF EXISTS work_credits_role_check,
    DROP CONSTRAINT IF EXISTS work_credits_supported_role,
    ADD CONSTRAINT work_credits_supported_role
        CHECK (role IN ('director', 'actor', 'screenwriter'));

COMMIT;
