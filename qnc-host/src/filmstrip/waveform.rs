use std::path::{Path, PathBuf};
use std::process::Command;

use rusqlite::params;
use serde_json::{json, Value};

use crate::ingest::db::open_ingest;
use crate::ingest::thumb::resolve_ffmpeg;
use crate::project::db::{now_str, ProjectPaths};

const WAVEFORM_RENDER_VERSION: i64 = 3;

fn waveform_dir(paths: &ProjectPaths, project_id: &str, clip_id: &str) -> PathBuf {
    paths
        .project_dir(project_id)
        .join("media_pool")
        .join("waveforms")
        .join(clip_id.replace(|c: char| !c.is_ascii_alphanumeric(), "_"))
}

fn ensure_schema(paths: &ProjectPaths, project_id: &str) -> Result<(), String> {
    let conn = open_ingest(paths, project_id).map_err(|error| error.to_string())?;
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS audio_waveforms (
            clip_id TEXT PRIMARY KEY,
            status TEXT NOT NULL DEFAULT 'missing',
            a1_path TEXT NOT NULL DEFAULT '',
            a2_path TEXT NOT NULL DEFAULT '',
            error TEXT NOT NULL DEFAULT '',
            render_version INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT NOT NULL DEFAULT ''
        );",
    )
    .map_err(|error| error.to_string())?;
    let _ = conn.execute(
        "ALTER TABLE audio_waveforms ADD COLUMN render_version INTEGER NOT NULL DEFAULT 0",
        [],
    );
    Ok(())
}

pub fn ready(paths: &ProjectPaths, project_id: &str, clip_id: &str) -> bool {
    let Ok(conn) = open_ingest(paths, project_id) else {
        return false;
    };
    let row: Option<(String, String, i64)> = conn
        .query_row(
            "SELECT status, a1_path, render_version
             FROM audio_waveforms WHERE clip_id = ?1",
            params![clip_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .ok();
    row.map(|(status, a1, version)| {
        status == "ready" && version == WAVEFORM_RENDER_VERSION && Path::new(&a1).is_file()
    })
    .unwrap_or(false)
}

pub fn path_for_channel(
    paths: &ProjectPaths,
    project_id: &str,
    clip_id: &str,
    channel: u8,
) -> Option<PathBuf> {
    let conn = open_ingest(paths, project_id).ok()?;
    let column = if channel == 2 { "a2_path" } else { "a1_path" };
    let sql = format!(
        "SELECT {column} FROM audio_waveforms
         WHERE clip_id = ?1 AND status = 'ready' AND render_version = ?2"
    );
    conn.query_row(&sql, params![clip_id, WAVEFORM_RENDER_VERSION], |row| {
        row.get::<_, String>(0)
    })
    .ok()
    .map(PathBuf::from)
    .filter(|path| path.is_file())
}

pub fn snapshot(paths: &ProjectPaths, project_id: &str, clip_id: &str) -> Value {
    let encoded_project = url_encode(project_id);
    let encoded_clip = url_encode(clip_id);
    let fallback = || {
        json!({
            "status": "missing",
            "a1_ready": false,
            "a2_ready": false,
            "a1_url": format!("/api/media-pool/waveform?project_id={encoded_project}&clip_id={encoded_clip}&channel=1"),
            "a2_url": format!("/api/media-pool/waveform?project_id={encoded_project}&clip_id={encoded_clip}&channel=2"),
            "error": "",
        })
    };
    if ensure_schema(paths, project_id).is_err() {
        return fallback();
    }
    let Ok(conn) = open_ingest(paths, project_id) else {
        return fallback();
    };
    let row: Option<(String, String, String, String, i64)> = conn
        .query_row(
            "SELECT status, a1_path, a2_path, error, render_version
             FROM audio_waveforms WHERE clip_id = ?1",
            params![clip_id],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            },
        )
        .ok();
    let Some((status, a1_path, a2_path, error, version)) = row else {
        return fallback();
    };
    let current = version == WAVEFORM_RENDER_VERSION;
    json!({
        "status": if current { status } else { "stale".into() },
        "a1_ready": current && Path::new(&a1_path).is_file(),
        "a2_ready": current && Path::new(&a2_path).is_file(),
        "a1_url": format!("/api/media-pool/waveform?project_id={encoded_project}&clip_id={encoded_clip}&channel=1"),
        "a2_url": format!("/api/media-pool/waveform?project_id={encoded_project}&clip_id={encoded_clip}&channel=2"),
        "error": error,
    })
}

fn mark(
    paths: &ProjectPaths,
    project_id: &str,
    clip_id: &str,
    status: &str,
    a1: &Path,
    a2: &Path,
    error: &str,
) -> Result<(), String> {
    ensure_schema(paths, project_id)?;
    let conn = open_ingest(paths, project_id).map_err(|error| error.to_string())?;
    conn.execute(
        "INSERT INTO audio_waveforms
            (clip_id,status,a1_path,a2_path,error,render_version,updated_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7)
         ON CONFLICT(clip_id) DO UPDATE SET status=excluded.status,a1_path=excluded.a1_path,
         a2_path=excluded.a2_path,error=excluded.error,
         render_version=excluded.render_version,updated_at=excluded.updated_at",
        params![
            clip_id,
            status,
            a1.to_string_lossy(),
            a2.to_string_lossy(),
            error,
            WAVEFORM_RENDER_VERSION,
            now_str()
        ],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}

fn render_audio_lane(
    ffmpeg: &Path,
    media: &Path,
    output: &Path,
    stream: u8,
    channel: u8,
    color: &str,
) -> Result<(), String> {
    let _ = std::fs::remove_file(output);
    let filter = format!(
        "[0:a:{stream}]pan=mono|c0=c{channel},showwavespic=s=1600x120:scale=log:colors={color}[wave]"
    );
    let result = Command::new(ffmpeg)
        .args(["-y", "-v", "error", "-i"])
        .arg(media)
        .args([
            "-filter_complex",
            &filter,
            "-map",
            "[wave]",
            "-frames:v",
            "1",
        ])
        .arg(output)
        .output()
        .map_err(|error| format!("waveform ffmpeg: {error}"))?;
    if result.status.success()
        && output.is_file()
        && output.metadata().map(|meta| meta.len()).unwrap_or(0) > 0
    {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&result.stderr).trim().to_string())
    }
}

