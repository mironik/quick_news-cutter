use std::collections::HashSet;
use std::fs;
use std::path::PathBuf;

use rusqlite::{params, Connection};
use serde_json::{json, Value};

use crate::frame_time::{
    duration_color_key_from_frames, duration_frames, frame_to_seconds, frame_to_timecode,
    normalize_fps, seconds_frames_label_from_frames, seconds_to_frame, seconds_to_timecode,
    snap_seconds_to_frame,
};
use crate::project::db::{now_str, open_project, ProjectPaths};

use super::ingest_db::read_imported_clips;

pub fn media_pool_dir(paths: &ProjectPaths, project_id: &str) -> PathBuf {
    paths.project_dir(project_id).join("media_pool")
}

pub(crate) fn open_db(paths: &ProjectPaths, project_id: &str) -> Result<Connection, String> {
    let root = media_pool_dir(paths, project_id);
    fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    let conn = open_project(paths, project_id).map_err(|e| e.to_string())?;
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS pool_clips (
            clip_id TEXT PRIMARY KEY,
            status TEXT NOT NULL DEFAULT 'active',
            added_at TEXT,
            updated_at TEXT
        );
        CREATE TABLE IF NOT EXISTS media_pool_displayed_clips (
            clip_id TEXT PRIMARY KEY,
            snapshot_signature TEXT NOT NULL DEFAULT '',
            displayed_at TEXT,
            updated_at TEXT
        );
        CREATE TABLE IF NOT EXISTS virtual_shots (
            shot_id TEXT PRIMARY KEY,
            clip_id TEXT NOT NULL DEFAULT '',
            source TEXT NOT NULL DEFAULT '',
            quality TEXT NOT NULL DEFAULT '',
            duration_seconds REAL NOT NULL DEFAULT 0,
            in_seconds REAL NOT NULL DEFAULT 0,
            out_seconds REAL NOT NULL DEFAULT 0,
            fps REAL NOT NULL DEFAULT 25,
            in_frame INTEGER NOT NULL DEFAULT 0,
            out_frame INTEGER NOT NULL DEFAULT 0,
            duration_frames INTEGER NOT NULL DEFAULT 0,
            duration_label TEXT NOT NULL DEFAULT '',
            duration_color_key TEXT NOT NULL DEFAULT '',
            cover_path TEXT NOT NULL DEFAULT '',
            out_cover_path TEXT NOT NULL DEFAULT '',
            in_tc TEXT NOT NULL DEFAULT '',
            out_tc TEXT NOT NULL DEFAULT '',
            description TEXT NOT NULL DEFAULT '',
            category_key TEXT NOT NULL DEFAULT '',
            data_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT,
            updated_at TEXT
        );
        CREATE TABLE IF NOT EXISTS media_pool_workflow (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            current_clip_id TEXT NOT NULL DEFAULT '',
            playhead_frame INTEGER NOT NULL DEFAULT 0,
            playhead_sec REAL NOT NULL DEFAULT 0,
            playhead_tc TEXT NOT NULL DEFAULT '',
            playhead_fps REAL NOT NULL DEFAULT 25,
            mark_in_sec REAL,
            mark_out_sec REAL,
            active_virtual_shot_id TEXT NOT NULL DEFAULT '',
            state_json TEXT NOT NULL DEFAULT '{}',
            updated_at TEXT
        );
        CREATE TABLE IF NOT EXISTS media_pool_workflow_selection (
            clip_id TEXT PRIMARY KEY,
            added_at TEXT
        );
        CREATE TABLE IF NOT EXISTS clip_transcripts (
            clip_id TEXT PRIMARY KEY,
            status TEXT NOT NULL DEFAULT 'none',
            text_body TEXT NOT NULL DEFAULT '',
            transcript_json TEXT NOT NULL DEFAULT '{}',
            updated_at TEXT
        );
        CREATE TABLE IF NOT EXISTS clip_transcript_segments (
            clip_id TEXT NOT NULL,
            segment_index INTEGER NOT NULL,
            start_sec REAL NOT NULL DEFAULT 0,
            end_sec REAL NOT NULL DEFAULT 0,
            text TEXT NOT NULL DEFAULT '',
            PRIMARY KEY (clip_id, segment_index)
        );",
    )
    .map_err(|e| e.to_string())?;
    migrate_media_pool_schema(&conn)?;
    super::transcripts::migrate_transcript_files(&conn, paths, project_id).ok();
    Ok(conn)
}

