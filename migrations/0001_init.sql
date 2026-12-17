-- Society Cricket Tracker: initial schema (Cloudflare D1 / SQLite)
-- Money is stored in whole paise (INTEGER). Dates are 'YYYY-MM-DD' in IST.
-- Timestamps are ISO-8601 UTC strings. Records are voided, never erased.

-- ---------------------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------------------
CREATE TABLE app_settings (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  updated_by  TEXT
);

CREATE TABLE fee_settings (
  id              TEXT PRIMARY KEY,
  kind            TEXT NOT NULL CHECK (kind IN ('quarter_fee', 'match_fee')),
  amount_paise    INTEGER NOT NULL CHECK (amount_paise >= 0),
  effective_from  TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  created_by      TEXT
);
CREATE INDEX ix_fee_settings_kind ON fee_settings (kind, effective_from);

-- The club's own teams (renameable in Settings).
CREATE TABLE internal_teams (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL UNIQUE,
  sort_order  INTEGER NOT NULL DEFAULT 0
);
INSERT INTO internal_teams (id, name, sort_order) VALUES
  ('brigadiers', 'Brigadiers', 1),
  ('mavericks', 'Mavericks', 2);

-- ---------------------------------------------------------------------------
-- People
-- ---------------------------------------------------------------------------
CREATE TABLE subscribers (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'left')),
  joined_on    TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  version      INTEGER NOT NULL DEFAULT 1,
  voided_at    TEXT,
  voided_by    TEXT,
  void_reason  TEXT
);

CREATE TABLE outside_teams (
  id             TEXT PRIMARY KEY,
  name           TEXT NOT NULL,
  name_key       TEXT NOT NULL,
  contact_name   TEXT,
  contact_phone  TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  version        INTEGER NOT NULL DEFAULT 1,
  voided_at      TEXT,
  voided_by      TEXT,
  void_reason    TEXT
);
CREATE UNIQUE INDEX ux_outside_teams_name ON outside_teams (name_key) WHERE voided_at IS NULL;

CREATE TABLE unsubscribed_players (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  name_key     TEXT NOT NULL,
  phone        TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  version      INTEGER NOT NULL DEFAULT 1,
  voided_at    TEXT,
  voided_by    TEXT,
  void_reason  TEXT
);
-- A phone belongs to one player; only one phone-less player per name.
CREATE UNIQUE INDEX ux_players_phone ON unsubscribed_players (phone)
  WHERE phone IS NOT NULL AND voided_at IS NULL;
CREATE UNIQUE INDEX ux_players_name_without_phone ON unsubscribed_players (name_key)
  WHERE phone IS NULL AND voided_at IS NULL;

-- ---------------------------------------------------------------------------
-- Sign-in
-- ---------------------------------------------------------------------------
-- role: 'admin' | 'viewer'. The owner is whoever signs in with OWNER_EMAIL.
-- status: 'unlinked' (signed in with the join code, no name picked yet),
--         'pending' (picked a name, waiting for approval), 'active',
--         'rejected', 'inactive'.
CREATE TABLE app_users (
  id             TEXT PRIMARY KEY,
  email          TEXT NOT NULL UNIQUE,
  google_sub     TEXT UNIQUE,
  google_name    TEXT,
  subscriber_id  TEXT REFERENCES subscribers (id),
  role           TEXT NOT NULL DEFAULT 'viewer' CHECK (role IN ('admin', 'viewer')),
  status         TEXT NOT NULL CHECK (status IN ('unlinked', 'pending', 'active', 'rejected', 'inactive')),
  requested_at   TEXT,
  decided_at     TEXT,
  decided_by     TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  version        INTEGER NOT NULL DEFAULT 1
);
-- One active login per subscriber.
CREATE UNIQUE INDEX ux_users_active_subscriber ON app_users (subscriber_id)
  WHERE status = 'active' AND subscriber_id IS NOT NULL;

CREATE TABLE sessions (
  token_hash  TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES app_users (id),
  created_at  TEXT NOT NULL,
  expires_at  TEXT NOT NULL
);
CREATE INDEX ix_sessions_user ON sessions (user_id);

CREATE TABLE login_attempts (
  ip_hash       TEXT NOT NULL,
  window_start  TEXT NOT NULL,
  count         INTEGER NOT NULL,
  PRIMARY KEY (ip_hash, window_start)
);

-- ---------------------------------------------------------------------------
-- Ground slots and match days
-- ---------------------------------------------------------------------------
CREATE TABLE slots (
  id                   TEXT PRIMARY KEY,
  slot_date            TEXT NOT NULL,
  start_time           TEXT NOT NULL,
  end_time             TEXT,
  ground               TEXT,
  ground_fee_paise     INTEGER NOT NULL CHECK (ground_fee_paise >= 0),
  status               TEXT NOT NULL DEFAULT 'booked' CHECK (status IN ('booked', 'played', 'cancelled')),
  replaces_slot_id     TEXT REFERENCES slots (id),
  replaced_by_slot_id  TEXT REFERENCES slots (id),
  cancel_reason        TEXT,
  notes                TEXT,
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL,
  version              INTEGER NOT NULL DEFAULT 1,
  voided_at            TEXT,
  voided_by            TEXT,
  void_reason          TEXT
);
CREATE INDEX ix_slots_date ON slots (slot_date);

