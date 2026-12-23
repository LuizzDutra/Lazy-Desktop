//! Layout persistence: one validated JSON document in a singleton SQLite row.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use rusqlite::{Connection, OpenFlags, OptionalExtension, TransactionBehavior, params};
use serde_json::Value;
use tauri::Manager;

const DB_FILE: &str = "workspaces.sqlite3";
const MAX_DOCUMENT_BYTES: usize = 4 * 1024 * 1024;
const BUSY_TIMEOUT: Duration = Duration::from_secs(5);
const CREATE_TABLE: &str = "CREATE TABLE IF NOT EXISTS layout (id INTEGER PRIMARY KEY CHECK (id = 1), document TEXT NOT NULL)";
const SELECT_DOCUMENT: &str = "SELECT document FROM layout WHERE id = 1";
const UPSERT_DOCUMENT: &str = "INSERT INTO layout (id, document) VALUES (1, ?1) ON CONFLICT(id) DO UPDATE SET document = excluded.document";

static ACCESS: Mutex<()> = Mutex::new(());

fn lock_access() -> MutexGuard<'static, ()> {
    ACCESS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn validate_document(document: &str) -> Result<(), String> {
    if document.len() > MAX_DOCUMENT_BYTES {
        return Err(format!(
            "layout document exceeds maximum size of {MAX_DOCUMENT_BYTES} bytes"
        ));
    }
    let root: Value = serde_json::from_str(document)
        .map_err(|e| format!("layout document is not valid JSON: {e}"))?;
    let object = root
        .as_object()
        .ok_or_else(|| "layout root must be a JSON object".to_string())?;
    match object.get("version").and_then(Value::as_u64) {
        Some(1) => {}
        Some(version) => return Err(format!("unsupported layout version {version}")),
        None => return Err("layout version must be the integer 1".to_string()),
    }
    if !object.get("active").is_some_and(Value::is_string) {
        return Err("layout active must be a string".to_string());
    }
    let spaces = object
        .get("spaces")
        .and_then(Value::as_array)
        .ok_or_else(|| "layout spaces must be an array".to_string())?;
    if spaces.iter().any(|space| !space.is_object()) {
        return Err("layout spaces must contain only objects".to_string());
    }
    Ok(())
}

fn open_database(path: &Path, flags: OpenFlags) -> Result<Connection, String> {
    let conn = Connection::open_with_flags(path, flags)
        .map_err(|e| format!("could not open layout database: {e}"))?;
    conn.busy_timeout(BUSY_TIMEOUT)
        .map_err(|e| format!("could not configure layout database: {e}"))?;
    Ok(conn)
}

fn has_layout_table(conn: &Connection) -> Result<bool, String> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'layout')",
        [],
        |row| row.get::<_, i64>(0),
    )
    .map(|found| found != 0)
    .map_err(|e| format!("could not inspect layout database: {e}"))
}

fn read_document(conn: &Connection) -> Result<Option<String>, String> {
    conn.query_row(SELECT_DOCUMENT, [], |row| row.get::<_, String>(0))
        .optional()
        .map_err(|e| format!("could not read saved layout: {e}"))
}

fn write_document(conn: &mut Connection, document: &str) -> Result<(), String> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("could not begin layout transaction: {e}"))?;
    tx.execute(CREATE_TABLE, [])
        .map_err(|e| format!("could not initialize layout table: {e}"))?;
    tx.execute(UPSERT_DOCUMENT, params![document])
        .map_err(|e| format!("could not save layout: {e}"))?;
    tx.commit()
        .map_err(|e| format!("could not commit layout: {e}"))
}

