use std::collections::BTreeSet;

use rusqlite::{params, Connection};
use serde_json::{json, Map, Value};

use crate::filmstrip::clip_filmstrip_snapshot;

use crate::frame_time::{
    duration_color_key_from_frames, duration_frames, frame_to_seconds,
    seconds_frames_label_from_frames, seconds_to_frame, seconds_to_timecode, snap_seconds_to_frame,
};
use crate::project::db::{now_str, open_project, ProjectPaths};

use super::covers::{
    covers_snapshot, create_cover as create_cover_row, delete_cover as delete_cover_row,
    ensure_cover_schema, select_cover as select_cover_row, update_cover as update_cover_row,
};
use super::markers::{
    create_marker as create_marker_row, delete_marker as delete_marker_row,
    delete_markers_for_part, ensure_marker_schema, ensure_materialized_slots,
    finalize_qstory_mutation, marker_slots_snapshot, markers_snapshot,
    move_marker as move_marker_row, resolve_marker_timeline_sec,
    select_marker_slot as select_marker_slot_row, timeline_duration_from_parts,
    update_marker as update_marker_row, TIMELINE_EPS,
};

#[derive(Default)]
pub(crate) struct QStoryRow {
    selected_part_id: String,
    selected_shot_id: String,
    pub(crate) selected_slot_id: String,
    pub(crate) selected_cover_id: String,
    draft_updated_at: String,
    committed_at: String,
    _updated_at: String,
}

#[derive(Clone)]
pub(crate) struct QStoryPartRow {
    pub(crate) part_id: String,
    kind: String,
    sort_index: i64,
    title: String,
    text: String,
    clip_id: String,
    virtual_shot_id: String,
    in_tc: String,
    out_tc: String,
    pub(crate) in_seconds: Option<f64>,
    pub(crate) out_seconds: Option<f64>,
    pub(crate) fps: f64,
    in_frame: i64,
    out_frame: i64,
    duration_frames: i64,
    duration_label: String,
    duration_color_key: String,
    created_at: String,
    updated_at: String,
}

fn new_part_id() -> String {
    format!("part_{}", uuid::Uuid::new_v4().simple())
}

fn ensure_schema(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS qstory_state (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            selected_part_id TEXT NOT NULL DEFAULT '',
            selected_shot_id TEXT NOT NULL DEFAULT '',
            draft_updated_at TEXT,
            committed_at TEXT,
            updated_at TEXT
        );
        CREATE TABLE IF NOT EXISTS qstory_parts (
            part_id TEXT PRIMARY KEY,
            kind TEXT NOT NULL,
            sort_index INTEGER NOT NULL,
            title TEXT NOT NULL DEFAULT '',
            text TEXT NOT NULL DEFAULT '',
            clip_id TEXT NOT NULL DEFAULT '',
            virtual_shot_id TEXT NOT NULL DEFAULT '',
            in_tc TEXT NOT NULL DEFAULT '',
            out_tc TEXT NOT NULL DEFAULT '',
            in_seconds REAL,
            out_seconds REAL,
            fps REAL NOT NULL DEFAULT 25,
            in_frame INTEGER NOT NULL DEFAULT 0,
            out_frame INTEGER NOT NULL DEFAULT 0,
            duration_frames INTEGER NOT NULL DEFAULT 0,
            duration_label TEXT NOT NULL DEFAULT '',
            duration_color_key TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_qstory_parts_sort ON qstory_parts(sort_index);",
    )?;
    ensure_marker_schema(conn)?;
    ensure_cover_schema(conn)?;
    migrate_qstory_part_frame_columns(conn)?;
    Ok(())
}

fn column_exists(conn: &Connection, table: &str, column: &str) -> rusqlite::Result<bool> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let rows = stmt.query_map([], |row| row.get::<_, String>(1))?;
    for name in rows {
        if name? == column {
            return Ok(true);
        }
    }
    Ok(false)
}

fn migrate_qstory_part_frame_columns(conn: &Connection) -> rusqlite::Result<()> {
    for (column, sql_type) in [
        ("fps", "REAL NOT NULL DEFAULT 25"),
        ("in_frame", "INTEGER NOT NULL DEFAULT 0"),
        ("out_frame", "INTEGER NOT NULL DEFAULT 0"),
        ("duration_frames", "INTEGER NOT NULL DEFAULT 0"),
        ("duration_label", "TEXT NOT NULL DEFAULT ''"),
        ("duration_color_key", "TEXT NOT NULL DEFAULT ''"),
    ] {
        if !column_exists(conn, "qstory_parts", column)? {
            conn.execute(
                &format!("ALTER TABLE qstory_parts ADD COLUMN {column} {sql_type}"),
                [],
            )?;
        }
    }
    backfill_qstory_part_duration_colors(conn)?;
    Ok(())
}

fn backfill_qstory_part_duration_colors(conn: &Connection) -> rusqlite::Result<()> {
    let mut stmt = conn.prepare(
        "SELECT part_id, in_seconds, out_seconds, fps, duration_frames
         FROM qstory_parts
         WHERE duration_color_key = ''",
    )?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<f64>>(1)?,
                r.get::<_, Option<f64>>(2)?,
                r.get::<_, f64>(3)?,
                r.get::<_, i64>(4)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for (part_id, in_seconds, out_seconds, fps, stored_frames) in rows {
        let frames = if stored_frames > 0 {
            stored_frames
        } else {
            duration_frames(in_seconds.unwrap_or(0.0), out_seconds.unwrap_or(0.0), fps)
        };
        let color_key = duration_color_key_from_frames(frames, fps);
        conn.execute(
            "UPDATE qstory_parts SET duration_color_key = ?1 WHERE part_id = ?2",
            params![color_key, part_id],
        )?;
    }
    Ok(())
}

fn ensure_row(conn: &Connection) -> rusqlite::Result<()> {
    ensure_schema(conn)?;
    conn.execute(
        "INSERT INTO qstory_state (id) VALUES (1) ON CONFLICT(id) DO NOTHING",
        [],
    )?;
    Ok(())
}

pub(crate) fn read_row(conn: &Connection) -> rusqlite::Result<QStoryRow> {
    ensure_row(conn)?;
    conn.query_row(
        "SELECT selected_part_id, selected_shot_id,
                COALESCE(selected_slot_id, ''), COALESCE(selected_cover_id, ''),
                COALESCE(draft_updated_at, ''), COALESCE(committed_at, ''),
                COALESCE(updated_at, '')
         FROM qstory_state WHERE id = 1",
        [],
        |r| {
            Ok(QStoryRow {
                selected_part_id: r.get(0)?,
                selected_shot_id: r.get(1)?,
                selected_slot_id: r.get(2)?,
                selected_cover_id: r.get(3)?,
                draft_updated_at: r.get(4)?,
                committed_at: r.get(5)?,
                _updated_at: r.get(6)?,
            })
        },
    )
}