CREATE TABLE match_days (
  id               TEXT PRIMARY KEY,
  slot_id          TEXT NOT NULL REFERENCES slots (id),
  status           TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'played')),
  match_fee_paise  INTEGER,
  played_at        TEXT,
  notes            TEXT,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  version          INTEGER NOT NULL DEFAULT 1,
  voided_at        TEXT,
  voided_by        TEXT,
  void_reason      TEXT
);
CREATE UNIQUE INDEX ux_match_days_slot ON match_days (slot_id) WHERE voided_at IS NULL;

CREATE TABLE match_day_teams (
  id                TEXT PRIMARY KEY,
  match_day_id      TEXT NOT NULL REFERENCES match_days (id),
  internal_team_id  TEXT REFERENCES internal_teams (id),
  outside_team_id   TEXT REFERENCES outside_teams (id),
  share_paise       INTEGER,
  CHECK ((internal_team_id IS NULL) <> (outside_team_id IS NULL))
);
CREATE UNIQUE INDEX ux_mdt_internal ON match_day_teams (match_day_id, internal_team_id) WHERE internal_team_id IS NOT NULL;
CREATE UNIQUE INDEX ux_mdt_outside ON match_day_teams (match_day_id, outside_team_id) WHERE outside_team_id IS NOT NULL;

CREATE TABLE match_day_guests (
  id                TEXT PRIMARY KEY,
  match_day_id      TEXT NOT NULL REFERENCES match_days (id),
  player_id         TEXT NOT NULL REFERENCES unsubscribed_players (id),
  internal_team_id  TEXT NOT NULL REFERENCES internal_teams (id),
  fee_paise         INTEGER,
  UNIQUE (match_day_id, player_id)
);

-- ---------------------------------------------------------------------------
-- Money: what is owed (charges), what came in (payments), what went out (expenses)
-- ---------------------------------------------------------------------------
CREATE TABLE charges (
  id            TEXT PRIMARY KEY,
  payer_type    TEXT NOT NULL CHECK (payer_type IN ('subscriber', 'outside_team', 'unsubscribed_player')),
  payer_id      TEXT NOT NULL,
  kind          TEXT NOT NULL CHECK (kind IN ('quarter_fee', 'ground_share', 'match_fee', 'opening', 'adjustment')),
  quarter       TEXT,
  match_day_id  TEXT REFERENCES match_days (id),
  amount_paise  INTEGER NOT NULL CHECK (amount_paise >= 0),
  charge_date   TEXT NOT NULL,
  note          TEXT,
  created_at    TEXT NOT NULL,
  created_by    TEXT,
  updated_at    TEXT NOT NULL,
  version       INTEGER NOT NULL DEFAULT 1,
  voided_at     TEXT,
  voided_by     TEXT,
  void_reason   TEXT
);
CREATE INDEX ix_charges_payer ON charges (payer_type, payer_id);
CREATE INDEX ix_charges_match ON charges (match_day_id);
CREATE UNIQUE INDEX ux_charges_quarter ON charges (payer_type, payer_id, quarter)
  WHERE kind = 'quarter_fee' AND voided_at IS NULL;
CREATE UNIQUE INDEX ux_charges_match ON charges (payer_type, payer_id, match_day_id, kind)
  WHERE match_day_id IS NOT NULL AND voided_at IS NULL;
CREATE UNIQUE INDEX ux_charges_opening ON charges (payer_type, payer_id)
  WHERE kind = 'opening' AND voided_at IS NULL;

CREATE TABLE payments (
  id            TEXT PRIMARY KEY,
  payer_type    TEXT NOT NULL CHECK (payer_type IN ('subscriber', 'outside_team', 'unsubscribed_player')),
  payer_id      TEXT NOT NULL,
  amount_paise  INTEGER NOT NULL CHECK (amount_paise > 0),
  paid_on       TEXT NOT NULL,
  mode          TEXT NOT NULL CHECK (mode IN ('upi', 'cash', 'bank')),
  upi_ref       TEXT,
  note          TEXT,
  status        TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('claimed', 'confirmed', 'rejected')),
  recorded_by   TEXT,
  decided_by    TEXT,
  decided_at    TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  version       INTEGER NOT NULL DEFAULT 1,
  voided_at     TEXT,
  voided_by     TEXT,
  void_reason   TEXT
);
CREATE INDEX ix_payments_payer ON payments (payer_type, payer_id);
CREATE UNIQUE INDEX ux_payments_upi_ref ON payments (upi_ref)
  WHERE upi_ref IS NOT NULL AND status <> 'rejected' AND voided_at IS NULL;

