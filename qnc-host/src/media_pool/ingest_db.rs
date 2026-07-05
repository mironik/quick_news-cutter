//! Read-only pogled na ingest tablice u projektnoj bazi.

use std::path::{Path, PathBuf};

use rusqlite::{params, Connection};
use serde_json::{json, Value};

use crate::ingest::db::{ingest_asset_meta, open_ingest, IngestAssetMetaInput};
use crate::project::db::{open_project, ProjectPaths};

const VIDEO_EXT: &[&str] = &["mp4", "mov", "m4v", "mxf", "mts", "mkv", "avi", "webm"];

fn open_ingest_readonly(paths: &ProjectPaths, project_id: &str) -> Result<Connection, String> {
    open_project(paths, project_id).map_err(|e| e.to_string())
}

fn is_video(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|s| VIDEO_EXT.contains(&s.to_lowercase().as_str()))
        .unwrap_or(false)
}

/// Klipovi s `import_status = imported` (rezultat ingest uvoza).
pub fn read_imported_clips(paths: &ProjectPaths, project_id: &str) -> Result<Vec<Value>, String> {
    let conn = match open_ingest_readonly(paths, project_id) {
        Ok(c) => c,
        Err(_) => return Ok(vec![]),
    };
    if !table_exists(&conn, "ingest_assets")? {
        return Ok(vec![]);
    }
    let mut stmt = conn
        .prepare(
            "SELECT clip_id, name, duration_sec, import_status, status,
                    project_proxy_path, proxy_path, thumb_path, source_path, original_path,
                    card_thumb_path, file_extension, read_from_card, card_locked, poster_source, fps
             FROM ingest_assets
             WHERE import_status = 'imported'
             ORDER BY clip_id",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            let clip_id: String = row.get(0)?;
            let project_proxy_path = row.get::<_, String>(5).unwrap_or_default();
            let ingest_proxy_path = row.get::<_, String>(6).unwrap_or_default();
            let thumb_path = row.get::<_, String>(7).unwrap_or_default();
            let source_path = row.get::<_, String>(8).unwrap_or_default();
            let original_path = row.get::<_, String>(9).unwrap_or_default();
            let card_thumb_path = row.get::<_, String>(10).unwrap_or_default();
            let file_extension = row.get::<_, String>(11).unwrap_or_default();
            let read_from_card = row.get::<_, i64>(12).unwrap_or(0) != 0;
            let card_locked = row.get::<_, i64>(13).unwrap_or(0) != 0;
            let poster_source = row.get::<_, String>(14).unwrap_or_default();
            let fps = row.get::<_, f64>(15).unwrap_or(0.0);
            let meta = ingest_asset_meta(&IngestAssetMetaInput {
                source_path: source_path.clone(),
                original_path: original_path.clone(),
                proxy_path: ingest_proxy_path.clone(),
                project_proxy_path: project_proxy_path.clone(),
                card_thumb_path: card_thumb_path.clone(),
                file_extension: file_extension.clone(),
                read_from_card,
                card_locked,
                poster_source: poster_source.clone(),
            });
            let proxy_path = Some(project_proxy_path.as_str())
                .filter(|s| !s.trim().is_empty())
                .or_else(|| Some(ingest_proxy_path.as_str()).filter(|s| !s.trim().is_empty()))
                .filter(|s| !s.is_empty())
                .map(PathBuf::from)
                .filter(|p| p.is_file());
            Ok(json!({
                "clip_id": clip_id,
                "name": row.get::<_, String>(1)?,
                "duration_sec": row.get::<_, f64>(2)?,
                "fps": fps,
                "import_status": row.get::<_, String>(3)?,
                "proxy_status": row.get::<_, String>(4)?,
                "metadata": meta,
                "proxy_path": proxy_path.as_ref().map(|p| p.to_string_lossy().to_string()),
                "thumb_path": empty_to_null(&thumb_path),
                "source_path": empty_to_null(&source_path),
                "original_path": empty_to_null(&original_path),
                "card_thumb_path": empty_to_null(&card_thumb_path),
            }))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

pub fn pending_import_count(paths: &ProjectPaths, project_id: &str) -> Result<i64, String> {
    let conn = match open_ingest_readonly(paths, project_id) {
        Ok(conn) => conn,
        Err(_) => return Ok(0),
    };
    if !table_exists(&conn, "ingest_assets")? {
        return Ok(0);
    }
    conn.query_row(
        "SELECT COUNT(*) FROM ingest_assets
         WHERE import_status IN ('queued', 'processing')",
        [],
        |row| row.get(0),
    )
    .map_err(|error| error.to_string())
}

fn empty_to_null(value: &str) -> Value {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        Value::Null
    } else {
        json!(trimmed)
    }
}

fn table_exists(conn: &Connection, table: &str) -> Result<bool, String> {
    Ok(conn
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1 LIMIT 1",
            params![table],
            |_| Ok(()),
        )
        .is_ok())
}