pub fn build_for_clip(
    paths: &ProjectPaths,
    project_id: &str,
    clip_id: &str,
    media: &Path,
) -> Result<(), String> {
    if ready(paths, project_id, clip_id) {
        return Ok(());
    }
    let ffmpeg = resolve_ffmpeg().ok_or_else(|| "ffmpeg nije dostupan".to_string())?;
    let dir = waveform_dir(paths, project_id, clip_id);
    std::fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    let a1 = dir.join("a1.png");
    let a2 = dir.join("a2.png");
    mark(paths, project_id, clip_id, "building", &a1, &a2, "")?;

    if let Err(error) = render_audio_lane(&ffmpeg, media, &a1, 0, 0, "4ec9b0") {
        mark(paths, project_id, clip_id, "failed", &a1, &a2, &error)?;
        return Err(error);
    }

    let a2_result = render_audio_lane(&ffmpeg, media, &a2, 1, 0, "7c9cff")
        .or_else(|_| render_audio_lane(&ffmpeg, media, &a2, 0, 1, "7c9cff"));
    let warning = match a2_result {
        Ok(()) => String::new(),
        Err(error) => {
            let _ = std::fs::remove_file(&a2);
            format!("A2 nije dostupna: {error}")
        }
    };
    mark(paths, project_id, clip_id, "ready", &a1, &a2, &warning)
}

fn url_encode(raw: &str) -> String {
    raw.bytes()
        .map(|byte| match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (byte as char).to_string()
            }
            _ => format!("%{byte:02X}"),
        })
        .collect()
}