pub(crate) fn touch_draft(conn: &Connection) -> rusqlite::Result<()> {
    let now = now_str();
    conn.execute(
        "UPDATE qstory_state SET draft_updated_at = ?1, updated_at = ?1 WHERE id = 1",
        params![now],
    )?;
    Ok(())
}

fn optional_text(value: &str) -> Value {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        Value::Null
    } else {
        Value::String(trimmed.to_string())
    }
}

fn optional_f64(value: Option<f64>) -> Value {
    match value {
        Some(v) => json!(v),
        None => Value::Null,
    }
}

fn validate_kind(kind: &str) -> Result<&str, String> {
    match kind.trim().to_lowercase().as_str() {
        "tonovi" => Ok("tonovi"),
        "offovi" => Ok("offovi"),
        _ => Err(format!("invalid kind: {kind}")),
    }
}

pub(crate) fn list_parts(conn: &Connection) -> rusqlite::Result<Vec<QStoryPartRow>> {
    ensure_schema(conn)?;
    let mut stmt = conn.prepare(
        "SELECT part_id, kind, sort_index, title, text, clip_id, virtual_shot_id,
                in_tc, out_tc, in_seconds, out_seconds,
                fps, in_frame, out_frame, duration_frames, duration_label, duration_color_key,
                created_at, updated_at
         FROM qstory_parts
         ORDER BY sort_index ASC, part_id ASC",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(QStoryPartRow {
            part_id: r.get(0)?,
            kind: r.get(1)?,
            sort_index: r.get(2)?,
            title: r.get(3)?,
            text: r.get(4)?,
            clip_id: r.get(5)?,
            virtual_shot_id: r.get(6)?,
            in_tc: r.get(7)?,
            out_tc: r.get(8)?,
            in_seconds: r.get(9)?,
            out_seconds: r.get(10)?,
            fps: r.get(11)?,
            in_frame: r.get(12)?,
            out_frame: r.get(13)?,
            duration_frames: r.get(14)?,
            duration_label: r.get(15)?,
            duration_color_key: r.get(16)?,
            created_at: r.get(17)?,
            updated_at: r.get(18)?,
        })
    })?;
    rows.collect()
}

fn part_json(row: &QStoryPartRow) -> Value {
    json!({
        "part_id": row.part_id,
        "kind": row.kind,
        "sort_index": row.sort_index,
        "title": row.title,
        "text": row.text,
        "clip_id": row.clip_id,
        "virtual_shot_id": row.virtual_shot_id,
        "in_tc": row.in_tc,
        "out_tc": row.out_tc,
        "in_seconds": optional_f64(row.in_seconds),
        "out_seconds": optional_f64(row.out_seconds),
        "fps": row.fps,
        "in_frame": row.in_frame,
        "out_frame": row.out_frame,
        "duration_frames": row.duration_frames,
        "duration_label": row.duration_label,
        "duration_color_key": row.duration_color_key,
        "created_at": row.created_at,
        "updated_at": row.updated_at,
    })
}

fn snapshot_json(
    paths: &ProjectPaths,
    conn: &Connection,
    project_id: &str,
    row: &QStoryRow,
    parts: &[QStoryPartRow],
) -> rusqlite::Result<Value> {
    let part_values: Vec<Value> = parts.iter().map(part_json).collect();
    let part_count = parts.len();
    let markers = markers_snapshot(conn)?;
    let marker_slots = marker_slots_snapshot(conn)?;
    let covers = covers_snapshot(conn)?;
    let virtual_shots = list_virtual_shots(conn)?;

    let mut clip_ids = BTreeSet::new();
    for part in parts {
        let id = part.clip_id.trim();
        if !id.is_empty() {
            clip_ids.insert(id.to_string());
        }
    }
    for cover in &covers {
        if let Some(id) = cover.get("clip_id").and_then(|v| v.as_str()) {
            let id = id.trim();
            if !id.is_empty() {
                clip_ids.insert(id.to_string());
            }
        }
    }
    let mut filmstrip_clips = Map::new();
    for clip_id in clip_ids {
        filmstrip_clips.insert(
            clip_id.clone(),
            clip_filmstrip_snapshot(paths, project_id, &clip_id),
        );
    }

    Ok(json!({
        "project_id": project_id,
        "selected_part_id": row.selected_part_id,
        "selected_shot_id": row.selected_shot_id,
        "selected_slot_id": row.selected_slot_id,
        "selected_cover_id": row.selected_cover_id,
        "parts": part_values,
        "markers": markers,
        "marker_slots": marker_slots,
        "covers": covers,
        "virtual_shots": virtual_shots,
        "filmstrip_clips": filmstrip_clips,
        "draft_updated_at": optional_text(&row.draft_updated_at),
        "committed_at": optional_text(&row.committed_at),
        "summary": {
            "part_count": part_count,
            "duration_sec": timeline_duration_from_parts(parts),
        },
    }))
}

fn table_exists(conn: &Connection, table: &str) -> rusqlite::Result<bool> {
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
        params![table],
        |r| r.get(0),
    )?;
    Ok(count > 0)
}

fn list_virtual_shots(conn: &Connection) -> rusqlite::Result<Vec<Value>> {
    if !table_exists(conn, "virtual_shots")? {
        return Ok(Vec::new());
    }
    if !column_exists(conn, "virtual_shots", "duration_frames")? {
        let mut stmt = conn.prepare(
            "SELECT shot_id, clip_id, source, quality, duration_seconds, in_seconds, out_seconds,
                    cover_path, out_cover_path, in_tc, out_tc, description, category_key, created_at
             FROM virtual_shots
             ORDER BY created_at, shot_id",
        )?;
        let rows = stmt.query_map([], |row| {
            let in_seconds = row.get::<_, f64>(5)?;
            let out_seconds = row.get::<_, f64>(6)?;
            let fps = 25.0;
            let in_frame = seconds_to_frame(in_seconds, fps);
            let out_frame = seconds_to_frame(out_seconds, fps).max(in_frame);
            let frames = out_frame - in_frame;
            let color_key = duration_color_key_from_frames(frames, fps);
            Ok(json!({
                "id": row.get::<_, String>(0)?,
                "shot_id": row.get::<_, String>(0)?,
                "clip_id": row.get::<_, String>(1)?,
                "source": row.get::<_, String>(2)?,
                "quality": row.get::<_, String>(3)?,
                "duration_seconds": row.get::<_, f64>(4)?,
                "in_seconds": in_seconds,
                "out_seconds": out_seconds,
                "cover_path": row.get::<_, String>(7)?,
                "out_cover_path": row.get::<_, String>(8)?,
                "in_tc": row.get::<_, String>(9)?,
                "out_tc": row.get::<_, String>(10)?,
                "description": row.get::<_, String>(11)?,
                "category_key": row.get::<_, String>(12)?,
                "fps": fps,
                "in_frame": in_frame,
                "out_frame": out_frame,
                "duration_frames": frames,
                "duration_label": seconds_frames_label_from_frames(frames, fps),
                "duration_color_key": color_key,
                "created_at": row.get::<_, Option<String>>(13)?,
            }))
        })?;
        return rows.collect();
    }
    let mut stmt = conn.prepare(
        "SELECT shot_id, clip_id, source, quality, duration_seconds, in_seconds, out_seconds,
                cover_path, out_cover_path, in_tc, out_tc, description, category_key,
                fps, in_frame, out_frame, duration_frames, duration_label, duration_color_key,
                created_at
         FROM virtual_shots
         ORDER BY created_at, shot_id",
    )?;
    let rows = stmt.query_map([], |row| {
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
    })?;
    rows.collect()
}