CREATE TABLE expenses (
  id            TEXT PRIMARY KEY,
  category      TEXT NOT NULL CHECK (category IN ('ground', 'balls')),
  amount_paise  INTEGER NOT NULL CHECK (amount_paise > 0),
  spent_on      TEXT NOT NULL,
  slot_id       TEXT REFERENCES slots (id),
  ball_count    INTEGER CHECK (ball_count IS NULL OR ball_count > 0),
  note          TEXT,
  recorded_by   TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  version       INTEGER NOT NULL DEFAULT 1,
  voided_at     TEXT,
  voided_by     TEXT,
  void_reason   TEXT,
  CHECK (category <> 'ground' OR slot_id IS NOT NULL)
);

-- ---------------------------------------------------------------------------
-- Audit log: append-only. Triggers block every UPDATE and DELETE.
-- ---------------------------------------------------------------------------
CREATE TABLE audit_log (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  at             TEXT NOT NULL,
  actor_user_id  TEXT,
  actor_email    TEXT,
  action         TEXT NOT NULL,
  entity         TEXT NOT NULL,
  entity_id      TEXT,
  before_json    TEXT,
  after_json     TEXT,
  ip_hash        TEXT
);
CREATE INDEX ix_audit_entity ON audit_log (entity, entity_id);

CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'audit_log is append-only');
END;

CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'audit_log is append-only');
END;

-- A write batch inserts NULL here when a record changed since the admin
-- loaded it; the NOT NULL failure rolls the whole batch back.
CREATE TABLE concurrency_guard (
  must_match INTEGER NOT NULL
);

-- ---------------------------------------------------------------------------
-- Views: the fields from the original table design, calculated not stored.
-- ---------------------------------------------------------------------------
CREATE VIEW v_ledger AS
  SELECT payer_type, payer_id, amount_paise AS owed_paise, 0 AS paid_paise
    FROM charges WHERE voided_at IS NULL
  UNION ALL
  SELECT payer_type, payer_id, 0 AS owed_paise, amount_paise AS paid_paise
    FROM payments WHERE voided_at IS NULL AND status = 'confirmed';

CREATE VIEW v_subscriber_balances AS
  SELECT s.id AS unique_id,
         s.name,
         s.status,
         COALESCE(SUM(l.owed_paise), 0) AS total_owed_paise,
         COALESCE(SUM(l.paid_paise), 0) AS total_paid_paise,
         COALESCE(SUM(l.owed_paise), 0) - COALESCE(SUM(l.paid_paise), 0) AS balance_to_pay_paise
    FROM subscribers s
    LEFT JOIN v_ledger l ON l.payer_type = 'subscriber' AND l.payer_id = s.id
   WHERE s.voided_at IS NULL
   GROUP BY s.id;

CREATE VIEW v_outside_team_balances AS
  SELECT t.id AS team_id,
         t.name,
         (SELECT COALESCE(SUM(owed_paise), 0) FROM v_ledger l
           WHERE l.payer_type = 'outside_team' AND l.payer_id = t.id) AS total_they_owe_paise,
         (SELECT COALESCE(SUM(owed_paise - paid_paise), 0) FROM v_ledger l
           WHERE l.payer_type = 'outside_team' AND l.payer_id = t.id) AS balance_to_pay_paise,
         (SELECT group_concat(slot_date, ',') FROM (
             SELECT DISTINCT s.slot_date
               FROM match_day_teams mt
               JOIN match_days m ON m.id = mt.match_day_id
               JOIN slots s ON s.id = m.slot_id
              WHERE mt.outside_team_id = t.id AND m.status = 'played' AND m.voided_at IS NULL
              ORDER BY s.slot_date)) AS played_on_dates
    FROM outside_teams t
   WHERE t.voided_at IS NULL;

CREATE VIEW v_unsubscribed_player_balances AS
  SELECT p.id AS player_id,
         p.name,
         (SELECT group_concat(slot_date, ',') FROM (
             SELECT DISTINCT s.slot_date
               FROM match_day_guests g
               JOIN match_days m ON m.id = g.match_day_id
               JOIN slots s ON s.id = m.slot_id
              WHERE g.player_id = p.id AND m.status = 'played' AND m.voided_at IS NULL
              ORDER BY s.slot_date)) AS played_on_dates,
         (SELECT COALESCE(SUM(owed_paise), 0) FROM v_ledger l
           WHERE l.payer_type = 'unsubscribed_player' AND l.payer_id = p.id) AS total_they_owe_paise,
         (SELECT COALESCE(SUM(owed_paise - paid_paise), 0) FROM v_ledger l
           WHERE l.payer_type = 'unsubscribed_player' AND l.payer_id = p.id) AS balance_to_pay_paise
    FROM unsubscribed_players p
   WHERE p.voided_at IS NULL;
