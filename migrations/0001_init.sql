CREATE TABLE leads (
  id TEXT PRIMARY KEY,
  external_id TEXT UNIQUE,              -- the sender's id; makes the webhook safe to retry
  name TEXT NOT NULL, email TEXT NOT NULL, phone TEXT NOT NULL,
  enquiry_type TEXT NOT NULL, requirement TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new',   -- new | processing | awaiting_approval | approved | rejected | spam | failed
  score INTEGER, tier TEXT, qualification TEXT, call_slots TEXT,
  error TEXT, alerted_at TEXT, claimed_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX leads_status ON leads (status, created_at);

CREATE TABLE drafts (
  lead_id TEXT PRIMARY KEY REFERENCES leads(id),
  language TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL,
  edited INTEGER NOT NULL DEFAULT 0, decided_at TEXT
);

CREATE TABLE agent_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, lead_id TEXT NOT NULL, model TEXT NOT NULL,
  input_tokens INTEGER, output_tokens INTEGER, duration_ms INTEGER, trace TEXT, created_at TEXT NOT NULL
);

CREATE TABLE deliveries (              -- one row per outside system per lead, so nothing is sent twice
  lead_id TEXT NOT NULL, target TEXT NOT NULL,
  status TEXT NOT NULL,                -- sending | sent | dry_run | failed
  detail TEXT, updated_at TEXT NOT NULL,
  PRIMARY KEY (lead_id, target)
);

CREATE TABLE notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT, lead_id TEXT NOT NULL, author TEXT NOT NULL, text TEXT NOT NULL, created_at TEXT NOT NULL
);

CREATE TABLE projects (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, area TEXT NOT NULL, kind TEXT NOT NULL,  -- off_plan | land | ready_home
  bedrooms_min INTEGER, bedrooms_max INTEGER, price_from_aed INTEGER NOT NULL,
  payment_plan TEXT, handover TEXT, description TEXT NOT NULL
);