fn virtual_shot_exists(conn: &Connection, shot_id: &str) -> Result<bool, String> {
    let shot_id = shot_id.trim();
    if shot_id.is_empty() {
        return Ok(false);
    }
    if !table_exists(conn, "virtual_shots").map_err(|e| e.to_string())? {
        return Ok(false);
    }
    let exists: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM virtual_shots WHERE shot_id = ?1",
            params![shot_id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    Ok(exists > 0)
}

fn validate_virtual_shot_id(conn: &Connection, shot_id: &str) -> Result<String, String> {
    let shot_id = shot_id.trim();
    if shot_id.is_empty() {
        return Ok(String::new());
    }
    if !virtual_shot_exists(conn, shot_id)? {
        return Err(format!("virtual shot not found: {shot_id}"));
    }
    Ok(shot_id.to_string())
}

struct QStoryShotForPart {
    shot_id: String,
    clip_id: String,
    in_tc: String,
    out_tc: String,
    in_seconds: f64,
    out_seconds: f64,
    fps: f64,
    in_frame: i64,
    out_frame: i64,
    duration_frames: i64,
    duration_label: String,
    duration_color_key: String,
}

fn get_virtual_shot_for_part(
    conn: &Connection,
    virtual_shot_id: Option<&str>,
) -> Result<Option<QStoryShotForPart>, String> {
    let explicit = virtual_shot_id.map(str::trim).filter(|s| !s.is_empty());
    let shot_id = if let Some(id) = explicit {
        validate_virtual_shot_id(conn, id)?
    } else {
        let row = read_row(conn).map_err(|e| e.to_string())?;
        let selected = row.selected_shot_id.trim();
        if selected.is_empty() {
            return Ok(None);
        }
        validate_virtual_shot_id(conn, selected)?
    };
    if !column_exists(conn, "virtual_shots", "duration_frames").map_err(|e| e.to_string())? {
        let shot = conn
            .query_row(
                "SELECT shot_id, clip_id, in_tc, out_tc, in_seconds, out_seconds
                 FROM virtual_shots WHERE shot_id = ?1",
                params![shot_id],
                |r| {
                    let in_seconds = r.get::<_, f64>(4)?;
                    let out_seconds = r.get::<_, f64>(5)?;
                    let fps = 25.0;
                    let in_frame = seconds_to_frame(in_seconds, fps);
                    let out_frame = seconds_to_frame(out_seconds, fps).max(in_frame);
                    let frames = out_frame - in_frame;
                    let color_key = duration_color_key_from_frames(frames, fps);
                    Ok(QStoryShotForPart {
                        shot_id: r.get(0)?,
                        clip_id: r.get(1)?,
                        in_tc: r.get(2)?,
                        out_tc: r.get(3)?,
                        in_seconds,
                        out_seconds,
                        fps,
                        in_frame,
                        out_frame,
                        duration_frames: frames,
                        duration_label: seconds_frames_label_from_frames(frames, fps),
                        duration_color_key: color_key.to_string(),
                    })
                },
            )
            .map_err(|e| e.to_string())?;
        return Ok(Some(shot));
    }
    let shot = conn
        .query_row(
            "SELECT shot_id, clip_id, in_tc, out_tc, in_seconds, out_seconds,
                    fps, in_frame, out_frame, duration_frames, duration_label, duration_color_key
             FROM virtual_shots WHERE shot_id = ?1",
            params![shot_id],
            |r| {
                Ok(QStoryShotForPart {
                    shot_id: r.get(0)?,
                    clip_id: r.get(1)?,
                    in_tc: r.get(2)?,
                    out_tc: r.get(3)?,
                    in_seconds: r.get(4)?,
                    out_seconds: r.get(5)?,
                    fps: r.get(6)?,
                    in_frame: r.get(7)?,
                    out_frame: r.get(8)?,
                    duration_frames: r.get(9)?,
                    duration_label: r.get(10)?,
                    duration_color_key: r.get(11)?,
                })
            },
        )
        .map_err(|e| e.to_string())?;
    Ok(Some(shot))
}

fn resolve_cover_virtual_shot_id(
    conn: &Connection,
    virtual_shot_id: Option<&str>,
) -> Result<Option<String>, String> {
    let explicit = virtual_shot_id.map(str::trim);
    if let Some(shot_id) = explicit {
        return Ok(Some(validate_virtual_shot_id(conn, shot_id)?));
    }
    let row = read_row(conn).map_err(|e| e.to_string())?;
    let selected = row.selected_shot_id.trim();
    if selected.is_empty() {
        return Ok(None);
    }
    Ok(Some(validate_virtual_shot_id(conn, selected)?))
}

fn get_virtual_shot_for_cover(
    conn: &Connection,
    virtual_shot_id: Option<&str>,
) -> Result<QStoryShotForPart, String> {
    get_virtual_shot_for_part(conn, virtual_shot_id)?
        .ok_or_else(|| "odaberi virtualni kadar za pokrivanje".to_string())
}

fn trim_cover_source_to_slot(
    shot: &QStoryShotForPart,
    slot_duration_sec: f64,
) -> (f64, f64, String, String) {
    let fps = if shot.fps.is_finite() && shot.fps > 0.0 {
        shot.fps
    } else {
        25.0
    };
    let in_frame = shot.in_frame.max(0);
    let shot_frames = if shot.duration_frames > 0 {
        shot.duration_frames
    } else {
        (shot.out_frame - shot.in_frame).max(1)
    };
    let slot_frames = seconds_to_frame(slot_duration_sec.max(0.0), fps).max(1);
    let use_frames = shot_frames.min(slot_frames).max(1);
    let out_frame = in_frame + use_frames;
    let in_seconds = frame_to_seconds(in_frame, fps);
    let out_seconds = frame_to_seconds(out_frame, fps);
    let in_tc = if shot.in_tc.trim().is_empty() {
        seconds_to_timecode(in_seconds, fps)
    } else {
        shot.in_tc.clone()
    };
    let out_tc = if use_frames < shot_frames || shot.out_tc.trim().is_empty() {
        seconds_to_timecode(out_seconds, fps)
    } else {
        shot.out_tc.clone()
    };
    (in_seconds, out_seconds, in_tc, out_tc)
}

fn load_snapshot(
    paths: &ProjectPaths,
    conn: &Connection,
    project_id: &str,
) -> rusqlite::Result<Value> {
    ensure_materialized_slots(conn)?;
    let row = read_row(conn)?;
    let parts = list_parts(conn)?;
    snapshot_json(paths, conn, project_id, &row, &parts)
}

pub fn load_state(paths: &ProjectPaths, project_id: &str) -> Result<Value, String> {
    let pid = project_id.trim();
    let conn = open_project(paths, pid).map_err(|e| e.to_string())?;
    load_snapshot(paths, &conn, pid).map_err(|e| e.to_string())
}

fn next_sort_index(conn: &Connection) -> rusqlite::Result<i64> {
    let max_idx: i64 = conn.query_row(
        "SELECT COALESCE(MAX(sort_index), -1) FROM qstory_parts",
        [],
        |r| r.get(0),
    )?;
    Ok(max_idx + 1)
}

fn set_selected_part_id(conn: &Connection, part_id: &str) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE qstory_state SET selected_part_id = ?1 WHERE id = 1",
        params![part_id],
    )?;
    Ok(())
}

