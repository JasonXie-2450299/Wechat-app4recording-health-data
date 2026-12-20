PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    subject TEXT UNIQUE NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('patient','doctor')),
    profile BLOB NOT NULL,
    code TEXT UNIQUE,
    verified INTEGER NOT NULL DEFAULT 0,
    qa INTEGER NOT NULL DEFAULT 0,
    consent_version TEXT NOT NULL,
    created TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
    digest TEXT PRIMARY KEY,
    subject TEXT NOT NULL,
    expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS session_subject ON sessions(subject);
CREATE TABLE IF NOT EXISTS links (
    id TEXT PRIMARY KEY,
    patient TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    doctor TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK(status IN ('pending','active')),
    created TEXT NOT NULL,
    consent_version TEXT NOT NULL,
    UNIQUE(patient,doctor)
);
CREATE INDEX IF NOT EXISTS link_doctor ON links(doctor);
CREATE TABLE IF NOT EXISTS questions (
    id TEXT PRIMARY KEY,
    link TEXT NOT NULL REFERENCES links(id) ON DELETE CASCADE,
    question BLOB NOT NULL,
    created TEXT NOT NULL,
    answer BLOB, answered TEXT
);
CREATE INDEX IF NOT EXISTS by_link ON questions(link,created DESC);
CREATE TABLE IF NOT EXISTS records (
    id TEXT PRIMARY KEY,
    patient TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    recorded TEXT NOT NULL,
    payload BLOB NOT NULL,
    photo BLOB
);
CREATE INDEX IF NOT EXISTS patient_time ON records(patient,recorded DESC);
CREATE TABLE IF NOT EXISTS photo_parts (
    patient TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    upload_id TEXT NOT NULL,
    part_index INTEGER NOT NULL CHECK(part_index >= 0 AND part_index < total),
    total INTEGER NOT NULL CHECK(total BETWEEN 1 AND 14),
    size INTEGER NOT NULL CHECK(size BETWEEN 1 AND 393216),
    expires INTEGER NOT NULL,
    payload BLOB NOT NULL,
    PRIMARY KEY(patient,upload_id,part_index)
);
CREATE INDEX IF NOT EXISTS photo_part_expiry ON photo_parts(expires);
CREATE TABLE IF NOT EXISTS audit (
    at TEXT NOT NULL,
    actor TEXT NOT NULL,
    event TEXT NOT NULL,
    target TEXT
);
CREATE TABLE IF NOT EXISTS rate (
    bucket TEXT PRIMARY KEY, until INTEGER NOT NULL, count INTEGER NOT NULL
);