pub fn proxy_path_for_clip(
    paths: &ProjectPaths,
    project_id: &str,
    clip_id: &str,
) -> Option<PathBuf> {
    let find = || {
        read_imported_clips(paths, project_id)
            .ok()?
            .iter()
            .find(|c| c.get("clip_id").and_then(|v| v.as_str()) == Some(clip_id))
            .and_then(|c| c.get("proxy_path").and_then(|v| v.as_str()))
            .map(PathBuf::from)
            .filter(|p| p.is_file() && is_video(p))
    };
    find().or_else(|| {
        repair_proxy_asset_index(paths, project_id, clip_id).ok()?;
        find()
    })
}

fn repair_proxy_asset_index(
    paths: &ProjectPaths,
    project_id: &str,
    clip_id: &str,
) -> Result<(), String> {
    let proxy_dir = paths.project_dir(project_id).join("proxy");
    let media = std::fs::read_dir(&proxy_dir)
        .map_err(|e| e.to_string())?
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .find(|path| {
            path.is_file()
                && is_video(path)
                && path
                    .file_stem()
                    .and_then(|stem| stem.to_str())
                    .map(|stem| stem.eq_ignore_ascii_case(clip_id))
                    .unwrap_or(false)
        })
        .ok_or_else(|| format!("proxy nije pronađen za '{clip_id}'"))?;
    let conn = open_ingest(paths, project_id).map_err(|e| e.to_string())?;
    let (duration_sec, fps) = conn
        .query_row(
            "SELECT COALESCE(MAX(out_seconds), 0), COALESCE(MAX(fps), 0)
             FROM virtual_shots WHERE clip_id = ?1",
            params![clip_id],
            |row| Ok((row.get::<_, f64>(0)?, row.get::<_, f64>(1)?)),
        )
        .unwrap_or((0.0, 0.0));
    let path = media.to_string_lossy().to_string();
    let name = media
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or(clip_id);
    let extension = media
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    conn.execute(
        "INSERT INTO ingest_assets
            (source_id, clip_id, name, media_id, duration_sec, fps, status, import_status,
             selected, proxy_path, project_proxy_path, file_extension)
         VALUES ('project_proxy_repair', ?1, ?2, ?1, ?3, ?4, 'active', 'imported',
                 0, ?5, ?5, ?6)
         ON CONFLICT(source_id, clip_id) DO UPDATE SET
             name = excluded.name,
             duration_sec = excluded.duration_sec,
             fps = excluded.fps,
             status = 'active',
             import_status = 'imported',
             proxy_path = excluded.proxy_path,
             project_proxy_path = excluded.project_proxy_path,
             file_extension = excluded.file_extension",
        params![clip_id, name, duration_sec, fps, path, extension],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pending_import_count_reads_queued_and_processing_assets() {
        let root = std::env::temp_dir().join(format!(
            "qnc_media_pool_pending_import_test_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let paths = ProjectPaths {
            data_dir: root.join("data"),
            projects_root: root.join("projects"),
            seed_path: root.join("seed.json"),
        };
        let project_id = "pending_import_project";
        let conn = open_ingest(&paths, project_id).unwrap();
        for (clip_id, status) in [
            ("clip_queued", "queued"),
            ("clip_processing", "processing"),
            ("clip_imported", "imported"),
            ("clip_error", "error"),
        ] {
            conn.execute(
                "INSERT INTO ingest_assets (source_id, clip_id, name, import_status)
                 VALUES ('source', ?1, ?1, ?2)",
                params![clip_id, status],
            )
            .unwrap();
        }
        drop(conn);

        assert_eq!(pending_import_count(&paths, project_id).unwrap(), 2);
        let _ = std::fs::remove_dir_all(&root);
    }
}