fn load_from_dir(dir: &Path) -> Result<Option<String>, String> {
    let _guard = lock_access();
    let path = dir.join(DB_FILE);
    if !path.exists() {
        return Ok(None);
    }
    let conn = open_database(
        &path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    if !has_layout_table(&conn)? {
        return Ok(None);
    }
    let Some(document) = read_document(&conn)? else {
        return Ok(None);
    };
    validate_document(&document).map_err(|e| format!("saved layout is invalid: {e}"))?;
    Ok(Some(document))
}

fn save_to_dir(dir: &Path, document: &str) -> Result<(), String> {
    validate_document(document)?;
    let _guard = lock_access();
    let path = dir.join(DB_FILE);
    let mut conn = if path.exists() {
        let conn = open_database(
            &path,
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        if has_layout_table(&conn)?
            && let Some(existing) = read_document(&conn)?
        {
            validate_document(&existing)
                .map_err(|e| format!("refusing to overwrite invalid saved layout: {e}"))?;
        }
        conn
    } else {
        fs::create_dir_all(dir).map_err(|e| format!("could not create app data directory: {e}"))?;
        open_database(
            &path,
            OpenFlags::SQLITE_OPEN_READ_WRITE
                | OpenFlags::SQLITE_OPEN_CREATE
                | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?
    };
    write_document(&mut conn, document)
}

fn data_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map_err(|e| format!("could not resolve app data directory: {e}"))
}

#[tauri::command]
pub fn load_layout(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let dir = data_dir(&app)?;
    load_from_dir(&dir)
}

#[tauri::command]
pub fn save_layout(app: tauri::AppHandle, document: String) -> Result<(), String> {
    let dir = data_dir(&app)?;
    save_to_dir(&dir, &document)
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    const VALID: &str = r#"{"version":1,"active":"main","spaces":[{"id":"main","widgets":[]}]}"#;
    const OTHER: &str = r#"{"version":1,"active":"alt","spaces":[{"id":"alt"}]}"#;

    static NEXT: AtomicU64 = AtomicU64::new(0);

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(label: &str) -> Self {
            let stamp = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let id = NEXT.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!(
                "lazy-layout-{label}-{}-{stamp}-{id}",
                std::process::id()
            ));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }

        fn path(&self) -> &Path {
            &self.0
        }

        fn db(&self) -> PathBuf {
            self.0.join(DB_FILE)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn seed_row(path: &Path, document: &str) {
        let conn = Connection::open(path).unwrap();
        conn.execute(CREATE_TABLE, []).unwrap();
        conn.execute(
            "INSERT INTO layout (id, document) VALUES (1, ?1)",
            rusqlite::params![document],
        )
        .unwrap();
    }

    fn raw_row(path: &Path) -> String {
        let conn = Connection::open(path).unwrap();
        conn.query_row(SELECT_DOCUMENT, [], |row| row.get(0))
            .unwrap()
    }

    fn row_count(path: &Path) -> i64 {
        let conn = Connection::open(path).unwrap();
        conn.query_row("SELECT COUNT(*) FROM layout", [], |row| row.get(0))
            .unwrap()
    }

    #[test]
    fn missing_database_loads_none_without_creating_files() {
        let dir = TempDir::new("missing");
        assert_eq!(load_from_dir(dir.path()).unwrap(), None);
        assert!(!dir.db().exists());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
    }

    #[test]
    fn saves_and_loads_round_trip() {
        let dir = TempDir::new("roundtrip");
        assert_eq!(load_from_dir(dir.path()).unwrap(), None);
        save_to_dir(dir.path(), VALID).unwrap();
        assert!(dir.db().is_file());
        assert_eq!(load_from_dir(dir.path()).unwrap().as_deref(), Some(VALID));
    }

    #[test]
    fn save_creates_missing_nested_directory() {
        let dir = TempDir::new("nested");
        let nested = dir.path().join("a").join("b");
        assert_eq!(load_from_dir(&nested).unwrap(), None);
        save_to_dir(&nested, VALID).unwrap();
        assert_eq!(load_from_dir(&nested).unwrap().as_deref(), Some(VALID));
    }

    #[test]
    fn keeps_a_single_row_and_returns_latest_document() {
        let dir = TempDir::new("singleton");
        save_to_dir(dir.path(), VALID).unwrap();
        save_to_dir(dir.path(), OTHER).unwrap();
        assert_eq!(row_count(&dir.db()), 1);
        assert_eq!(raw_row(&dir.db()), OTHER);
        assert_eq!(load_from_dir(dir.path()).unwrap().as_deref(), Some(OTHER));
    }

    #[test]
    fn schema_rejects_extra_singleton_rows() {
        let dir = TempDir::new("check");
        save_to_dir(dir.path(), VALID).unwrap();
        let conn = Connection::open(dir.db()).unwrap();
        assert!(
            conn.execute("INSERT INTO layout (id, document) VALUES (2, '{}')", [])
                .is_err()
        );
    }

    #[test]
    fn accepts_extra_fields() {
        let dir = TempDir::new("extra");
        let doc = r#"{"version":1,"active":"main","spaces":[{"id":"main","widgets":[{"type":"clock"}]}],"theme":"dark"}"#;
        save_to_dir(dir.path(), doc).unwrap();
        assert_eq!(load_from_dir(dir.path()).unwrap().as_deref(), Some(doc));
    }

    #[test]
    fn load_returns_none_for_empty_layout_table() {
        let dir = TempDir::new("empty");
        let conn = Connection::open(dir.db()).unwrap();
        conn.execute(CREATE_TABLE, []).unwrap();
        drop(conn);
        assert_eq!(load_from_dir(dir.path()).unwrap(), None);
        save_to_dir(dir.path(), VALID).unwrap();
        assert_eq!(load_from_dir(dir.path()).unwrap().as_deref(), Some(VALID));
    }

    #[test]
    fn rejects_invalid_documents_without_touching_disk() {
        let dir = TempDir::new("invalid");
        let cases = [
            "",
            "not json",
            "[]",
            "null",
            r#"{"active":"main","spaces":[]}"#,
            r#"{"version":2,"active":"main","spaces":[]}"#,
            r#"{"version":"1","active":"main","spaces":[]}"#,
            r#"{"version":1.0,"active":"main","spaces":[]}"#,
            r#"{"version":-1,"active":"main","spaces":[]}"#,
            r#"{"version":1,"active":7,"spaces":[]}"#,
            r#"{"version":1,"spaces":[]}"#,
            r#"{"version":1,"active":"main"}"#,
            r#"{"version":1,"active":"main","spaces":{}}"#,
            r#"{"version":1,"active":"main","spaces":["main"]}"#,
            r#"{"version":1,"active":"main","spaces":[null]}"#,
        ];
        for case in cases {
            assert!(
                save_to_dir(dir.path(), case).is_err(),
                "case should fail: {case}"
            );
        }
        assert!(!dir.db().exists());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
    }

    #[test]
    fn unsupported_version_error_mentions_version() {
        let dir = TempDir::new("versionmsg");
        let err =
            save_to_dir(dir.path(), r#"{"version":2,"active":"main","spaces":[]}"#).unwrap_err();
        assert!(err.contains("version"), "{err}");
    }

    #[test]
    fn rejects_oversized_document() {
        let dir = TempDir::new("oversize");
        let padding = "x".repeat(MAX_DOCUMENT_BYTES);
        let doc = format!(r#"{{"version":1,"active":"main","spaces":[],"pad":"{padding}"}}"#);
        assert!(doc.len() > MAX_DOCUMENT_BYTES);
        let err = save_to_dir(dir.path(), &doc).unwrap_err();
        assert!(err.contains("exceeds"), "{err}");
        assert!(!dir.db().exists());
    }

    #[test]
    fn accepts_document_at_size_limit() {
        let prefix = "{\"version\":1,\"active\":\"main\",\"spaces\":[],\"pad\":\"";
        let suffix = "\"}";
        let fill = MAX_DOCUMENT_BYTES - prefix.len() - suffix.len();
        let doc = format!("{prefix}{}{suffix}", "x".repeat(fill));
        assert_eq!(doc.len(), MAX_DOCUMENT_BYTES);
        let dir = TempDir::new("limit");
        save_to_dir(dir.path(), &doc).unwrap();
        assert_eq!(load_from_dir(dir.path()).unwrap(), Some(doc));
    }

    #[test]
    fn load_rejects_invalid_stored_documents() {
        let cases = [
            "{broken",
            r#"{"version":2,"active":"main","spaces":[]}"#,
            r#"{"version":1,"active":"main","spaces":[1]}"#,
        ];
        for bad in cases {
            let dir = TempDir::new("badload");
            seed_row(&dir.db(), bad);
            assert!(
                load_from_dir(dir.path()).is_err(),
                "stored doc should fail: {bad}"
            );
        }
    }

    #[test]
    fn save_refuses_to_overwrite_corrupt_stored_document() {
        let cases = [
            "{broken",
            r#"{"version":2,"active":"main","spaces":[]}"#,
            r#"{"version":1,"active":"main","spaces":"nope"}"#,
        ];
        for bad in cases {
            let dir = TempDir::new("nocoverwrite");
            seed_row(&dir.db(), bad);
            let err = save_to_dir(dir.path(), VALID).unwrap_err();
            assert!(err.contains("refusing"), "{err}");
            assert_eq!(raw_row(&dir.db()), bad);
        }
    }

    #[test]
    fn rejected_save_leaves_previous_layout_intact() {
        let dir = TempDir::new("intact");
        save_to_dir(dir.path(), VALID).unwrap();
        assert!(save_to_dir(dir.path(), r#"{"version":2,"active":"main","spaces":[]}"#).is_err());
        assert_eq!(load_from_dir(dir.path()).unwrap().as_deref(), Some(VALID));
        assert_eq!(row_count(&dir.db()), 1);
    }

    #[test]
    fn failed_update_preserves_previous_row() {
        let dir = TempDir::new("rollback");
        save_to_dir(dir.path(), VALID).unwrap();
        let conn = Connection::open(dir.db()).unwrap();
        conn.execute(
            "CREATE TRIGGER block_update BEFORE UPDATE ON layout BEGIN SELECT RAISE(ABORT, 'blocked'); END",
            [],
        )
        .unwrap();
        drop(conn);
        assert!(save_to_dir(dir.path(), OTHER).is_err());
        assert_eq!(raw_row(&dir.db()), VALID);
        assert_eq!(load_from_dir(dir.path()).unwrap().as_deref(), Some(VALID));
    }

    #[test]
    fn corrupt_database_file_is_left_untouched() {
        let dir = TempDir::new("garbage");
        let garbage = b"this is not a sqlite database";
        fs::write(dir.db(), garbage).unwrap();
        assert!(load_from_dir(dir.path()).is_err());
        assert!(save_to_dir(dir.path(), VALID).is_err());
        assert_eq!(fs::read(dir.db()).unwrap(), garbage);
    }

    #[test]
    fn foreign_database_keeps_unrelated_data() {
        let dir = TempDir::new("foreign");
        let conn = Connection::open(dir.db()).unwrap();
        conn.execute(
            "CREATE TABLE unrelated (id INTEGER PRIMARY KEY, value TEXT NOT NULL)",
            [],
        )
        .unwrap();
        conn.execute("INSERT INTO unrelated (id, value) VALUES (1, 'keep')", [])
            .unwrap();
        drop(conn);
        assert_eq!(load_from_dir(dir.path()).unwrap(), None);
        save_to_dir(dir.path(), VALID).unwrap();
        assert_eq!(load_from_dir(dir.path()).unwrap().as_deref(), Some(VALID));
        let conn = Connection::open(dir.db()).unwrap();
        let kept: String = conn
            .query_row("SELECT value FROM unrelated WHERE id = 1", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(kept, "keep");
    }
}
