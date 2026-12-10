BEGIN;

LOCK TABLE works, ratings, reviews, review_likes IN ACCESS EXCLUSIVE MODE;

CREATE TABLE work_sources (
    work_id integer PRIMARY KEY REFERENCES works ON DELETE CASCADE,
    source_url text NOT NULL UNIQUE,
    synopsis_origin text NOT NULL CHECK (btrim(synopsis_origin) <> ''),
    source_rating numeric(3,1) NOT NULL CHECK (source_rating BETWEEN 0 AND 10),
    source_rating_count integer NOT NULL CHECK (source_rating_count >= 0),
    collected_on date NOT NULL
);

CREATE TABLE people (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    person_key text NOT NULL UNIQUE CHECK (btrim(person_key) <> ''),
    name text NOT NULL CHECK (btrim(name) <> '')
);

CREATE TABLE work_credits (
    work_id integer NOT NULL REFERENCES works ON DELETE CASCADE,
    person_id integer NOT NULL REFERENCES people ON DELETE RESTRICT,
    role text NOT NULL CHECK (role IN ('director', 'actor')),
    PRIMARY KEY (work_id, person_id, role)
);
CREATE INDEX work_credits_work_role_idx ON work_credits (work_id, role, person_id);
CREATE INDEX work_credits_person_idx ON work_credits (person_id, work_id);

INSERT INTO work_sources
    (work_id, source_url, synopsis_origin, source_rating, source_rating_count, collected_on)
SELECT id, source_url, synopsis_origin, source_rating, source_rating_count, collected_on FROM works;

INSERT INTO people (person_key, name)
SELECT DISTINCT 'credit:' || btrim(credit.name), btrim(credit.name)
FROM works CROSS JOIN LATERAL regexp_split_to_table(works.director, '\s*/\s*') AS credit(name)
WHERE btrim(credit.name) <> '';

INSERT INTO work_credits (work_id, person_id, role)
SELECT DISTINCT works.id, people.id, 'director'
FROM works CROSS JOIN LATERAL regexp_split_to_table(works.director, '\s*/\s*') AS credit(name)
JOIN people ON people.person_key = 'credit:' || btrim(credit.name);

ALTER TABLE works DROP COLUMN source_url, DROP COLUMN director,
    DROP COLUMN synopsis_origin, DROP COLUMN source_rating,
    DROP COLUMN source_rating_count, DROP COLUMN collected_on;

DROP VIEW work_rating_stats;
ALTER TABLE ratings DROP CONSTRAINT ratings_stars_check,
    ALTER COLUMN stars TYPE smallint USING stars::smallint,
    ADD CONSTRAINT ratings_stars_check CHECK (stars BETWEEN 1 AND 5);

CREATE TABLE imported_quotes (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    work_id integer NOT NULL REFERENCES works ON DELETE CASCADE,
    body text NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 500),
    source_key text NOT NULL UNIQUE,
    source_url text NOT NULL,
    source_kind text NOT NULL CHECK (source_kind IN ('short_comment', 'top250_quote')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX imported_quotes_work_idx ON imported_quotes (work_id, created_at DESC, id DESC);

CREATE TABLE imported_quote_likes (
    quote_id integer NOT NULL REFERENCES imported_quotes ON DELETE CASCADE,
    user_id integer NOT NULL REFERENCES users ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (quote_id, user_id)
);
CREATE INDEX imported_quote_likes_user_idx ON imported_quote_likes (user_id);

INSERT INTO imported_quotes
    (id, work_id, body, source_key, source_url, source_kind, created_at, updated_at)
    OVERRIDING SYSTEM VALUE
SELECT id, work_id, body, source_key, source_url, source_kind, created_at, updated_at
FROM reviews WHERE user_id IS NULL;

SELECT setval(pg_get_serial_sequence('imported_quotes', 'id'),
    COALESCE(max(id), 1), max(id) IS NOT NULL) FROM imported_quotes;

INSERT INTO imported_quote_likes (quote_id, user_id, created_at)
SELECT l.review_id, l.user_id, l.created_at
FROM review_likes l JOIN imported_quotes q ON q.id = l.review_id;

DELETE FROM reviews WHERE user_id IS NULL;
ALTER TABLE reviews ALTER COLUMN user_id SET NOT NULL,
    DROP COLUMN source_key, DROP COLUMN source_url, DROP COLUMN source_kind;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM review_likes l JOIN reviews r ON r.id = l.review_id
        WHERE l.user_id = r.user_id
    ) THEN
        RAISE EXCEPTION 'Existing review self-likes must be resolved before migration';
    END IF;
END;
$$;

CREATE FUNCTION reject_review_self_like() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM reviews WHERE id = NEW.review_id AND user_id = NEW.user_id) THEN
        RAISE EXCEPTION 'Cannot like own review' USING ERRCODE = '23514', CONSTRAINT = 'review_likes_no_self_like';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER review_likes_no_self_like
BEFORE INSERT OR UPDATE OF review_id, user_id ON review_likes
FOR EACH ROW EXECUTE FUNCTION reject_review_self_like();

CREATE FUNCTION reject_review_author_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.user_id IS DISTINCT FROM OLD.user_id THEN
        RAISE EXCEPTION 'Cannot change review author' USING ERRCODE = '23514', CONSTRAINT = 'reviews_immutable_author';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER reviews_immutable_author
BEFORE UPDATE OF user_id ON reviews
FOR EACH ROW EXECUTE FUNCTION reject_review_author_change();

CREATE TABLE watch_logs (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id integer NOT NULL REFERENCES users ON DELETE CASCADE,
    work_id integer NOT NULL REFERENCES works ON DELETE CASCADE,
    watched_on date NOT NULL CHECK (watched_on BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
    is_rewatch boolean NOT NULL DEFAULT false
);
CREATE INDEX watch_logs_user_date_idx ON watch_logs (user_id, watched_on DESC, id DESC);
CREATE INDEX watch_logs_work_idx ON watch_logs (work_id);

CREATE VIEW work_rating_stats AS
SELECT w.id AS work_id,
       round(avg(r.stars), 2)::float8 AS average_rating,
       count(r.stars)::integer AS rating_count,
       ARRAY[
           count(*) FILTER (WHERE r.stars = 1),
           count(*) FILTER (WHERE r.stars = 2),
           count(*) FILTER (WHERE r.stars = 3),
           count(*) FILTER (WHERE r.stars = 4),
           count(*) FILTER (WHERE r.stars = 5)
       ]::integer[] AS star_counts,
       avg(r.stars) AS exact_average_rating
FROM works w
LEFT JOIN ratings r ON r.work_id = w.id
GROUP BY w.id;

COMMIT;
