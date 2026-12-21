BEGIN;

CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE users (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    username text NOT NULL UNIQUE CHECK (username ~ '^[a-z0-9_]{3,32}$'),
    password_hash text NOT NULL,
    nickname text NOT NULL CHECK (char_length(btrim(nickname)) BETWEEN 1 AND 60),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
    token_hash text PRIMARY KEY,
    user_id integer NOT NULL REFERENCES users ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_user_idx ON sessions (user_id);
CREATE INDEX sessions_expiry_idx ON sessions (expires_at);

CREATE TABLE works (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    title text NOT NULL CHECK (btrim(title) <> ''),
    release_year integer NOT NULL CHECK (release_year BETWEEN 1800 AND 2200),
    synopsis text NOT NULL CHECK (btrim(synopsis) <> '')
);
CREATE INDEX works_title_trgm_idx ON works USING gin (title gin_trgm_ops);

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
    role text NOT NULL CONSTRAINT work_credits_supported_role
      CHECK (role IN ('director', 'actor', 'screenwriter')),
    PRIMARY KEY (work_id, person_id, role)
);
CREATE INDEX work_credits_work_role_idx ON work_credits (work_id, role, person_id);
CREATE INDEX work_credits_person_idx ON work_credits (person_id, work_id);

CREATE TABLE tags (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name text NOT NULL UNIQUE CHECK (btrim(name) <> '')
);

CREATE TABLE work_tags (
    work_id integer NOT NULL REFERENCES works ON DELETE CASCADE,
    tag_id integer NOT NULL REFERENCES tags ON DELETE RESTRICT,
    PRIMARY KEY (work_id, tag_id)
);
CREATE INDEX work_tags_tag_idx ON work_tags (tag_id, work_id);

CREATE TABLE work_statuses (
    user_id integer NOT NULL REFERENCES users ON DELETE CASCADE,
    work_id integer NOT NULL REFERENCES works ON DELETE CASCADE,
    status text NOT NULL CHECK (status IN ('want', 'watching', 'watched')),
    PRIMARY KEY (user_id, work_id)
);
CREATE INDEX work_statuses_work_idx ON work_statuses (work_id);

CREATE TABLE ratings (
    user_id integer NOT NULL REFERENCES users ON DELETE CASCADE,
    work_id integer NOT NULL REFERENCES works ON DELETE CASCADE,
    stars smallint NOT NULL CHECK (stars BETWEEN 1 AND 5),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, work_id)
);
CREATE INDEX ratings_work_idx ON ratings (work_id, stars);
CREATE INDEX ratings_feed_idx ON ratings (user_id, created_at DESC);

CREATE TABLE reviews (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id integer NOT NULL REFERENCES users ON DELETE CASCADE,
    work_id integer NOT NULL REFERENCES works ON DELETE CASCADE,
    body text NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 500),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reviews_work_idx ON reviews (work_id, created_at DESC, id DESC);
CREATE INDEX reviews_feed_idx ON reviews (user_id, created_at DESC, id DESC);

CREATE TABLE review_likes (
    review_id integer NOT NULL REFERENCES reviews ON DELETE CASCADE,
    user_id integer NOT NULL REFERENCES users ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (review_id, user_id)
);
CREATE INDEX review_likes_user_idx ON review_likes (user_id);

CREATE TABLE imported_quotes (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    work_id integer NOT NULL REFERENCES works ON DELETE CASCADE,
    body text NOT NULL CONSTRAINT imported_quotes_body_nonblank CHECK (btrim(body) <> ''),
    stars smallint CHECK (stars IS NULL OR (source_kind = 'short_comment' AND stars BETWEEN 1 AND 5)),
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

ALTER TABLE watch_logs
    ADD COLUMN stars smallint CHECK (stars BETWEEN 1 AND 5),
    ADD CONSTRAINT watch_logs_owner_work_key UNIQUE (id, user_id, work_id),
    ADD CONSTRAINT watch_logs_rating_key UNIQUE (id, user_id, work_id, stars);

ALTER TABLE ratings
    ADD COLUMN watch_log_id integer,
    ADD CONSTRAINT ratings_watch_stars_fk
        FOREIGN KEY (watch_log_id, user_id, work_id, stars)
        REFERENCES watch_logs (id, user_id, work_id, stars) ON DELETE CASCADE
        DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE reviews
    ADD COLUMN watch_log_id integer UNIQUE,
    ADD CONSTRAINT reviews_watch_log_fk FOREIGN KEY (watch_log_id, user_id, work_id)
        REFERENCES watch_logs (id, user_id, work_id) ON DELETE CASCADE;

CREATE TABLE follows (
    follower_id integer NOT NULL REFERENCES users ON DELETE CASCADE,
    followed_id integer NOT NULL REFERENCES users ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (follower_id, followed_id),
    CHECK (follower_id <> followed_id)
);
CREATE INDEX follows_reverse_idx ON follows (followed_id, follower_id);

CREATE TABLE collections (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    owner_id integer NOT NULL REFERENCES users ON DELETE CASCADE,
    name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 100),
    description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 500),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX collections_owner_idx ON collections (owner_id, created_at DESC);

CREATE TABLE collection_works (
    collection_id integer NOT NULL REFERENCES collections ON DELETE CASCADE,
    work_id integer NOT NULL REFERENCES works ON DELETE CASCADE,
    recommendation text NOT NULL DEFAULT '' CHECK (char_length(recommendation) <= 500),
    added_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (collection_id, work_id)
);
CREATE INDEX collection_works_work_idx ON collection_works (work_id);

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
