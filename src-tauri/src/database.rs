//! Reader-only state. The webview never supplies a file path or SQL.
use rusqlite::{params, Connection, TransactionBehavior};
use serde::Serialize;
use std::{collections::BTreeMap, path::Path, sync::Mutex};
use tauri::State;

pub struct Database(Mutex<Connection>);

#[derive(Serialize)]
pub struct Library {
    revision: i64,
    migrated: bool,
    records: BTreeMap<String, String>,
}

type Changes = BTreeMap<String, Option<String>>;

impl Database {
    pub fn open(dir: &Path) -> Result<Self, Box<dyn std::error::Error>> {
        std::fs::create_dir_all(dir)?;
        let path = dir.join("reader.sqlite3");
        #[cfg(unix)]
        {
            use std::{fs::OpenOptions, os::unix::fs::OpenOptionsExt};
            OpenOptions::new()
                .create(true)
                .append(true)
                .mode(0o600)
                .open(&path)?;
        }
        let conn = Connection::open(path)?;
        conn.execute_batch(
            "PRAGMA secure_delete = ON;
             BEGIN IMMEDIATE;
             CREATE TABLE IF NOT EXISTS reader_meta (
                id INTEGER PRIMARY KEY CHECK(id = 1), revision INTEGER NOT NULL,
                migrated INTEGER NOT NULL DEFAULT 0
             );
             INSERT OR IGNORE INTO reader_meta(id, revision) VALUES (1, 0);
             CREATE TABLE IF NOT EXISTS reader_state (
                key TEXT PRIMARY KEY, value TEXT NOT NULL CHECK(json_valid(value))
             ) WITHOUT ROWID;
             COMMIT;",
        )?;
        Ok(Self(Mutex::new(conn)))
    }

    pub fn migrated(&self) -> rusqlite::Result<bool> {
        self.0
            .lock()
            .unwrap()
            .query_row("SELECT migrated FROM reader_meta", [], |r| r.get(0))
    }

    fn load(&self) -> rusqlite::Result<Library> {
        let mut db = self.0.lock().unwrap();
        let tx = db.transaction()?;
        let (revision, migrated) =
            tx.query_row("SELECT revision, migrated FROM reader_meta", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })?;
        let records = tx
            .prepare("SELECT key, value FROM reader_state")?
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        tx.commit()?;
        Ok(Library {
            revision,
            migrated,
            records,
        })
    }

    fn apply(&self, revision: i64, changes: Changes) -> rusqlite::Result<()> {
        let mut db = self.0.lock().unwrap();
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        // A second instance must never overwrite newer pins or restore a deleted station.
        tx.query_row(
            "UPDATE reader_meta SET revision = revision + 1 WHERE revision = ?1 RETURNING revision",
            [revision],
            |_| Ok(()),
        )?;
        for (key, value) in changes {
            if let Some(value) = value {
                tx.execute(
                    "INSERT INTO reader_state(key,value) VALUES (?1,?2)
                     ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                    params![key, value],
                )?;
            } else {
                tx.execute("DELETE FROM reader_state WHERE key=?1", [key])?;
            }
        }
        tx.commit()
    }
}

fn storage_error(error: rusqlite::Error) -> &'static str {
    if matches!(error, rusqlite::Error::QueryReturnedNoRows) {
        "Another Sideband window changed this library. Close the other window and reload."
    } else {
        eprintln!("Sideband SQLite: {error}");
        "Cannot access the Sideband database. Check disk space and file permissions."
    }
}

#[tauri::command]
pub fn reader_load(db: State<'_, Database>) -> Result<Library, &'static str> {
    db.load().map_err(storage_error)
}

#[tauri::command]
pub fn reader_write(
    db: State<'_, Database>,
    revision: i64,
    changes: Changes,
) -> Result<(), &'static str> {
    db.apply(revision, changes).map_err(storage_error)
}

// A crash after the import but before cleanup must not import old data again.
#[tauri::command]
pub fn reader_migrated(db: State<'_, Database>) -> Result<(), &'static str> {
    db.0.lock()
        .unwrap()
        .execute(
            "UPDATE reader_meta SET migrated=1 WHERE revision>0 AND migrated=0",
            [],
        )
        .map(|_| ())
        .map_err(storage_error)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn updates_are_atomic_and_stale_clients_cannot_overwrite_newer_state() {
        let dir = std::env::temp_dir().join(format!(
            "sideband-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        {
            let db = Database::open(&dir).unwrap();
            assert!(!db.migrated().unwrap());
            let initial = BTreeMap::from([
                ("saved".into(), Some("[\"7-1\"]".into())),
                ("subscriptions".into(), Some("[null]".into())),
            ]);
            db.apply(0, initial).unwrap();
            let stale = Database::open(&dir).unwrap();
            let before = stale.load().unwrap();
            assert_eq!(before.revision, 1);
            assert_eq!(before.records.len(), 2);
            let invalid = BTreeMap::from([
                ("saved".into(), None),
                ("subscriptions".into(), Some("invalid".into())),
            ]);
            assert!(db.apply(1, invalid).is_err());
            assert_eq!(before.records, db.load().unwrap().records);
            db.apply(1, BTreeMap::from([("saved".into(), None)]))
                .unwrap();
            assert!(stale
                .apply(1, BTreeMap::from([("saved".into(), Some("[]".into()))]))
                .is_err());
        }
        let reopened = Database::open(&dir).unwrap().load().unwrap();
        assert_eq!(reopened.revision, 2);
        assert!(!reopened.records.contains_key("saved"));
        assert_eq!(reopened.records["subscriptions"], "[null]");
        std::fs::remove_dir_all(dir).unwrap();
    }
}
