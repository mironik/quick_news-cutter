use std::fs;
use std::path::{Path, PathBuf};

use crate::ingest::thumb::{extract_poster_jpeg_at_seek, media_duration_sec};
use crate::project::db::{now_str, ProjectPaths};

use super::db::media_pool_dir;
use super::ingest_db::proxy_path_for_clip;

pub fn virtual_shots_root(paths: &ProjectPaths, project_id: &str) -> PathBuf {
    media_pool_dir(paths, project_id).join("virtual_shots")
}

fn shot_dir(paths: &ProjectPaths, project_id: &str, shot_id: &str) -> PathBuf {
    virtual_shots_root(paths, project_id).join(shot_id)
}

fn cover_file(shot_dir: &Path, kind: &str) -> PathBuf {
    if kind == "out" || kind == "out_cover" || kind == "end" {
        shot_dir.join("out_cover.jpg")
    } else {
        shot_dir.join("cover.jpg")
    }
}

fn bounded_seek(source: &Path, seek_sec: f64) -> f64 {
    let seek = seek_sec.max(0.0);
    if let Some(duration) = media_duration_sec(source) {
        if duration > 0.08 {
            return seek.min((duration - 0.04).max(0.0));
        }
    }
    seek
}

fn extract_cover_with_retries(
    source: &Path,
    dest: &Path,
    preferred_sec: f64,
    fallback_sec: f64,
) -> Result<(), String> {
    let mut last_err = String::new();
    let candidates = [
        bounded_seek(source, preferred_sec),
        bounded_seek(source, preferred_sec - 0.04),
        bounded_seek(source, preferred_sec - 0.12),
        bounded_seek(source, fallback_sec),
    ];
    let mut tried: Vec<i64> = Vec::new();
    for sec in candidates {
        let key = (sec * 1000.0).round() as i64;
        if tried.contains(&key) {
            continue;
        }
        tried.push(key);
        match extract_poster_jpeg_at_seek(source, dest, sec) {
            Ok(()) => return Ok(()),
            Err(err) => last_err = err,
        }
    }
    Err(last_err)
}

pub fn write_shot_covers(
    paths: &ProjectPaths,
    project_id: &str,
    shot_id: &str,
    clip_id: &str,
    in_sec: f64,
    out_sec: f64,
) -> Result<(PathBuf, PathBuf), String> {
    let proxy = proxy_path_for_clip(paths, project_id, clip_id)
        .filter(|p| p.is_file())
        .ok_or_else(|| format!("nema proxy za '{clip_id}'"))?;
    let dir = shot_dir(paths, project_id, shot_id);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let cover = cover_file(&dir, "in");
    let out_cover = cover_file(&dir, "out");
    if !cover.is_file() {
        extract_cover_with_retries(&proxy, &cover, in_sec, 0.0)?;
    }
    if !out_cover.is_file() {
        if let Err(out_err) = extract_cover_with_retries(&proxy, &out_cover, out_sec - 0.04, in_sec)
        {
            if cover.is_file() {
                fs::copy(&cover, &out_cover).map_err(|copy_err| {
                    format!("out cover ffmpeg: {out_err}; kopiranje IN covera: {copy_err}")
                })?;
            } else {
                return Err(out_err);
            }
        }
    }
    Ok((cover, out_cover))
}

pub fn cover_path_for_shot(
    paths: &ProjectPaths,
    project_id: &str,
    shot_id: &str,
    kind: &str,
) -> Result<Option<PathBuf>, String> {
    let conn = super::db::open_db(paths, project_id)?;
    let row: Option<(String, String, String, f64, f64)> = conn
        .query_row(
            "SELECT cover_path, out_cover_path, clip_id, in_seconds, out_seconds
             FROM virtual_shots WHERE shot_id = ?1",
            rusqlite::params![shot_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .ok();
    let Some((cover_raw, out_cover_raw, clip_id, in_sec, out_sec)) = row else {
        return Ok(None);
    };
    let want_out = kind == "out" || kind == "out_cover" || kind == "end";
    let stored = if want_out {
        out_cover_raw.trim()
    } else {
        cover_raw.trim()
    };
    if !stored.is_empty() {
        let path = PathBuf::from(stored);
        if path.is_file() {
            return Ok(Some(path));
        }
    }
    let fallback = cover_file(&shot_dir(paths, project_id, shot_id), kind);
    if fallback.is_file() {
        return Ok(Some(fallback));
    }

    if out_sec <= in_sec {
        return Ok(None);
    }
    let (cover, out_cover) =
        write_shot_covers(paths, project_id, shot_id, &clip_id, in_sec, out_sec)?;
    let cover_path = if want_out {
        out_cover.clone()
    } else {
        cover.clone()
    };
    conn.execute(
        "UPDATE virtual_shots
         SET cover_path = ?1, out_cover_path = ?2, updated_at = ?3
         WHERE shot_id = ?4",
        rusqlite::params![
            cover.to_string_lossy(),
            out_cover.to_string_lossy(),
            now_str(),
            shot_id,
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(Some(cover_path))
}

pub fn delete_virtual_shot(
    paths: &ProjectPaths,
    project_id: &str,
    shot_id: &str,
) -> Result<bool, String> {
    let conn = super::db::open_db(paths, project_id)?;
    let deleted = conn
        .execute(
            "DELETE FROM virtual_shots WHERE shot_id = ?1",
            rusqlite::params![shot_id],
        )
        .map_err(|e| e.to_string())?;
    if deleted == 0 {
        return Ok(false);
    }
    let dir = shot_dir(paths, project_id, shot_id);
    if dir.is_dir() {
        let _ = fs::remove_dir_all(&dir);
    }
    Ok(true)
}