fn part_exists(conn: &Connection, part_id: &str) -> rusqlite::Result<bool> {
    let n: i64 = conn.query_row(
        "SELECT COUNT(*) FROM qstory_parts WHERE part_id = ?1",
        params![part_id],
        |r| r.get(0),
    )?;
    Ok(n > 0)
}

fn resolve_selection_after_delete(
    conn: &Connection,
    deleted_id: &str,
    deleted_sort: i64,
) -> rusqlite::Result<String> {
    let row = read_row(conn)?;
    if row.selected_part_id != deleted_id {
        return Ok(row.selected_part_id);
    }
    let neighbor: Option<String> = conn
        .query_row(
            "SELECT part_id FROM qstory_parts
             WHERE part_id != ?1
             ORDER BY ABS(sort_index - ?2) ASC, sort_index ASC
             LIMIT 1",
            params![deleted_id, deleted_sort],
            |r| r.get(0),
        )
        .ok();
    Ok(neighbor.unwrap_or_default())
}

pub fn create_part(
    paths: &ProjectPaths,
    project_id: &str,
    kind: &str,
    virtual_shot_id: Option<&str>,
) -> Result<Value, String> {
    let pid = project_id.trim();
    let kind = validate_kind(kind)?;
    let conn = open_project(paths, pid).map_err(|e| e.to_string())?;
    ensure_row(&conn).map_err(|e| e.to_string())?;
    let shot = get_virtual_shot_for_part(&conn, virtual_shot_id)?;
    let part_id = new_part_id();
    let now = now_str();
    let sort_index = next_sort_index(&conn).map_err(|e| e.to_string())?;
    let shot_id = shot.as_ref().map(|s| s.shot_id.as_str()).unwrap_or("");
    let clip_id = shot.as_ref().map(|s| s.clip_id.as_str()).unwrap_or("");
    let in_tc = shot.as_ref().map(|s| s.in_tc.as_str()).unwrap_or("");
    let out_tc = shot.as_ref().map(|s| s.out_tc.as_str()).unwrap_or("");
    let in_seconds = shot.as_ref().map(|s| s.in_seconds);
    let out_seconds = shot.as_ref().map(|s| s.out_seconds);
    let fps = shot.as_ref().map(|s| s.fps).unwrap_or(25.0);
    let in_frame = shot.as_ref().map(|s| s.in_frame).unwrap_or(0);
    let out_frame = shot.as_ref().map(|s| s.out_frame).unwrap_or(0);
    let duration_frames = shot.as_ref().map(|s| s.duration_frames).unwrap_or_else(|| {
        duration_frames(in_seconds.unwrap_or(0.0), out_seconds.unwrap_or(0.0), fps)
    });
    let duration_label = shot
        .as_ref()
        .map(|s| s.duration_label.clone())
        .unwrap_or_else(|| seconds_frames_label_from_frames(duration_frames, fps));
    let duration_color_key = shot
        .as_ref()
        .map(|s| s.duration_color_key.clone())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| duration_color_key_from_frames(duration_frames, fps).to_string());
    conn.execute(
        "INSERT INTO qstory_parts
            (part_id, kind, sort_index, title, text, clip_id, virtual_shot_id,
             in_tc, out_tc, in_seconds, out_seconds,
             fps, in_frame, out_frame, duration_frames, duration_label, duration_color_key,
             created_at, updated_at)
         VALUES (?1, ?2, ?3, '', '', ?4, ?5, ?6, ?7, ?8, ?9,
                 ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?16)",
        params![
            part_id,
            kind,
            sort_index,
            clip_id,
            shot_id,
            in_tc,
            out_tc,
            in_seconds,
            out_seconds,
            fps,
            in_frame,
            out_frame,
            duration_frames,
            duration_label,
            duration_color_key,
            now,
        ],
    )
    .map_err(|e| e.to_string())?;
    set_selected_part_id(&conn, &part_id).map_err(|e| e.to_string())?;
    finalize_qstory_mutation(&conn).map_err(|e| e.to_string())?;
    load_snapshot(paths, &conn, pid).map_err(|e| e.to_string())
}

pub fn update_part(
    paths: &ProjectPaths,
    project_id: &str,
    part_id: &str,
    title: Option<&str>,
    text: Option<&str>,
    kind: Option<&str>,
) -> Result<Value, String> {
    let pid = project_id.trim();
    let part_id = part_id.trim();
    if part_id.is_empty() {
        return Err("part_id required".into());
    }
    let conn = open_project(paths, pid).map_err(|e| e.to_string())?;
    if !part_exists(&conn, part_id).map_err(|e| e.to_string())? {
        return Err(format!("part not found: {part_id}"));
    }
    let now = now_str();
    if let Some(k) = kind {
        let k = validate_kind(k)?;
        conn.execute(
            "UPDATE qstory_parts SET kind = ?1, updated_at = ?2 WHERE part_id = ?3",
            params![k, now, part_id],
        )
        .map_err(|e| e.to_string())?;
    }
    if title.is_some() || text.is_some() {
        let title = title.unwrap_or("");
        let text = text.unwrap_or("");
        conn.execute(
            "UPDATE qstory_parts SET title = ?1, text = ?2, updated_at = ?3 WHERE part_id = ?4",
            params![title, text, now, part_id],
        )
        .map_err(|e| e.to_string())?;
    }
    finalize_qstory_mutation(&conn).map_err(|e| e.to_string())?;
    load_snapshot(paths, &conn, pid).map_err(|e| e.to_string())
}

fn get_part_row(conn: &Connection, part_id: &str) -> Result<QStoryPartRow, String> {
    list_parts(conn)
        .map_err(|e| e.to_string())?
        .into_iter()
        .find(|p| p.part_id == part_id)
        .ok_or_else(|| format!("part not found: {part_id}"))
}