fn column_exists(conn: &Connection, table: &str, column: &str) -> bool {
    conn.prepare(&format!("PRAGMA table_info({table})"))
        .and_then(|mut stmt| {
            stmt.query_map([], |row| row.get::<_, String>(1))
                .map(|rows| rows.filter_map(Result::ok).any(|name| name == column))
        })
        .unwrap_or(false)
}

fn migrate_media_pool_schema(conn: &Connection) -> Result<(), String> {
    if !column_exists(conn, "clip_transcripts", "transcript_json") {
        conn.execute(
            "ALTER TABLE clip_transcripts ADD COLUMN transcript_json TEXT NOT NULL DEFAULT '{}'",
            [],
        )
        .map_err(|error| error.to_string())?;
    }
    if !column_exists(conn, "virtual_shots", "in_seconds") {
        let _ = conn.execute(
            "ALTER TABLE virtual_shots ADD COLUMN in_seconds REAL NOT NULL DEFAULT 0",
            [],
        );
    }
    if !column_exists(conn, "virtual_shots", "out_seconds") {
        let _ = conn.execute(
            "ALTER TABLE virtual_shots ADD COLUMN out_seconds REAL NOT NULL DEFAULT 0",
            [],
        );
    }
    for (column, sql_type) in [
        ("cover_path", "TEXT NOT NULL DEFAULT ''"),
        ("out_cover_path", "TEXT NOT NULL DEFAULT ''"),
        ("in_tc", "TEXT NOT NULL DEFAULT ''"),
        ("out_tc", "TEXT NOT NULL DEFAULT ''"),
        ("fps", "REAL NOT NULL DEFAULT 25"),
        ("in_frame", "INTEGER NOT NULL DEFAULT 0"),
        ("out_frame", "INTEGER NOT NULL DEFAULT 0"),
        ("duration_frames", "INTEGER NOT NULL DEFAULT 0"),
        ("duration_label", "TEXT NOT NULL DEFAULT ''"),
        ("duration_color_key", "TEXT NOT NULL DEFAULT ''"),
        ("description", "TEXT NOT NULL DEFAULT ''"),
        ("category_key", "TEXT NOT NULL DEFAULT ''"),
    ] {
        if !column_exists(conn, "virtual_shots", column) {
            let _ = conn.execute(
                &format!("ALTER TABLE virtual_shots ADD COLUMN {column} {sql_type}"),
                [],
            );
        }
    }
    if !column_exists(conn, "media_pool_workflow", "current_clip_id") {
        let _ = conn.execute(
            "ALTER TABLE media_pool_workflow ADD COLUMN current_clip_id TEXT NOT NULL DEFAULT ''",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE media_pool_workflow ADD COLUMN mark_in_sec REAL",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE media_pool_workflow ADD COLUMN mark_out_sec REAL",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE media_pool_workflow ADD COLUMN active_virtual_shot_id TEXT NOT NULL DEFAULT ''",
            [],
        );
    }
    for (column, sql_type) in [
        ("playhead_frame", "INTEGER NOT NULL DEFAULT 0"),
        ("playhead_sec", "REAL NOT NULL DEFAULT 0"),
        ("playhead_tc", "TEXT NOT NULL DEFAULT ''"),
        ("playhead_fps", "REAL NOT NULL DEFAULT 25"),
    ] {
        if !column_exists(conn, "media_pool_workflow", column) {
            let _ = conn.execute(
                &format!("ALTER TABLE media_pool_workflow ADD COLUMN {column} {sql_type}"),
                [],
            );
        }
    }
    migrate_workflow_json(conn)?;
    migrate_virtual_shots_json(conn)?;
    backfill_virtual_shot_frame_fields(conn)?;
    Ok(())
}

