import { Database } from "bun:sqlite";
import { DB_PATH } from "../config";
import { logger } from "../lib/logger";

const db = new Database(DB_PATH);

// SQLite defaults foreign keys OFF; without this the chunk cascade never runs
// and permanent deletes leak rows forever.
db.exec("PRAGMA journal_mode = WAL;");
db.exec("PRAGMA foreign_keys = ON;");
db.exec("PRAGMA busy_timeout = 5000;");
db.exec("PRAGMA synchronous = NORMAL;");

db.run(`
  CREATE TABLE IF NOT EXISTS files (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    size INTEGER NOT NULL,
    type TEXT,
    iv TEXT,
    salt TEXT,
    kdf_iterations INTEGER DEFAULT 100000,
    status TEXT DEFAULT 'pending' CHECK(status IN ('pending', 'active', 'trashed')),
    created_at INTEGER DEFAULT (strftime('%s', 'now'))
  );
`);

// Tiny forward migration for databases created before PBKDF2 iterations were
// stored per file. Existing rows keep the legacy 100k default.
const fileColumns = db.prepare("PRAGMA table_info(files)").all() as {
  name: string;
}[];
if (!fileColumns.some((column) => column.name === "kdf_iterations")) {
  db.exec(
    "ALTER TABLE files ADD COLUMN kdf_iterations INTEGER DEFAULT 100000;",
  );
}

db.run(`
  CREATE TABLE IF NOT EXISTS chunks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    file_id TEXT NOT NULL,
    idx INTEGER NOT NULL,
    message_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    size INTEGER NOT NULL,
    url TEXT,
    FOREIGN KEY(file_id) REFERENCES files(id) ON DELETE CASCADE,
    UNIQUE(file_id, idx)
  );
`);

// Durable outbox for blob deletions (Discord messages or local files).
db.run(`
  CREATE TABLE IF NOT EXISTS deletions (
    message_id TEXT PRIMARY KEY,
    channel_id TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER DEFAULT (strftime('%s', 'now'))
  );
`);

db.run("CREATE INDEX IF NOT EXISTS idx_files_status ON files(status);");
db.run("CREATE INDEX IF NOT EXISTS idx_files_created ON files(created_at);");
db.run("CREATE INDEX IF NOT EXISTS idx_chunks_file_id ON chunks(file_id);");
db.run(
  "CREATE INDEX IF NOT EXISTS idx_chunks_message_id ON chunks(message_id);",
);
db.run(
  "CREATE INDEX IF NOT EXISTS idx_deletions_created ON deletions(created_at);",
);

// Repair rows orphaned by older versions (foreign keys were off).
db.run("DELETE FROM chunks WHERE file_id NOT IN (SELECT id FROM files);");

db.exec(`
  CREATE VIRTUAL TABLE IF NOT EXISTS files_fts USING fts5(
    id UNINDEXED,
    name,
    content='files',
    content_rowid='rowid'
  );

  CREATE TRIGGER IF NOT EXISTS files_ai AFTER INSERT ON files BEGIN
    INSERT INTO files_fts(rowid, id, name) VALUES (new.rowid, new.id, new.name);
  END;

  CREATE TRIGGER IF NOT EXISTS files_ad AFTER DELETE ON files BEGIN
    INSERT INTO files_fts(files_fts, rowid, id, name) VALUES('delete', old.rowid, old.id, old.name);
  END;

  CREATE TRIGGER IF NOT EXISTS files_au AFTER UPDATE ON files BEGIN
    INSERT INTO files_fts(files_fts, rowid, id, name) VALUES('delete', old.rowid, old.id, old.name);
    INSERT INTO files_fts(rowid, id, name) VALUES (new.rowid, new.id, new.name);
  END;
`);

// FTS is derived data. Rebuilding at boot repairs index drift that can make
// the update trigger fail with "database disk image is malformed".
try {
  db.exec("INSERT INTO files_fts(files_fts) VALUES('rebuild');");
} catch (error) {
  logger.warn(
    "FTS rebuild failed; search may be stale:",
    error instanceof Error ? error.message : error,
  );
}

export default db;