fn apply_part_source_trim(
    conn: &Connection,
    part_id: &str,
    in_seconds: f64,
    out_seconds: f64,
) -> Result<(), String> {
    let part = get_part_row(conn, part_id)?;
    let fps = part.fps;
    let in_sec = snap_seconds_to_frame(in_seconds.max(0.0), fps);
    let out_sec = snap_seconds_to_frame(out_seconds.max(0.0), fps);
    if out_sec <= in_sec {
        return Err("OUT mora biti poslije IN".into());
    }
    let in_frame = seconds_to_frame(in_sec, fps);
    let out_frame = seconds_to_frame(out_sec, fps);
    let duration_frames = (out_frame - in_frame).max(0);
    let in_tc = seconds_to_timecode(in_sec, fps);
    let out_tc = seconds_to_timecode(out_sec, fps);
    let duration_label = seconds_frames_label_from_frames(duration_frames, fps);
    let duration_color_key = duration_color_key_from_frames(duration_frames, fps).to_string();
    let now = now_str();
    conn.execute(
        "UPDATE qstory_parts SET in_seconds = ?1, out_seconds = ?2, in_tc = ?3, out_tc = ?4,
         in_frame = ?5, out_frame = ?6, duration_frames = ?7, duration_label = ?8,
         duration_color_key = ?9, updated_at = ?10 WHERE part_id = ?11",
        params![
            in_sec,
            out_sec,
            in_tc,
            out_tc,
            in_frame,
            out_frame,
            duration_frames,
            duration_label,
            duration_color_key,
            now,
            part_id,
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn set_part_mark_in(
    paths: &ProjectPaths,
    project_id: &str,
    part_id: &str,
    local_sec: f64,
    source_sec: Option<f64>,
) -> Result<Value, String> {
    let pid = project_id.trim();
    let part_id = part_id.trim();
    if part_id.is_empty() {
        return Err("part_id required".into());
    }
    let conn = open_project(paths, pid).map_err(|e| e.to_string())?;
    let part = get_part_row(&conn, part_id)?;
    let current_in = part.in_seconds.unwrap_or(0.0);
    let current_out = part.out_seconds.unwrap_or(current_in + 3.0);
    let new_in = if let Some(source) = source_sec {
        source.max(0.0)
    } else {
        let span = (current_out - current_in).max(0.0);
        let local = if span > TIMELINE_EPS {
            local_sec.max(0.0).min(span)
        } else {
            0.0
        };
        current_in + local
    };
    apply_part_source_trim(&conn, part_id, new_in, current_out)?;
    finalize_qstory_mutation(&conn).map_err(|e| e.to_string())?;
    load_snapshot(paths, &conn, pid).map_err(|e| e.to_string())
}

pub fn set_part_mark_out(
    paths: &ProjectPaths,
    project_id: &str,
    part_id: &str,
    local_sec: f64,
    source_sec: Option<f64>,
) -> Result<Value, String> {
    let pid = project_id.trim();
    let part_id = part_id.trim();
    if part_id.is_empty() {
        return Err("part_id required".into());
    }
    let conn = open_project(paths, pid).map_err(|e| e.to_string())?;
    let part = get_part_row(&conn, part_id)?;
    let current_in = part.in_seconds.unwrap_or(0.0);
    let current_out = part.out_seconds.unwrap_or(current_in + 3.0);
    let new_out = if let Some(source) = source_sec {
        source.max(0.0)
    } else {
        let span = (current_out - current_in).max(0.0);
        let local = if span > TIMELINE_EPS {
            local_sec.max(0.0).min(span)
        } else {
            0.0
        };
        current_in + local
    };
    apply_part_source_trim(&conn, part_id, current_in, new_out)?;
    finalize_qstory_mutation(&conn).map_err(|e| e.to_string())?;
    load_snapshot(paths, &conn, pid).map_err(|e| e.to_string())
}

pub fn delete_part(paths: &ProjectPaths, project_id: &str, part_id: &str) -> Result<Value, String> {
    let pid = project_id.trim();
    let part_id = part_id.trim();
    if part_id.is_empty() {
        return Err("part_id required".into());
    }
    let conn = open_project(paths, pid).map_err(|e| e.to_string())?;
    let deleted_sort: i64 = conn
        .query_row(
            "SELECT sort_index FROM qstory_parts WHERE part_id = ?1",
            params![part_id],
            |r| r.get(0),
        )
        .map_err(|_| format!("part not found: {part_id}"))?;
    conn.execute(
        "DELETE FROM qstory_parts WHERE part_id = ?1",
        params![part_id],
    )
    .map_err(|e| e.to_string())?;
    delete_markers_for_part(&conn, part_id).map_err(|e| e.to_string())?;
    let next_selected =
        resolve_selection_after_delete(&conn, part_id, deleted_sort).map_err(|e| e.to_string())?;
    set_selected_part_id(&conn, &next_selected).map_err(|e| e.to_string())?;
    let parts = list_parts(&conn).map_err(|e| e.to_string())?;
    for (idx, part) in parts.iter().enumerate() {
        conn.execute(
            "UPDATE qstory_parts SET sort_index = ?1 WHERE part_id = ?2",
            params![idx as i64, part.part_id],
        )
        .map_err(|e| e.to_string())?;
    }
    finalize_qstory_mutation(&conn).map_err(|e| e.to_string())?;
    load_snapshot(paths, &conn, pid).map_err(|e| e.to_string())
}

pub fn reorder_part(
    paths: &ProjectPaths,
    project_id: &str,
    part_id: &str,
    direction: &str,
) -> Result<Value, String> {
    let pid = project_id.trim();
    let part_id = part_id.trim();
    if part_id.is_empty() {
        return Err("part_id required".into());
    }
    let dir = direction.trim().to_lowercase();
    if dir != "up" && dir != "down" {
        return Err(format!("invalid direction: {direction}"));
    }
    let conn = open_project(paths, pid).map_err(|e| e.to_string())?;
    let mut parts = list_parts(&conn).map_err(|e| e.to_string())?;
    let idx = parts
        .iter()
        .position(|p| p.part_id == part_id)
        .ok_or_else(|| format!("part not found: {part_id}"))?;
    let swap_with = if dir == "up" {
        if idx == 0 {
            return load_snapshot(paths, &conn, pid).map_err(|e| e.to_string());
        }
        idx - 1
    } else if idx + 1 >= parts.len() {
        return load_snapshot(paths, &conn, pid).map_err(|e| e.to_string());
    } else {
        idx + 1
    };
    parts.swap(idx, swap_with);
    for (i, part) in parts.iter().enumerate() {
        conn.execute(
            "UPDATE qstory_parts SET sort_index = ?1, updated_at = ?2 WHERE part_id = ?3",
            params![i as i64, now_str(), part.part_id],
        )
        .map_err(|e| e.to_string())?;
    }
    finalize_qstory_mutation(&conn).map_err(|e| e.to_string())?;
    load_snapshot(paths, &conn, pid).map_err(|e| e.to_string())
}

pub fn select_part(paths: &ProjectPaths, project_id: &str, part_id: &str) -> Result<Value, String> {
    let pid = project_id.trim();
    let part_id = part_id.trim();
    if part_id.is_empty() {
        return Err("part_id required".into());
    }
    let conn = open_project(paths, pid).map_err(|e| e.to_string())?;
    if !part_exists(&conn, part_id).map_err(|e| e.to_string())? {
        return Err(format!("part not found: {part_id}"));
    }
    set_selected_part_id(&conn, part_id).map_err(|e| e.to_string())?;
    touch_draft(&conn).map_err(|e| e.to_string())?;
    load_snapshot(paths, &conn, pid).map_err(|e| e.to_string())
}

pub fn select_shot(
    paths: &ProjectPaths,
    project_id: &str,
    virtual_shot_id: &str,
) -> Result<Value, String> {
    let pid = project_id.trim();
    let shot_id = virtual_shot_id.trim();
    let conn = open_project(paths, pid).map_err(|e| e.to_string())?;
    if shot_id.is_empty() {
        conn.execute(
            "UPDATE qstory_state SET selected_shot_id = '' WHERE id = 1",
            [],
        )
        .map_err(|e| e.to_string())?;
        touch_draft(&conn).map_err(|e| e.to_string())?;
        return load_snapshot(paths, &conn, pid).map_err(|e| e.to_string());
    }
    if !virtual_shot_exists(&conn, shot_id)? {
        return Err(format!("virtual shot not found: {shot_id}"));
    }
    conn.execute(
        "UPDATE qstory_state SET selected_shot_id = ?1 WHERE id = 1",
        params![shot_id],
    )
    .map_err(|e| e.to_string())?;
    touch_draft(&conn).map_err(|e| e.to_string())?;
    load_snapshot(paths, &conn, pid).map_err(|e| e.to_string())
}

pub fn create_marker(
    paths: &ProjectPaths,
    project_id: &str,
    timeline_sec: Option<f64>,
    part_id: Option<&str>,
    label: Option<&str>,
    local_sec: Option<f64>,
) -> Result<Value, String> {
    let pid = project_id.trim();
    let conn = open_project(paths, pid).map_err(|e| e.to_string())?;
    let parts = list_parts(&conn).map_err(|e| e.to_string())?;
    let (resolved_sec, origin_part_id, origin_local_sec) =
        resolve_marker_timeline_sec(&parts, timeline_sec, part_id, local_sec)?;
    let origin_part = if origin_part_id.is_empty() {
        None
    } else {
        Some(origin_part_id.as_str())
    };
    create_marker_row(&conn, resolved_sec, label, origin_part, origin_local_sec)?;
    load_snapshot(paths, &conn, pid).map_err(|e| e.to_string())
}

pub fn delete_marker(
    paths: &ProjectPaths,
    project_id: &str,
    marker_id: &str,
) -> Result<Value, String> {
    let pid = project_id.trim();
    let conn = open_project(paths, pid).map_err(|e| e.to_string())?;
    delete_marker_row(&conn, marker_id)?;
    load_snapshot(paths, &conn, pid).map_err(|e| e.to_string())
}

pub fn move_marker(
    paths: &ProjectPaths,
    project_id: &str,
    marker_id: &str,
    direction: &str,
) -> Result<Value, String> {
    let pid = project_id.trim();
    let conn = open_project(paths, pid).map_err(|e| e.to_string())?;
    move_marker_row(&conn, marker_id, direction)?;
    load_snapshot(paths, &conn, pid).map_err(|e| e.to_string())
}

pub fn update_marker(
    paths: &ProjectPaths,
    project_id: &str,
    marker_id: &str,
    timeline_sec: f64,
    label: Option<&str>,
) -> Result<Value, String> {
    let pid = project_id.trim();
    let conn = open_project(paths, pid).map_err(|error| error.to_string())?;
    update_marker_row(&conn, marker_id, timeline_sec, label)?;
    load_snapshot(paths, &conn, pid).map_err(|error| error.to_string())
}

pub fn select_marker_slot(
    paths: &ProjectPaths,
    project_id: &str,
    slot_id: &str,
) -> Result<Value, String> {
    let pid = project_id.trim();
    let conn = open_project(paths, pid).map_err(|e| e.to_string())?;
    select_marker_slot_row(&conn, slot_id)?;
    load_snapshot(paths, &conn, pid).map_err(|e| e.to_string())
}

pub fn create_cover(
    paths: &ProjectPaths,
    project_id: &str,
    slot_id: &str,
    clip_id: Option<&str>,
    virtual_shot_id: Option<&str>,
    title: Option<&str>,
    note: Option<&str>,
) -> Result<Value, String> {
    let pid = project_id.trim();
    let conn = open_project(paths, pid).map_err(|e| e.to_string())?;
    ensure_materialized_slots(&conn).map_err(|e| e.to_string())?;
    let shot = get_virtual_shot_for_cover(&conn, virtual_shot_id)?;
    let slot = super::markers::get_slot_by_id(&conn, slot_id)?;
    let (cover_in_seconds, cover_out_seconds, cover_in_tc, cover_out_tc) =
        trim_cover_source_to_slot(&shot, slot.duration_sec);
    let clip_id = clip_id
        .filter(|v| !v.trim().is_empty())
        .unwrap_or(shot.clip_id.as_str());
    create_cover_row(
        &conn,
        slot_id,
        Some(clip_id),
        Some(shot.shot_id.as_str()),
        Some(cover_in_tc.as_str()),
        Some(cover_out_tc.as_str()),
        Some(cover_in_seconds),
        Some(cover_out_seconds),
        title,
        note,
    )?;
    load_snapshot(paths, &conn, pid).map_err(|e| e.to_string())
}

pub fn update_cover(
    paths: &ProjectPaths,
    project_id: &str,
    cover_id: &str,
    title: Option<&str>,
    note: Option<&str>,
    clip_id: Option<&str>,
    virtual_shot_id: Option<&str>,
) -> Result<Value, String> {
    let pid = project_id.trim();
    let conn = open_project(paths, pid).map_err(|e| e.to_string())?;
    let resolved_virtual_shot_id = if virtual_shot_id.is_some() {
        resolve_cover_virtual_shot_id(&conn, virtual_shot_id)?
    } else {
        None
    };
    update_cover_row(
        &conn,
        cover_id,
        title,
        note,
        clip_id,
        resolved_virtual_shot_id.as_deref(),
    )?;
    load_snapshot(paths, &conn, pid).map_err(|e| e.to_string())
}

pub fn delete_cover(
    paths: &ProjectPaths,
    project_id: &str,
    cover_id: &str,
) -> Result<Value, String> {
    let pid = project_id.trim();
    let conn = open_project(paths, pid).map_err(|e| e.to_string())?;
    delete_cover_row(&conn, cover_id)?;
    load_snapshot(paths, &conn, pid).map_err(|e| e.to_string())
}

pub fn select_cover(
    paths: &ProjectPaths,
    project_id: &str,
    cover_id: &str,
) -> Result<Value, String> {
    let pid = project_id.trim();
    let conn = open_project(paths, pid).map_err(|e| e.to_string())?;
    select_cover_row(&conn, cover_id)?;
    load_snapshot(paths, &conn, pid).map_err(|e| e.to_string())
}

pub fn commit_qstory(paths: &ProjectPaths, project_id: &str) -> Result<Value, String> {
    let pid = project_id.trim();
    let conn = open_project(paths, pid).map_err(|e| e.to_string())?;
    ensure_row(&conn).map_err(|e| e.to_string())?;
    let now = now_str();
    conn.execute(
        "UPDATE qstory_state SET committed_at = ?1, updated_at = ?1 WHERE id = 1",
        params![now],
    )
    .map_err(|e| e.to_string())?;
    load_snapshot(paths, &conn, pid).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_paths(base: &std::path::Path) -> ProjectPaths {
        ProjectPaths {
            data_dir: base.join("data"),
            projects_root: base.join("projects"),
            seed_path: base.join("seed.json"),
        }
    }

    #[test]
    fn qstory_snapshot_reads_and_selects_virtual_shots_from_project_db() {
        let base = std::env::temp_dir().join(format!(
            "qnc_qstory_virtual_shots_test_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        let paths = test_paths(&base);
        let project_id = "qstory_proj";
        let conn = open_project(&paths, project_id).unwrap();
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS virtual_shots (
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
            );",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO virtual_shots
                (shot_id, clip_id, source, quality, duration_seconds, in_seconds, out_seconds,
                 fps, in_frame, out_frame, duration_frames, duration_label, duration_color_key,
                 in_tc, out_tc, description, category_key, created_at)
             VALUES ('shot_a', 'clip_a', 'manual', 'ok', 2.0, 1.0, 3.0,
                     25.0, 25, 75, 50, '2:00', 'under_3',
                     '00:00:01:00', '00:00:03:00', 'Opis', 'manual_cut', 'epoch_1')",
            [],
        )
        .unwrap();
        drop(conn);

        let state = load_state(&paths, project_id).unwrap();
        let shots = state
            .get("virtual_shots")
            .and_then(|v| v.as_array())
            .unwrap();
        assert_eq!(shots.len(), 1);
        assert_eq!(
            shots[0].get("shot_id").and_then(|v| v.as_str()),
            Some("shot_a")
        );

        let selected = select_shot(&paths, project_id, "shot_a").unwrap();
        assert_eq!(
            selected.get("selected_shot_id").and_then(|v| v.as_str()),
            Some("shot_a")
        );

        let with_part = create_part(&paths, project_id, "tonovi", None).unwrap();
        let part_id = with_part
            .get("selected_part_id")
            .and_then(|v| v.as_str())
            .unwrap()
            .to_string();
        let part = with_part
            .get("parts")
            .and_then(|v| v.as_array())
            .and_then(|parts| parts.first())
            .unwrap();
        assert_eq!(
            part.get("virtual_shot_id").and_then(|v| v.as_str()),
            Some("shot_a")
        );
        assert_eq!(part.get("clip_id").and_then(|v| v.as_str()), Some("clip_a"));
        assert_eq!(part.get("in_seconds").and_then(|v| v.as_f64()), Some(1.0));
        assert_eq!(part.get("out_seconds").and_then(|v| v.as_f64()), Some(3.0));
        assert_eq!(part.get("in_frame").and_then(|v| v.as_i64()), Some(25));
        assert_eq!(part.get("out_frame").and_then(|v| v.as_i64()), Some(75));
        assert_eq!(
            part.get("duration_frames").and_then(|v| v.as_i64()),
            Some(50)
        );
        assert_eq!(
            part.get("duration_label").and_then(|v| v.as_str()),
            Some("2:00")
        );
        assert_eq!(
            part.get("duration_color_key").and_then(|v| v.as_str()),
            Some("under_3")
        );
        let automatic_markers = with_part.get("markers").and_then(Value::as_array).unwrap();
        assert!(automatic_markers.iter().any(|marker| {
            marker.get("marker_role").and_then(Value::as_str) == Some("auto_start")
                && marker.get("timeline_sec").and_then(Value::as_f64) == Some(0.0)
        }));
        assert!(automatic_markers.iter().any(|marker| {
            marker.get("marker_role").and_then(Value::as_str) == Some("auto_end")
                && marker.get("timeline_sec").and_then(Value::as_f64) == Some(2.0)
        }));
        let nudged_in = set_part_mark_in(&paths, project_id, &part_id, 0.0, Some(1.04)).unwrap();
        let nudged_part = nudged_in
            .get("parts")
            .and_then(Value::as_array)
            .and_then(|parts| parts.first())
            .unwrap();
        assert_eq!(
            nudged_part.get("in_frame").and_then(Value::as_i64),
            Some(26)
        );
        let nudged_out = set_part_mark_out(&paths, project_id, &part_id, 0.0, Some(2.96)).unwrap();
        let nudged_part = nudged_out
            .get("parts")
            .and_then(Value::as_array)
            .and_then(|parts| parts.first())
            .unwrap();
        assert_eq!(
            nudged_part.get("out_frame").and_then(Value::as_i64),
            Some(74)
        );
        set_part_mark_in(&paths, project_id, &part_id, 0.0, Some(1.0)).unwrap();
        set_part_mark_out(&paths, project_id, &part_id, 0.0, Some(3.0)).unwrap();
        let with_marker =
            create_marker(&paths, project_id, None, Some(&part_id), None, Some(1.6)).unwrap();
        let marker_id = with_marker
            .get("markers")
            .and_then(|v| v.as_array())
            .and_then(|markers| {
                markers
                    .iter()
                    .find(|marker| marker.get("timeline_sec").and_then(Value::as_f64) == Some(1.6))
            })
            .and_then(|marker| marker.get("marker_id"))
            .and_then(Value::as_str)
            .unwrap()
            .to_string();
        let updated_marker =
            update_marker(&paths, project_id, &marker_id, 1.5, Some("Prijelaz")).unwrap();
        let marker = updated_marker
            .get("markers")
            .and_then(Value::as_array)
            .and_then(|markers| {
                markers.iter().find(|marker| {
                    marker.get("marker_id").and_then(Value::as_str) == Some(marker_id.as_str())
                })
            })
            .unwrap();
        assert_eq!(
            marker.get("timeline_sec").and_then(Value::as_f64),
            Some(1.5)
        );
        assert_eq!(
            marker.get("label").and_then(Value::as_str),
            Some("Prijelaz")
        );
        let start_marker_id = updated_marker
            .get("markers")
            .and_then(Value::as_array)
            .and_then(|markers| {
                markers
                    .iter()
                    .find(|marker| marker.get("timeline_sec").and_then(Value::as_f64) == Some(0.0))
            })
            .and_then(|marker| marker.get("marker_id"))
            .and_then(Value::as_str)
            .unwrap();
        assert!(update_marker(
            &paths,
            project_id,
            start_marker_id,
            0.5,
            Some("Nedopušteno")
        )
        .is_err());
        let with_second_marker =
            create_marker(&paths, project_id, Some(1.8), None, Some("Drugi"), None).unwrap();
        assert!(update_marker(&paths, project_id, &marker_id, 1.8, Some("Kolizija")).is_err());
        let second_marker_id = with_second_marker
            .get("markers")
            .and_then(Value::as_array)
            .and_then(|markers| {
                markers
                    .iter()
                    .find(|marker| marker.get("timeline_sec").and_then(Value::as_f64) == Some(1.8))
            })
            .and_then(|marker| marker.get("marker_id"))
            .and_then(Value::as_str)
            .unwrap();
        delete_marker(&paths, project_id, second_marker_id).unwrap();
        let restored_marker =
            update_marker(&paths, project_id, &marker_id, 1.6, Some("Prijelaz")).unwrap();
        let slot_id = restored_marker
            .get("marker_slots")
            .and_then(|v| v.as_array())
            .and_then(|slots| slots.first())
            .and_then(|slot| slot.get("slot_id"))
            .and_then(|v| v.as_str())
            .unwrap()
            .to_string();
        let with_cover =
            create_cover(&paths, project_id, &slot_id, None, None, None, None).unwrap();
        let cover = with_cover
            .get("covers")
            .and_then(|v| v.as_array())
            .and_then(|covers| covers.first())
            .unwrap();
        let cover_id = cover
            .get("cover_id")
            .and_then(Value::as_str)
            .unwrap()
            .to_string();
        assert_eq!(
            cover.get("virtual_shot_id").and_then(|v| v.as_str()),
            Some("shot_a")
        );
        assert_eq!(
            cover.get("clip_id").and_then(|v| v.as_str()),
            Some("clip_a")
        );
        assert_eq!(cover.get("in_seconds").and_then(|v| v.as_f64()), Some(1.0));
        assert_eq!(cover.get("out_seconds").and_then(|v| v.as_f64()), Some(2.6));
        assert_eq!(
            cover.get("in_tc").and_then(|v| v.as_str()),
            Some("00:00:01:00")
        );
        assert_eq!(
            cover.get("out_tc").and_then(|v| v.as_str()),
            Some("00:00:02:15")
        );
        assert!(update_cover(
            &paths,
            project_id,
            &cover_id,
            None,
            None,
            None,
            Some("missing_shot")
        )
        .is_err());

        let moved_boundary =
            update_marker(&paths, project_id, &marker_id, 1.56, Some("Prijelaz")).unwrap();
        let adapted_cover = moved_boundary
            .get("covers")
            .and_then(Value::as_array)
            .and_then(|covers| {
                covers.iter().find(|cover| {
                    cover.get("cover_id").and_then(Value::as_str) == Some(cover_id.as_str())
                })
            })
            .unwrap();
        assert_eq!(
            adapted_cover
                .get("timeline_start_sec")
                .and_then(Value::as_f64),
            Some(0.0)
        );
        assert_eq!(
            adapted_cover
                .get("timeline_end_sec")
                .and_then(Value::as_f64),
            Some(1.56)
        );
        assert_eq!(
            moved_boundary
                .get("selected_cover_id")
                .and_then(Value::as_str),
            Some(cover_id.as_str())
        );
        assert_eq!(
            moved_boundary
                .get("marker_slots")
                .and_then(Value::as_array)
                .and_then(|slots| slots.first())
                .and_then(|slot| slot.get("slot_id"))
                .and_then(Value::as_str),
            Some(slot_id.as_str())
        );
        let restored_boundary =
            update_marker(&paths, project_id, &marker_id, 1.6, Some("Prijelaz")).unwrap();
        assert_eq!(
            restored_boundary
                .get("covers")
                .and_then(Value::as_array)
                .and_then(|covers| {
                    covers.iter().find(|cover| {
                        cover.get("cover_id").and_then(Value::as_str) == Some(cover_id.as_str())
                    })
                })
                .and_then(|cover| cover.get("timeline_end_sec"))
                .and_then(Value::as_f64),
            Some(1.6)
        );

        let conn = open_project(&paths, project_id).unwrap();
        conn.execute(
            "INSERT INTO virtual_shots
                (shot_id, clip_id, source, quality, duration_seconds, in_seconds, out_seconds,
                 fps, in_frame, out_frame, duration_frames, duration_label, duration_color_key,
                 in_tc, out_tc, description, category_key, created_at)
             VALUES ('shot_b', 'clip_a', 'manual', 'ok', 2.0, 4.0, 6.0,
                     25.0, 100, 150, 50, '2:00', 'under_3',
                     '00:00:04:00', '00:00:06:00', 'Drugi kadar', 'manual_cut', 'epoch_2')",
            [],
        )
        .unwrap();
        drop(conn);

        select_shot(&paths, project_id, "shot_b").unwrap();
        let two_parts = create_part(&paths, project_id, "tonovi", None).unwrap();
        let second_part = two_parts
            .get("parts")
            .and_then(Value::as_array)
            .and_then(|parts| {
                parts.iter().find(|part| {
                    part.get("virtual_shot_id").and_then(Value::as_str) == Some("shot_b")
                })
            })
            .unwrap();
        let second_part_id = second_part
            .get("part_id")
            .and_then(Value::as_str)
            .unwrap()
            .to_string();
        assert_ne!(part_id, second_part_id);
        assert_eq!(
            second_part.get("clip_id").and_then(Value::as_str),
            Some("clip_a")
        );
        assert_eq!(
            second_part.get("in_seconds").and_then(Value::as_f64),
            Some(4.0)
        );
        assert_eq!(
            second_part.get("out_seconds").and_then(Value::as_f64),
            Some(6.0)
        );

        let corrected_first =
            set_part_mark_in(&paths, project_id, &part_id, 0.0, Some(1.2)).unwrap();
        let unchanged_second = corrected_first
            .get("parts")
            .and_then(Value::as_array)
            .and_then(|parts| {
                parts.iter().find(|part| {
                    part.get("part_id").and_then(Value::as_str) == Some(second_part_id.as_str())
                })
            })
            .unwrap();
        assert_eq!(
            unchanged_second.get("in_seconds").and_then(Value::as_f64),
            Some(4.0)
        );
        assert_eq!(
            unchanged_second.get("out_seconds").and_then(Value::as_f64),
            Some(6.0)
        );
        let shots = corrected_first
            .get("virtual_shots")
            .and_then(Value::as_array)
            .unwrap();
        let shot_a = shots
            .iter()
            .find(|shot| shot.get("shot_id").and_then(Value::as_str) == Some("shot_a"))
            .unwrap();
        let shot_b = shots
            .iter()
            .find(|shot| shot.get("shot_id").and_then(Value::as_str) == Some("shot_b"))
            .unwrap();
        assert_eq!(shot_a.get("in_seconds").and_then(Value::as_f64), Some(1.0));
        assert_eq!(shot_b.get("in_seconds").and_then(Value::as_f64), Some(4.0));

        let committed = commit_qstory(&paths, project_id).unwrap();
        assert!(committed
            .get("committed_at")
            .and_then(|v| v.as_str())
            .is_some());

        let _ = std::fs::remove_dir_all(&base);
    }
}