fn migrate_workflow_json(conn: &Connection) -> Result<(), String> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT state_json FROM media_pool_workflow WHERE id = 1",
            [],
            |r| r.get(0),
        )
        .ok();
    let Some(raw) = raw else {
        return Ok(());
    };
    if raw.trim().is_empty() || raw.trim() == "{}" {
        return Ok(());
    }
    let state = serde_json::from_str::<Value>(&raw).unwrap_or(json!({}));
    let Some(obj) = state.as_object() else {
        conn.execute(
            "UPDATE media_pool_workflow SET state_json = '{}' WHERE id = 1",
            [],
        )
        .map_err(|e| e.to_string())?;
        return Ok(());
    };
    let current = obj
        .get("current_clip_id")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let active = obj
        .get("active_virtual_shot_id")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let playhead_fps = normalize_fps(
        obj.get("playhead_fps")
            .and_then(|v| v.as_f64())
            .unwrap_or(25.0),
    );
    let playhead_frame = obj
        .get("playhead_frame")
        .and_then(|v| v.as_i64())
        .or_else(|| {
            obj.get("playhead_sec")
                .and_then(|v| v.as_f64())
                .map(|sec| seconds_to_frame(sec, playhead_fps))
        })
        .unwrap_or(0)
        .max(0);
    let playhead_sec = frame_to_seconds(playhead_frame, playhead_fps);
    let playhead_tc = obj
        .get("playhead_tc")
        .and_then(|v| v.as_str())
        .filter(|v| !v.trim().is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| frame_to_timecode(playhead_frame, playhead_fps));
    let mark_in = obj.get("mark_in_sec").and_then(|v| v.as_f64());
    let mark_out = obj.get("mark_out_sec").and_then(|v| v.as_f64());
    let now = now_str();
    conn.execute(
        "INSERT INTO media_pool_workflow (
             id, current_clip_id, playhead_frame, playhead_sec, playhead_tc, playhead_fps,
             mark_in_sec, mark_out_sec, active_virtual_shot_id, updated_at
         )
         VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         ON CONFLICT(id) DO UPDATE SET
           current_clip_id = excluded.current_clip_id,
           playhead_frame = excluded.playhead_frame,
           playhead_sec = excluded.playhead_sec,
           playhead_tc = excluded.playhead_tc,
           playhead_fps = excluded.playhead_fps,
           mark_in_sec = excluded.mark_in_sec,
           mark_out_sec = excluded.mark_out_sec,
           active_virtual_shot_id = excluded.active_virtual_shot_id,
           updated_at = excluded.updated_at",
        params![
            current,
            playhead_frame,
            playhead_sec,
            playhead_tc,
            playhead_fps,
            mark_in,
            mark_out,
            active,
            now
        ],
    )
    .map_err(|e| e.to_string())?;
    if let Some(ids) = obj.get("selected_clip_ids").and_then(|v| v.as_array()) {
        conn.execute("DELETE FROM media_pool_workflow_selection", [])
            .map_err(|e| e.to_string())?;
        for id in ids.iter().filter_map(|v| v.as_str()) {
            let trimmed = id.trim();
            if trimmed.is_empty() {
                continue;
            }
            conn.execute(
                "INSERT OR IGNORE INTO media_pool_workflow_selection (clip_id, added_at) VALUES (?1, ?2)",
                params![trimmed, now],
            )
            .map_err(|e| e.to_string())?;
        }
    }
    conn.execute(
        "UPDATE media_pool_workflow SET state_json = '{}' WHERE id = 1",
        [],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn migrate_virtual_shots_json(conn: &Connection) -> Result<(), String> {
    let mut stmt = conn
        .prepare("SELECT shot_id, data_json FROM virtual_shots WHERE data_json != '{}'")
        .map_err(|e| e.to_string())?;
    let rows: Vec<(String, String)> = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    for (shot_id, raw) in rows {
        let data = serde_json::from_str::<Value>(&raw).unwrap_or(json!({}));
        let in_sec = data
            .get("in_seconds")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);
        let out_sec = data
            .get("out_seconds")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);
        let category_key = data
            .get("categories")
            .and_then(|v| v.as_array())
            .and_then(|arr| arr.first())
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let fps = 25.0;
        let in_frame = seconds_to_frame(in_sec, fps);
        let out_frame = seconds_to_frame(out_sec, fps);
        let duration_frames = duration_frames(in_sec, out_sec, fps);
        let duration_label = seconds_frames_label_from_frames(duration_frames, fps);
        let duration_color_key = duration_color_key_from_frames(duration_frames, fps);
        conn.execute(
            "UPDATE virtual_shots SET
                in_seconds = CASE WHEN in_seconds = 0 AND ?2 > 0 THEN ?2 ELSE in_seconds END,
                out_seconds = CASE WHEN out_seconds = 0 AND ?3 > 0 THEN ?3 ELSE out_seconds END,
                cover_path = CASE WHEN cover_path = '' THEN ?4 ELSE cover_path END,
                out_cover_path = CASE WHEN out_cover_path = '' THEN ?5 ELSE out_cover_path END,
                in_tc = CASE WHEN in_tc = '' THEN ?6 ELSE in_tc END,
                out_tc = CASE WHEN out_tc = '' THEN ?7 ELSE out_tc END,
                description = CASE WHEN description = '' THEN ?8 ELSE description END,
                category_key = CASE WHEN category_key = '' THEN ?9 ELSE category_key END,
                fps = CASE WHEN fps <= 0 THEN ?10 ELSE fps END,
                in_frame = CASE WHEN in_frame = 0 THEN ?11 ELSE in_frame END,
                out_frame = CASE WHEN out_frame = 0 THEN ?12 ELSE out_frame END,
                duration_frames = CASE WHEN duration_frames = 0 THEN ?13 ELSE duration_frames END,
                duration_label = CASE WHEN duration_label = '' THEN ?14 ELSE duration_label END,
                duration_color_key = CASE WHEN duration_color_key = '' THEN ?15 ELSE duration_color_key END,
                data_json = '{}'
             WHERE shot_id = ?1",
            params![
                shot_id,
                in_sec,
                out_sec,
                data.get("cover_path")
                    .and_then(|v| v.as_str())
                    .unwrap_or(""),
                data.get("out_cover_path")
                    .and_then(|v| v.as_str())
                    .unwrap_or(""),
                data.get("in_tc").and_then(|v| v.as_str()).unwrap_or(""),
                data.get("out_tc").and_then(|v| v.as_str()).unwrap_or(""),
                data.get("description")
                    .and_then(|v| v.as_str())
                    .unwrap_or(""),
                category_key,
                fps,
                in_frame,
                out_frame,
                duration_frames,
                duration_label,
                duration_color_key,
            ],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn backfill_virtual_shot_frame_fields(conn: &Connection) -> Result<(), String> {
    let mut stmt = conn
        .prepare(
            "SELECT shot_id, in_seconds, out_seconds, fps
             FROM virtual_shots
             WHERE duration_frames = 0 OR duration_label = '' OR duration_color_key = '' OR out_frame = 0",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, f64>(1)?,
                r.get::<_, f64>(2)?,
                r.get::<_, f64>(3)?,
            ))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    for (shot_id, in_sec, out_sec, fps_raw) in rows {
        let fps = normalize_fps(fps_raw);
        let in_frame = seconds_to_frame(in_sec, fps);
        let out_frame = seconds_to_frame(out_sec, fps).max(in_frame);
        let frames = (out_frame - in_frame).max(0);
        let label = seconds_frames_label_from_frames(frames, fps);
        let color_key = duration_color_key_from_frames(frames, fps);
        conn.execute(
            "UPDATE virtual_shots
             SET fps = ?1, in_frame = ?2, out_frame = ?3,
                 duration_frames = ?4, duration_label = ?5, duration_color_key = ?6
             WHERE shot_id = ?7",
            params![fps, in_frame, out_frame, frames, label, color_key, shot_id],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Uskladi `pool_clips` s redovima `import_status=imported` u projektnoj bazi.
pub fn sync_pool_from_ingest_db(paths: &ProjectPaths, project_id: &str) -> Result<(), String> {
    let imported = read_imported_clips(paths, project_id)?;
    let ids: HashSet<String> = imported
        .iter()
        .filter_map(|c| {
            c.get("clip_id")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
        })
        .collect();
    let conn = open_db(paths, project_id)?;
    let now = now_str();
    if ids.is_empty() {
        conn.execute("DELETE FROM pool_clips", [])
            .map_err(|e| e.to_string())?;
        return Ok(());
    }
    let existing: Vec<String> = conn
        .prepare("SELECT clip_id FROM pool_clips")
        .map_err(|e| e.to_string())?
        .query_map([], |r| r.get(0))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<String>, _>>()
        .map_err(|e| e.to_string())?;
    for old in existing {
        if !ids.contains(&old) {
            conn.execute("DELETE FROM pool_clips WHERE clip_id = ?1", params![old])
                .map_err(|e| e.to_string())?;
        }
    }
    for clip_id in &ids {
        conn.execute(
            "INSERT INTO pool_clips (clip_id, status, added_at, updated_at)
             VALUES (?1, 'active', ?2, ?2)
             ON CONFLICT(clip_id) DO UPDATE SET status = 'active', updated_at = excluded.updated_at",
            params![clip_id, now],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn list_virtual_shots(paths: &ProjectPaths, project_id: &str) -> Result<Vec<Value>, String> {
    let conn = open_db(paths, project_id)?;
    let mut stmt = conn
        .prepare(
            "SELECT shot_id, clip_id, source, quality, duration_seconds, in_seconds, out_seconds,
                    cover_path, out_cover_path, in_tc, out_tc, description, category_key,
                    fps, in_frame, out_frame, duration_frames, duration_label, duration_color_key,
                    created_at
             FROM virtual_shots ORDER BY created_at",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok(json!({
                "id": row.get::<_, String>(0)?,
                "shot_id": row.get::<_, String>(0)?,
                "clip_id": row.get::<_, String>(1)?,
                "source": row.get::<_, String>(2)?,
                "quality": row.get::<_, String>(3)?,
                "duration_seconds": row.get::<_, f64>(4)?,
                "in_seconds": row.get::<_, f64>(5)?,
                "out_seconds": row.get::<_, f64>(6)?,
                "cover_path": row.get::<_, String>(7)?,
                "out_cover_path": row.get::<_, String>(8)?,
                "in_tc": row.get::<_, String>(9)?,
                "out_tc": row.get::<_, String>(10)?,
                "description": row.get::<_, String>(11)?,
                "category_key": row.get::<_, String>(12)?,
                "fps": row.get::<_, f64>(13)?,
                "in_frame": row.get::<_, i64>(14)?,
                "out_frame": row.get::<_, i64>(15)?,
                "duration_frames": row.get::<_, i64>(16)?,
                "duration_label": row.get::<_, String>(17)?,
                "duration_color_key": row.get::<_, String>(18)?,
                "created_at": row.get::<_, Option<String>>(19)?,
            }))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

pub fn add_virtual_shot(
    paths: &ProjectPaths,
    project_id: &str,
    clip_id: &str,
    in_seconds: f64,
    out_seconds: f64,
) -> Result<Value, String> {
    if out_seconds <= in_seconds {
        return Err("OUT mora biti nakon IN".into());
    }
    if super::ingest_db::proxy_path_for_clip(paths, project_id, clip_id).is_none() {
        return Err(format!("Klip '{clip_id}' nije uvezen u ingest"));
    }
    let fps = fps_for_clip(paths, project_id, clip_id);
    let in_r = round3(snap_seconds_to_frame(in_seconds, fps));
    let out_r = round3(snap_seconds_to_frame(out_seconds, fps));
    if out_r <= in_r {
        return Err("OUT mora biti najmanje jedan frame nakon IN".into());
    }
    let duration = round3(out_r - in_r);
    let in_frame = seconds_to_frame(in_r, fps);
    let out_frame = seconds_to_frame(out_r, fps);
    let duration_frames = (out_frame - in_frame).max(0);
    let duration_label = seconds_frames_label_from_frames(duration_frames, fps);
    let duration_color_key = duration_color_key_from_frames(duration_frames, fps);
    let shot_id = format!(
        "{}_shot_{}",
        clip_id.replace(|c: char| !c.is_ascii_alphanumeric(), "_"),
        uuid::Uuid::new_v4().simple()
    );
    let now = now_str();
    let (cover, out_cover) =
        super::virtual_shots::write_shot_covers(paths, project_id, &shot_id, clip_id, in_r, out_r)?;
    let in_tc = seconds_to_timecode(in_r, fps);
    let out_tc = seconds_to_timecode(out_r, fps);
    let description = "Ručno označen virtualni kadar.";
    let category_key = "manual_cut";
    let conn = open_db(paths, project_id)?;
    conn.execute(
        "INSERT INTO virtual_shots
            (shot_id, clip_id, source, quality, duration_seconds, in_seconds, out_seconds,
             fps, in_frame, out_frame, duration_frames, duration_label, duration_color_key,
             cover_path, out_cover_path, in_tc, out_tc, description, category_key, data_json,
             created_at, updated_at)
         VALUES (?1, ?2, 'manual', 'ok', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11,
                 ?12, ?13, ?14, ?15, ?16, ?17, '{}', ?18, ?18)",
        params![
            shot_id,
            clip_id,
            duration,
            in_r,
            out_r,
            fps,
            in_frame,
            out_frame,
            duration_frames,
            duration_label,
            duration_color_key,
            cover.to_string_lossy(),
            out_cover.to_string_lossy(),
            in_tc,
            out_tc,
            description,
            category_key,
            now,
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(json!({
        "id": shot_id,
        "shot_id": shot_id,
        "clip_id": clip_id,
        "in_seconds": in_r,
        "out_seconds": out_r,
        "duration_seconds": duration,
        "fps": fps,
        "in_frame": in_frame,
        "out_frame": out_frame,
        "duration_frames": duration_frames,
        "duration_label": duration_label,
        "duration_color_key": duration_color_key,
        "source": "manual",
        "quality": "ok",
        "cover_path": cover.to_string_lossy(),
        "out_cover_path": out_cover.to_string_lossy(),
        "in_tc": in_tc,
        "out_tc": out_tc,
    }))
}

pub fn update_virtual_shot(
    paths: &ProjectPaths,
    project_id: &str,
    shot_id: &str,
    in_seconds: f64,
    out_seconds: f64,
) -> Result<Value, String> {
    let conn = open_db(paths, project_id)?;
    let clip_id: String = conn
        .query_row(
            "SELECT clip_id FROM virtual_shots WHERE shot_id = ?1",
            params![shot_id.trim()],
            |row| row.get(0),
        )
        .map_err(|_| format!("Virtualni kadar '{}' nije pronađen", shot_id.trim()))?;
    let fps = fps_for_clip(paths, project_id, &clip_id);
    let in_r = round3(snap_seconds_to_frame(in_seconds, fps));
    let out_r = round3(snap_seconds_to_frame(out_seconds, fps));
    if out_r <= in_r {
        return Err("OUT mora biti najmanje jedan frame nakon IN".into());
    }
    let in_frame = seconds_to_frame(in_r, fps);
    let out_frame = seconds_to_frame(out_r, fps);
    let duration_frames = out_frame - in_frame;
    let duration = round3(out_r - in_r);
    let duration_label = seconds_frames_label_from_frames(duration_frames, fps);
    let duration_color_key = duration_color_key_from_frames(duration_frames, fps);
    let (cover, out_cover) =
        super::virtual_shots::write_shot_covers(paths, project_id, shot_id, &clip_id, in_r, out_r)?;
    let in_tc = seconds_to_timecode(in_r, fps);
    let out_tc = seconds_to_timecode(out_r, fps);
    conn.execute(
        "UPDATE virtual_shots
         SET duration_seconds = ?1, in_seconds = ?2, out_seconds = ?3,
             fps = ?4, in_frame = ?5, out_frame = ?6, duration_frames = ?7,
             duration_label = ?8, duration_color_key = ?9,
             cover_path = ?10, out_cover_path = ?11, in_tc = ?12, out_tc = ?13,
             updated_at = ?14
         WHERE shot_id = ?15",
        params![
            duration,
            in_r,
            out_r,
            fps,
            in_frame,
            out_frame,
            duration_frames,
            duration_label,
            duration_color_key,
            cover.to_string_lossy(),
            out_cover.to_string_lossy(),
            in_tc,
            out_tc,
            now_str(),
            shot_id.trim(),
        ],
    )
    .map_err(|e| e.to_string())?;
    list_virtual_shots(paths, project_id)?
        .into_iter()
        .find(|shot| shot.get("id").and_then(Value::as_str) == Some(shot_id.trim()))
        .ok_or_else(|| "Ažurirani virtualni kadar nije pronađen".into())
}

fn round3(v: f64) -> f64 {
    (v * 1000.0).round() / 1000.0
}

fn fps_for_clip(paths: &ProjectPaths, project_id: &str, clip_id: &str) -> f64 {
    read_imported_clips(paths, project_id)
        .ok()
        .and_then(|clips| {
            clips
                .into_iter()
                .find(|clip| clip.get("clip_id").and_then(|v| v.as_str()) == Some(clip_id))
                .and_then(|clip| clip.get("fps").and_then(|v| v.as_f64()))
        })
        .map(normalize_fps)
        .unwrap_or(25.0)
}

pub fn pool_summary(clips: &[Value]) -> Value {
    json!({
        "total": clips.len(),
        "discovered": clips.iter().filter(|c| c.get("discovered").and_then(|v| v.as_bool()).unwrap_or(false)).count(),
        "validated": clips.iter().filter(|c| c.get("validated").and_then(|v| v.as_bool()).unwrap_or(false)).count(),
        "transferred": clips.iter().filter(|c| c.get("transferred").and_then(|v| v.as_bool()).unwrap_or(false)).count(),
        "transcribed": clips.iter().filter(|c| c.get("has_transcript").and_then(|v| v.as_bool()).unwrap_or(false)).count(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::db::{open_project, ProjectPaths};

    fn test_paths(base: &std::path::Path) -> ProjectPaths {
        ProjectPaths {
            data_dir: base.join("data"),
            projects_root: base.join("projects"),
            seed_path: base.join("seed.json"),
        }
    }

    #[test]
    fn workflow_state_json_migrates_to_typed_tables_and_clears() {
        let base = std::env::temp_dir().join(format!(
            "qnc_pool_workflow_json_test_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        let paths = test_paths(&base);
        let project_id = "pool_proj";
        let conn = open_project(&paths, project_id).unwrap();
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS media_pool_workflow (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                current_clip_id TEXT NOT NULL DEFAULT '',
                mark_in_sec REAL,
                mark_out_sec REAL,
                active_virtual_shot_id TEXT NOT NULL DEFAULT '',
                state_json TEXT NOT NULL DEFAULT '{}',
                updated_at TEXT
            );",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO media_pool_workflow (id, state_json) VALUES (1, ?1)",
            params![json!({
                "selected_clip_ids": ["clip_a", "clip_b"],
                "current_clip_id": "clip_a",
                "playhead_frame": 50,
                "playhead_fps": 25.0,
                "mark_in_sec": 1.25,
                "mark_out_sec": 3.5,
                "active_virtual_shot_id": "shot_a"
            })
            .to_string()],
        )
        .unwrap();
        drop(conn);

        let conn = open_db(&paths, project_id).unwrap();
        let row: (
            String,
            i64,
            f64,
            String,
            f64,
            Option<f64>,
            Option<f64>,
            String,
            String,
        ) = conn
            .query_row(
                "SELECT current_clip_id, playhead_frame, playhead_sec, playhead_tc, playhead_fps,
                        mark_in_sec, mark_out_sec, active_virtual_shot_id, state_json
                 FROM media_pool_workflow WHERE id = 1",
                [],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                        r.get(7)?,
                        r.get(8)?,
                    ))
                },
            )
            .unwrap();
        assert_eq!(row.0, "clip_a");
        assert_eq!(row.1, 50);
        assert!((row.2 - 2.0).abs() < 0.001);
        assert_eq!(row.3, "00:00:02:00");
        assert!((row.4 - 25.0).abs() < 0.001);
        assert_eq!(row.5, Some(1.25));
        assert_eq!(row.6, Some(3.5));
        assert_eq!(row.7, "shot_a");
        assert_eq!(row.8, "{}");
        let selected: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM media_pool_workflow_selection",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(selected, 2);

        let _ = std::fs::remove_dir_all(&base);
    }
}
