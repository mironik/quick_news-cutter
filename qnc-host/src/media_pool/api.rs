use axum::{
    extract::{Path, Query, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{delete, get, post},
    Json, Router,
};
use serde_json::{json, Value};

use crate::app_state::AppState;
use crate::filmstrip::{
    frame_path_for_index, frame_path_for_seek, get_filmstrip, list_frames_for_clip,
    sync_filmstrip_from_disk, waveform_path_for_channel, waveform_ready, waveform_snapshot,
};
use crate::ingest::thumb::extract_poster_jpeg_at_seek;
use crate::media_pool::db::{add_virtual_shot, list_virtual_shots, update_virtual_shot};
use crate::media_pool::ingest_db::proxy_path_for_clip;
use crate::media_pool::store::{
    list_clips_enriched, list_incremental_updates, mark_displayed_clips, mark_filmstrip_building,
};
use crate::media_pool::transcripts::{get_transcript, save_transcript};
use crate::media_pool::virtual_shots::{cover_path_for_shot, delete_virtual_shot};
use crate::media_pool::workflow::{get_workflow, patch_workflow};

#[derive(serde::Deserialize)]
struct ProjectQuery {
    #[serde(default)]
    project_id: String,
}

#[derive(serde::Deserialize)]
struct ClipMediaQuery {
    #[serde(default)]
    project_id: String,
    clip_id: String,
}

#[derive(serde::Deserialize)]
struct ThumbQuery {
    #[serde(default)]
    project_id: String,
    clip_id: String,
    #[serde(default)]
    seek: f64,
    #[serde(default = "default_frame_index")]
    frame_index: i64,
    /// Accepted for API compatibility; thumbnails currently use fixed 112x64 sizing until resize support is implemented.
    #[serde(default)]
    w: u32,
}

#[derive(serde::Deserialize)]
struct TimelineBuildBody {
    #[serde(default)]
    project_id: String,
    clip_id: String,
    #[serde(default = "default_frames")]
    frames: u32,
    #[serde(default)]
    media_path: String,
}

fn default_frames() -> u32 {
    10
}

fn default_frame_index() -> i64 {
    -1
}

fn url_encode(raw: &str) -> String {
    raw.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

#[derive(serde::Deserialize)]
struct FilmstripQuery {
    #[serde(default)]
    project_id: String,
    clip_id: String,
}

#[derive(serde::Deserialize)]
struct WaveformQuery {
    #[serde(default)]
    project_id: String,
    clip_id: String,
    #[serde(default = "default_waveform_channel")]
    channel: u8,
}

fn default_waveform_channel() -> u8 {
    1
}

const MAX_TIMELINE_FRAMES: u32 = 24;

/// 0 or missing (serde default) → 10; otherwise clamp to 1..=24.
fn timeline_build_frames(raw: u32) -> u32 {
    if raw == 0 {
        default_frames()
    } else {
        raw.clamp(1, MAX_TIMELINE_FRAMES)
    }
}

#[derive(serde::Deserialize)]
struct VirtualShotBody {
    #[serde(default)]
    project_id: String,
    clip_id: String,
    in_seconds: f64,
    out_seconds: f64,
}

#[derive(serde::Deserialize)]
struct VirtualShotUpdateBody {
    #[serde(default)]
    project_id: String,
    shot_id: String,
    in_seconds: f64,
    out_seconds: f64,
}

#[derive(serde::Deserialize)]
struct VirtualShotThumbQuery {
    #[serde(default)]
    project_id: String,
    #[serde(default)]
    kind: String,
}

#[derive(serde::Deserialize)]
struct VirtualShotDeleteQuery {
    #[serde(default)]
    project_id: String,
}

#[derive(serde::Deserialize)]
struct TranscriptQuery {
    #[serde(default)]
    project_id: String,
    clip_id: String,
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/media-pool/clips", get(api_clips))
        .route("/api/media-pool/updates", get(api_updates))
        .route("/api/media-pool/workflow", post(api_workflow_patch))
        .route("/api/media-pool/transcript", get(api_transcript_get))
        .route("/api/media-pool/transcript", post(api_transcript_save))
        .route("/api/media-pool/media", get(api_media))
        .route("/api/media-pool/thumbnail", get(api_thumbnail))
        .route("/api/media-pool/filmstrip", get(api_filmstrip))
        .route("/api/media-pool/waveform", get(api_waveform))
        .route("/api/media-pool/waveform/status", get(api_waveform_status))
        .route("/api/media-pool/timeline/build", post(api_timeline_build))
        .route("/api/media-pool/virtual-shot", post(api_virtual_shot))
        .route(
            "/api/media-pool/virtual-shot/update",
            post(api_virtual_shot_update),
        )
        .route(
            "/api/media-pool/virtual-shot/{shot_id}/thumb",
            get(api_virtual_shot_thumb),
        )
        .route(
            "/api/media-pool/virtual-shot/{shot_id}",
            delete(api_virtual_shot_delete),
        )
}

async fn api_waveform(
    State(app): State<AppState>,
    Query(q): Query<WaveformQuery>,
) -> Result<Response, (StatusCode, String)> {
    let pid = resolve_project_id(&app, &q.project_id)?;
    let clip_id = q.clip_id.trim();
    if clip_id.is_empty() {
        return Err((StatusCode::BAD_REQUEST, "clip_id je prazan".into()));
    }
    let path = waveform_path_for_channel(
        &app.project.paths,
        &pid,
        clip_id,
        if q.channel == 2 { 2 } else { 1 },
    )
    .ok_or((StatusCode::NOT_FOUND, "waveform nije spreman".into()))?;
    serve_file(path, None).await
}

async fn api_waveform_status(
    State(app): State<AppState>,
    Query(q): Query<FilmstripQuery>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let pid = resolve_project_id(&app, &q.project_id)?;
    let clip_id = q.clip_id.trim();
    if clip_id.is_empty() {
        return Err((StatusCode::BAD_REQUEST, "clip_id je prazan".into()));
    }
    Ok(Json(json!({
        "project_id": pid,
        "clip_id": clip_id,
        "waveform": waveform_snapshot(&app.project.paths, &pid, clip_id),
    })))
}

async fn api_filmstrip(
    State(app): State<AppState>,
    Query(q): Query<FilmstripQuery>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let pid = resolve_project_id(&app, &q.project_id)?;
    let clip_id = q.clip_id.trim();
    if clip_id.is_empty() {
        return Err((StatusCode::BAD_REQUEST, "clip_id je prazan".into()));
    }
    let duration_hint = get_filmstrip(&app.project.paths, &pid, clip_id)
        .and_then(|v| v.get("duration_sec").and_then(|d| d.as_f64()))
        .unwrap_or(0.0);
    let _ = sync_filmstrip_from_disk(&app.project.paths, &pid, clip_id, duration_hint);
    let filmstrip = get_filmstrip(&app.project.paths, &pid, clip_id).unwrap_or(json!({
        "clip_id": clip_id,
        "status": "missing",
        "duration_sec": 0,
        "frame_count": 0,
        "error": "",
    }));
    let frames = list_frames_for_clip(&app.project.paths, &pid, clip_id)
        .unwrap_or_default()
        .into_iter()
        .map(|frame| {
            let index = frame.get("index").and_then(|v| v.as_i64()).unwrap_or(0);
            json!({
                "index": index,
                "seek_sec": frame.get("seek_sec").and_then(|v| v.as_f64()).unwrap_or(0.0),
                "url": format!(
                    "/api/media-pool/thumbnail?clip_id={}&frame_index={}&project_id={}",
                    url_encode(clip_id),
                    index,
                    url_encode(&pid)
                ),
            })
        })
        .collect::<Vec<_>>();
    Ok(Json(json!({
        "project_id": pid,
        "clip_id": clip_id,
        "filmstrip": filmstrip,
        "frames": frames,
    })))
}

async fn api_clips(
    State(app): State<AppState>,
    Query(q): Query<ProjectQuery>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let pid = resolve_project_id(&app, &q.project_id)?;
    let data = list_clips_enriched(&app.project.paths, &pid).map_err(internal)?;
    let clips = data.get("clips").cloned().unwrap_or(json!([]));
    if let Some(arr) = clips.as_array() {
        mark_displayed_clips(&app.project.paths, &pid, arr).map_err(internal)?;
    }
    let virtual_shots = list_virtual_shots(&app.project.paths, &pid).map_err(internal)?;
    let workflow = get_workflow(&app.project.paths, &pid).map_err(internal)?;
    Ok(Json(json!({
        "project_id": pid,
        "clips": clips,
        "summary": data.get("summary").cloned().unwrap_or(json!({})),
        "import_pending_count": data
            .get("import_pending_count")
            .cloned()
            .unwrap_or(json!(0)),
        "virtual_shots": virtual_shots,
        "workflow": workflow,
    })))
}

async fn api_updates(
    State(app): State<AppState>,
    Query(q): Query<ProjectQuery>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let pid = resolve_project_id(&app, &q.project_id)?;
    let mut updates = list_incremental_updates(&app.project.paths, &pid).map_err(internal)?;
    let virtual_shots = list_virtual_shots(&app.project.paths, &pid).map_err(internal)?;
    let workflow = get_workflow(&app.project.paths, &pid).map_err(internal)?;
    if let Some(obj) = updates.as_object_mut() {
        obj.insert("virtual_shots".into(), json!(virtual_shots));
        obj.insert("workflow".into(), workflow);
    }
    Ok(Json(updates))
}

async fn api_workflow_patch(
    State(app): State<AppState>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let pid = resolve_project_id(
        &app,
        body.get("project_id")
            .and_then(|v| v.as_str())
            .unwrap_or(""),
    )?;
    let workflow = patch_workflow(&app.project.paths, &pid, &body).map_err(internal)?;
    Ok(Json(json!({
        "status": "ok",
        "project_id": pid,
        "workflow": workflow,
    })))
}

async fn api_transcript_get(
    State(app): State<AppState>,
    Query(q): Query<TranscriptQuery>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let pid = resolve_project_id(&app, &q.project_id)?;
    let clip_id = q.clip_id.trim();
    if clip_id.is_empty() {
        return Err((StatusCode::BAD_REQUEST, "clip_id je prazan".into()));
    }
    let transcript = get_transcript(&app.project.paths, &pid, clip_id).map_err(internal)?;
    Ok(Json(json!({
        "project_id": pid,
        "clip_id": clip_id,
        "transcript": transcript,
    })))
}

async fn api_transcript_save(
    State(app): State<AppState>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let pid = resolve_project_id(
        &app,
        body.get("project_id")
            .and_then(|v| v.as_str())
            .unwrap_or(""),
    )?;
    let clip_id = body
        .get("clip_id")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    if clip_id.is_empty() {
        return Err((StatusCode::BAD_REQUEST, "clip_id je prazan".into()));
    }
    let status = body
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("complete");
    let transcript = body.get("transcript").cloned().unwrap_or(json!({}));
    let saved = save_transcript(&app.project.paths, &pid, clip_id, status, &transcript)
        .map_err(internal)?;
    Ok(Json(json!({
        "status": "ok",
        "project_id": pid,
        "clip_id": clip_id,
        "saved": saved,
    })))
}

async fn api_media(
    State(app): State<AppState>,
    Query(q): Query<ClipMediaQuery>,
    headers: HeaderMap,
) -> Result<Response, (StatusCode, String)> {
    let pid = resolve_project_id(&app, &q.project_id)?;
    let clip_id = q.clip_id.trim();
    if clip_id.is_empty() {
        return Err((StatusCode::BAD_REQUEST, "clip_id je prazan".into()));
    }
    let path = proxy_path_for_clip(&app.project.paths, &pid, clip_id)
        .filter(|p| p.is_file())
        .ok_or((StatusCode::NOT_FOUND, format!("nema medija za '{clip_id}'")))?;
    serve_file(path, headers.get(header::RANGE)).await
}

async fn api_thumbnail(
    State(app): State<AppState>,
    Query(q): Query<ThumbQuery>,
) -> Result<Response, (StatusCode, String)> {
    let pid = resolve_project_id(&app, &q.project_id)?;
    let clip_id = q.clip_id.trim();
    if clip_id.is_empty() {
        return Err((StatusCode::BAD_REQUEST, "clip_id je prazan".into()));
    }
    let _requested_thumb_width = q.w;
    let seek = if q.seek > 0.0 { q.seek } else { 0.5 };
    if q.frame_index >= 0 {
        if let Some(path) = frame_path_for_index(&app.project.paths, &pid, clip_id, q.frame_index) {
            return serve_file(path, None).await;
        }
    }
    if let Some(path) = frame_path_for_seek(&app.project.paths, &pid, clip_id, seek) {
        return serve_file(path, None).await;
    }
    let proxy = proxy_path_for_clip(&app.project.paths, &pid, clip_id)
        .filter(|p| p.is_file())
        .ok_or((StatusCode::NOT_FOUND, "filmstrip nije spreman".into()))?;
    let tmp = std::env::temp_dir().join(format!(
        "qnc_pool_thumb_{}_{}.jpg",
        clip_id.replace(|c: char| !c.is_ascii_alphanumeric(), "_"),
        (seek * 1000.0) as i64
    ));
    extract_poster_jpeg_at_seek(&proxy, &tmp, seek).map_err(internal)?;
    serve_file(tmp, None).await
}

async fn api_timeline_build(
    State(app): State<AppState>,
    Json(body): Json<TimelineBuildBody>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let pid = resolve_project_id(&app, &body.project_id)?;
    let clip_id = body.clip_id.trim();
    if clip_id.is_empty() {
        return Err((StatusCode::BAD_REQUEST, "clip_id je prazan".into()));
    }
    let frames = timeline_build_frames(body.frames);
    if let Some(existing) = get_filmstrip(&app.project.paths, &pid, clip_id) {
        let st = existing
            .get("status")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        if st == "ready" {
            if !waveform_ready(&app.project.paths, &pid, clip_id) {
                let media = if body.media_path.trim().is_empty() {
                    proxy_path_for_clip(&app.project.paths, &pid, clip_id)
                } else {
                    Some(std::path::PathBuf::from(body.media_path.trim()))
                }
                .filter(|p| p.is_file());
                if let Some(path) = media {
                    app.filmstrip.enqueue(&pid, clip_id, &path, frames);
                }
            }
            return Ok(Json(json!({
                "status": "ready",
                "clip_id": clip_id,
                "filmstrip": existing,
                "waveform": waveform_snapshot(&app.project.paths, &pid, clip_id),
            })));
        }
        if st == "building" {
            let media = if body.media_path.trim().is_empty() {
                proxy_path_for_clip(&app.project.paths, &pid, clip_id)
            } else {
                Some(std::path::PathBuf::from(body.media_path.trim()))
            }
            .filter(|p| p.is_file());
            if let Some(path) = media {
                app.filmstrip.enqueue(&pid, clip_id, &path, frames);
            }
            return Ok(Json(json!({
                "status": "building",
                "clip_id": clip_id,
            })));
        }
    }
    let media = if body.media_path.trim().is_empty() {
        proxy_path_for_clip(&app.project.paths, &pid, clip_id)
    } else {
        Some(std::path::PathBuf::from(body.media_path.trim()))
    }
    .filter(|p| p.is_file())
    .ok_or((StatusCode::NOT_FOUND, format!("nema medija za '{clip_id}'")))?;
    mark_filmstrip_building(&app.project.paths, &pid, clip_id).map_err(internal)?;
    app.filmstrip.enqueue(&pid, clip_id, &media, frames);
    Ok(Json(json!({
        "status": "queued",
        "clip_id": clip_id,
    })))
}

async fn api_virtual_shot(
    State(app): State<AppState>,
    Json(body): Json<VirtualShotBody>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let pid = resolve_project_id(&app, &body.project_id)?;
    let shot = add_virtual_shot(
        &app.project.paths,
        &pid,
        body.clip_id.trim(),
        body.in_seconds,
        body.out_seconds,
    )
    .map_err(|e| {
        if e.contains("nema proxy") {
            (StatusCode::NOT_FOUND, e)
        } else {
            (StatusCode::BAD_REQUEST, e)
        }
    })?;
    let virtual_shots = list_virtual_shots(&app.project.paths, &pid).map_err(internal)?;
    Ok(Json(json!({
        "status": "ok",
        "shot": shot,
        "virtual_shots": virtual_shots,
    })))
}

async fn api_virtual_shot_update(
    State(app): State<AppState>,
    Json(body): Json<VirtualShotUpdateBody>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let pid = resolve_project_id(&app, &body.project_id)?;
    let shot = update_virtual_shot(
        &app.project.paths,
        &pid,
        body.shot_id.trim(),
        body.in_seconds,
        body.out_seconds,
    )
    .map_err(|e| (StatusCode::BAD_REQUEST, e))?;
    let virtual_shots = list_virtual_shots(&app.project.paths, &pid).map_err(internal)?;
    Ok(Json(
        json!({ "status": "ok", "shot": shot, "virtual_shots": virtual_shots }),
    ))
}

async fn api_virtual_shot_thumb(
    State(app): State<AppState>,
    Path(shot_id): Path<String>,
    Query(q): Query<VirtualShotThumbQuery>,
) -> Result<Response, (StatusCode, String)> {
    let pid = resolve_project_id(&app, &q.project_id)?;
    let sid = shot_id.trim();
    if sid.is_empty() {
        return Err((StatusCode::BAD_REQUEST, "shot_id je prazan".into()));
    }
    let path = cover_path_for_shot(&app.project.paths, &pid, sid, &q.kind)
        .map_err(internal)?
        .ok_or((
            StatusCode::NOT_FOUND,
            "Virtualni kadar nije pronađen".into(),
        ))?;
    serve_file(path, None).await
}

async fn api_virtual_shot_delete(
    State(app): State<AppState>,
    Path(shot_id): Path<String>,
    Query(q): Query<VirtualShotDeleteQuery>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let pid = resolve_project_id(&app, &q.project_id)?;
    let sid = shot_id.trim();
    if sid.is_empty() {
        return Err((StatusCode::BAD_REQUEST, "shot_id je prazan".into()));
    }
    if !delete_virtual_shot(&app.project.paths, &pid, sid).map_err(internal)? {
        return Err((
            StatusCode::NOT_FOUND,
            "Virtualni kadar nije pronađen".into(),
        ));
    }
    let virtual_shots = list_virtual_shots(&app.project.paths, &pid).map_err(internal)?;
    Ok(Json(json!({
        "status": "ok",
        "virtual_shots": virtual_shots,
    })))
}

fn resolve_project_id(app: &AppState, project_id: &str) -> Result<String, (StatusCode, String)> {
    if !project_id.trim().is_empty() {
        return Ok(project_id.trim().to_string());
    }
    app.project.active_project_id()
}

fn internal(e: String) -> (StatusCode, String) {
    (StatusCode::INTERNAL_SERVER_ERROR, e)
}

async fn serve_file(
    path: std::path::PathBuf,
    range: Option<&header::HeaderValue>,
) -> Result<Response, (StatusCode, String)> {
    let meta = tokio::fs::metadata(&path)
        .await
        .map_err(|e| internal(e.to_string()))?;
    let size = meta.len();
    let media_type = match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("mp4") | Some("m4v") => "video/mp4",
        Some("mov") => "video/quicktime",
        Some("webm") => "video/webm",
        Some("mkv") => "video/x-matroska",
        Some("avi") => "video/x-msvideo",
        Some("mts") | Some("m2ts") => "video/MP2T",
        Some("mxf") => "application/mxf",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("png") => "image/png",
        _ => "application/octet-stream",
    };
    if let Some((start, end)) = parse_range_header(range, size) {
        use tokio::io::{AsyncReadExt, AsyncSeekExt};

        let mut file = tokio::fs::File::open(&path)
            .await
            .map_err(|e| internal(e.to_string()))?;
        file.seek(std::io::SeekFrom::Start(start))
            .await
            .map_err(|e| internal(e.to_string()))?;
        let len = end.saturating_sub(start).saturating_add(1);
        let mut data = vec![0_u8; len as usize];
        file.read_exact(&mut data)
            .await
            .map_err(|e| internal(e.to_string()))?;
        return Ok((
            StatusCode::PARTIAL_CONTENT,
            [
                (header::CONTENT_TYPE, media_type.to_string()),
                (header::ACCEPT_RANGES, "bytes".to_string()),
                (header::CONTENT_LENGTH, len.to_string()),
                (header::CONTENT_RANGE, format!("bytes {start}-{end}/{size}")),
            ],
            data,
        )
            .into_response());
    }
    let data = tokio::fs::read(&path)
        .await
        .map_err(|e| internal(e.to_string()))?;
    Ok((
        [
            (header::CONTENT_TYPE, media_type.to_string()),
            (header::ACCEPT_RANGES, "bytes".to_string()),
            (header::CONTENT_LENGTH, size.to_string()),
        ],
        data,
    )
        .into_response())
}

fn parse_range_header(range: Option<&header::HeaderValue>, size: u64) -> Option<(u64, u64)> {
    if size == 0 {
        return None;
    }
    let raw = range?.to_str().ok()?.trim();
    let spec = raw.strip_prefix("bytes=")?;
    let first = spec.split(',').next()?.trim();
    let (start_raw, end_raw) = first.split_once('-')?;
    if start_raw.is_empty() {
        let suffix = end_raw.parse::<u64>().ok()?;
        if suffix == 0 {
            return None;
        }
        let len = suffix.min(size);
        return Some((size - len, size - 1));
    }
    let start = start_raw.parse::<u64>().ok()?;
    if start >= size {
        return None;
    }
    let end = if end_raw.is_empty() {
        size - 1
    } else {
        end_raw.parse::<u64>().ok()?.min(size - 1)
    };
    if end < start {
        return None;
    }
    Some((start, end))
}
