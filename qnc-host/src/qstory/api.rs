use axum::{
    extract::{Query, State},
    http::{
        header::{CONTENT_DISPOSITION, CONTENT_TYPE},
        HeaderMap, HeaderValue, StatusCode,
    },
    response::IntoResponse,
    routing::{get, post},
    Json, Router,
};
use serde_json::Value;

use crate::app_state::AppState;

use super::db::{
    commit_qstory, create_cover, create_marker, create_part, delete_cover, delete_marker,
    delete_part, load_state, move_marker, reorder_part, select_cover, select_marker_slot,
    select_part, select_shot, set_part_mark_in, set_part_mark_out, update_cover, update_marker,
    update_part,
};
use super::export_xml::export_qstory_xml;

#[derive(serde::Deserialize)]
struct ProjectQuery {
    #[serde(default)]
    project_id: String,
}

#[derive(serde::Deserialize)]
struct CreatePartBody {
    #[serde(default)]
    project_id: String,
    #[serde(default)]
    kind: String,
    virtual_shot_id: Option<String>,
}

#[derive(serde::Deserialize)]
struct PartIdBody {
    #[serde(default)]
    project_id: String,
    #[serde(default)]
    part_id: String,
}

#[derive(serde::Deserialize)]
struct ShotIdBody {
    #[serde(default)]
    project_id: String,
    #[serde(default)]
    virtual_shot_id: String,
}

#[derive(serde::Deserialize)]
struct UpdatePartBody {
    #[serde(default)]
    project_id: String,
    #[serde(default)]
    part_id: String,
    title: Option<String>,
    text: Option<String>,
    kind: Option<String>,
}

#[derive(serde::Deserialize)]
struct ReorderPartBody {
    #[serde(default)]
    project_id: String,
    #[serde(default)]
    part_id: String,
    #[serde(default)]
    direction: String,
}

#[derive(serde::Deserialize)]
struct PartMarkBody {
    #[serde(default)]
    project_id: String,
    #[serde(default)]
    part_id: String,
    local_sec: Option<f64>,
    source_sec: Option<f64>,
}

#[derive(serde::Deserialize)]
struct CreateMarkerBody {
    #[serde(default)]
    project_id: String,
    timeline_sec: Option<f64>,
    #[serde(default)]
    part_id: String,
    #[serde(default)]
    after_part_id: String,
    label: Option<String>,
    local_sec: Option<f64>,
    origin_local_sec: Option<f64>,
}

#[derive(serde::Deserialize)]
struct MarkerIdBody {
    #[serde(default)]
    project_id: String,
    #[serde(default)]
    marker_id: String,
}

#[derive(serde::Deserialize)]
struct MoveMarkerBody {
    #[serde(default)]
    project_id: String,
    #[serde(default)]
    marker_id: String,
    #[serde(default)]
    direction: String,
}

#[derive(serde::Deserialize)]
struct UpdateMarkerBody {
    #[serde(default)]
    project_id: String,
    #[serde(default)]
    marker_id: String,
    timeline_sec: f64,
    label: Option<String>,
}

#[derive(serde::Deserialize)]
struct SlotIdBody {
    #[serde(default)]
    project_id: String,
    #[serde(default)]
    slot_id: String,
}

#[derive(serde::Deserialize)]
struct CreateCoverBody {
    #[serde(default)]
    project_id: String,
    #[serde(default)]
    slot_id: String,
    clip_id: Option<String>,
    virtual_shot_id: Option<String>,
    title: Option<String>,
    note: Option<String>,
}

#[derive(serde::Deserialize)]
struct CoverIdBody {
    #[serde(default)]
    project_id: String,
    #[serde(default)]
    cover_id: String,
}

#[derive(serde::Deserialize)]
struct UpdateCoverBody {
    #[serde(default)]
    project_id: String,
    #[serde(default)]
    cover_id: String,
    title: Option<String>,
    note: Option<String>,
    clip_id: Option<String>,
    virtual_shot_id: Option<String>,
}

#[derive(serde::Deserialize)]
struct CommitBody {
    #[serde(default)]
    project_id: String,
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/qstory/state", get(api_state))
        .route("/api/qstory/part/create", post(api_part_create))
        .route("/api/qstory/part/update", post(api_part_update))
        .route("/api/qstory/part/delete", post(api_part_delete))
        .route("/api/qstory/part/reorder", post(api_part_reorder))
        .route("/api/qstory/part/select", post(api_part_select))
        .route("/api/qstory/part/mark_in", post(api_part_mark_in))
        .route("/api/qstory/part/mark_out", post(api_part_mark_out))
        .route("/api/qstory/shot/select", post(api_shot_select))
        .route("/api/qstory/marker/create", post(api_marker_create))
        .route("/api/qstory/marker/delete", post(api_marker_delete))
        .route("/api/qstory/marker/move", post(api_marker_move))
        .route("/api/qstory/marker/update", post(api_marker_update))
        .route(
            "/api/qstory/marker_slot/select",
            post(api_marker_slot_select),
        )
        .route("/api/qstory/cover/create", post(api_cover_create))
        .route("/api/qstory/cover/update", post(api_cover_update))
        .route("/api/qstory/cover/delete", post(api_cover_delete))
        .route("/api/qstory/cover/select", post(api_cover_select))
        .route("/api/qstory/commit", post(api_commit))
        .route("/api/qstory/export/xml", get(api_export_xml))
        .merge(crate::editor_assets::router("/api/qstory"))
}

async fn api_state(
    State(app): State<AppState>,
    Query(q): Query<ProjectQuery>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let pid = resolve_project_id(&app, &q.project_id)?;
    let state = load_state(&app.project.paths, &pid).map_err(map_store_err)?;
    Ok(Json(state))
}

async fn api_part_create(
    State(app): State<AppState>,
    Json(body): Json<CreatePartBody>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let pid = resolve_project_id(&app, &body.project_id)?;
    let state = create_part(
        &app.project.paths,
        &pid,
        &body.kind,
        body.virtual_shot_id.as_deref(),
    )
    .map_err(map_bad_request)?;
    Ok(Json(state))
}

async fn api_part_update(
    State(app): State<AppState>,
    Json(body): Json<UpdatePartBody>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let pid = resolve_project_id(&app, &body.project_id)?;
    let title = body.title.as_deref();
    let text = body.text.as_deref();
    let kind = body.kind.as_deref();
    let state = update_part(&app.project.paths, &pid, &body.part_id, title, text, kind)
        .map_err(map_bad_request)?;
    Ok(Json(state))
}

async fn api_part_delete(
    State(app): State<AppState>,
    Json(body): Json<PartIdBody>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let pid = resolve_project_id(&app, &body.project_id)?;
    let state = delete_part(&app.project.paths, &pid, &body.part_id).map_err(map_bad_request)?;
    Ok(Json(state))
}

async fn api_part_reorder(
    State(app): State<AppState>,
    Json(body): Json<ReorderPartBody>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let pid = resolve_project_id(&app, &body.project_id)?;
    let state = reorder_part(&app.project.paths, &pid, &body.part_id, &body.direction)
        .map_err(map_bad_request)?;
    Ok(Json(state))
}

async fn api_part_select(
    State(app): State<AppState>,
    Json(body): Json<PartIdBody>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let pid = resolve_project_id(&app, &body.project_id)?;
    let state = select_part(&app.project.paths, &pid, &body.part_id).map_err(map_bad_request)?;
    Ok(Json(state))
}

async fn api_part_mark_in(
    State(app): State<AppState>,
    Json(body): Json<PartMarkBody>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let pid = resolve_project_id(&app, &body.project_id)?;
    let local_sec = body.local_sec.unwrap_or(0.0);
    let state = set_part_mark_in(
        &app.project.paths,
        &pid,
        &body.part_id,
        local_sec,
        body.source_sec,
    )
    .map_err(map_bad_request)?;
    Ok(Json(state))
}

async fn api_part_mark_out(
    State(app): State<AppState>,
    Json(body): Json<PartMarkBody>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let pid = resolve_project_id(&app, &body.project_id)?;
    let local_sec = body.local_sec.unwrap_or(0.0);
    let state = set_part_mark_out(
        &app.project.paths,
        &pid,
        &body.part_id,
        local_sec,
        body.source_sec,
    )
    .map_err(map_bad_request)?;
    Ok(Json(state))
}

async fn api_shot_select(
    State(app): State<AppState>,
    Json(body): Json<ShotIdBody>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let pid = resolve_project_id(&app, &body.project_id)?;
    let state =
        select_shot(&app.project.paths, &pid, &body.virtual_shot_id).map_err(map_bad_request)?;
    Ok(Json(state))
}

async fn api_marker_create(
    State(app): State<AppState>,
    Json(body): Json<CreateMarkerBody>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let pid = resolve_project_id(&app, &body.project_id)?;
    let label = body.label.as_deref();
    let part_id = if !body.part_id.trim().is_empty() {
        Some(body.part_id.as_str())
    } else if !body.after_part_id.trim().is_empty() {
        Some(body.after_part_id.as_str())
    } else {
        None
    };
    let local_sec = body.local_sec.or(body.origin_local_sec);
    let state = create_marker(
        &app.project.paths,
        &pid,
        body.timeline_sec,
        part_id,
        label,
        local_sec,
    )
    .map_err(map_bad_request)?;
    Ok(Json(state))
}

async fn api_marker_delete(
    State(app): State<AppState>,
    Json(body): Json<MarkerIdBody>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let pid = resolve_project_id(&app, &body.project_id)?;
    let state =
        delete_marker(&app.project.paths, &pid, &body.marker_id).map_err(map_bad_request)?;
    Ok(Json(state))
}

async fn api_marker_move(
    State(app): State<AppState>,
    Json(body): Json<MoveMarkerBody>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let pid = resolve_project_id(&app, &body.project_id)?;
    let state = move_marker(&app.project.paths, &pid, &body.marker_id, &body.direction)
        .map_err(map_bad_request)?;
    Ok(Json(state))
}

async fn api_marker_update(
    State(app): State<AppState>,
    Json(body): Json<UpdateMarkerBody>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let pid = resolve_project_id(&app, &body.project_id)?;
    let state = update_marker(
        &app.project.paths,
        &pid,
        &body.marker_id,
        body.timeline_sec,
        body.label.as_deref(),
    )
    .map_err(map_bad_request)?;
    Ok(Json(state))
}

async fn api_marker_slot_select(
    State(app): State<AppState>,
    Json(body): Json<SlotIdBody>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let pid = resolve_project_id(&app, &body.project_id)?;
    let state =
        select_marker_slot(&app.project.paths, &pid, &body.slot_id).map_err(map_bad_request)?;
    Ok(Json(state))
}

async fn api_cover_create(
    State(app): State<AppState>,
    Json(body): Json<CreateCoverBody>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let pid = resolve_project_id(&app, &body.project_id)?;
    let state = create_cover(
        &app.project.paths,
        &pid,
        &body.slot_id,
        body.clip_id.as_deref(),
        body.virtual_shot_id.as_deref(),
        body.title.as_deref(),
        body.note.as_deref(),
    )
    .map_err(map_bad_request)?;
    Ok(Json(state))
}

async fn api_cover_update(
    State(app): State<AppState>,
    Json(body): Json<UpdateCoverBody>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let pid = resolve_project_id(&app, &body.project_id)?;
    let state = update_cover(
        &app.project.paths,
        &pid,
        &body.cover_id,
        body.title.as_deref(),
        body.note.as_deref(),
        body.clip_id.as_deref(),
        body.virtual_shot_id.as_deref(),
    )
    .map_err(map_bad_request)?;
    Ok(Json(state))
}

async fn api_cover_delete(
    State(app): State<AppState>,
    Json(body): Json<CoverIdBody>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let pid = resolve_project_id(&app, &body.project_id)?;
    let state = delete_cover(&app.project.paths, &pid, &body.cover_id).map_err(map_bad_request)?;
    Ok(Json(state))
}

async fn api_cover_select(
    State(app): State<AppState>,
    Json(body): Json<CoverIdBody>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let pid = resolve_project_id(&app, &body.project_id)?;
    let state = select_cover(&app.project.paths, &pid, &body.cover_id).map_err(map_bad_request)?;
    Ok(Json(state))
}

async fn api_commit(
    State(app): State<AppState>,
    Json(body): Json<CommitBody>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let pid = resolve_project_id(&app, &body.project_id)?;
    let state = commit_qstory(&app.project.paths, &pid).map_err(map_bad_request)?;
    Ok(Json(state))
}

async fn api_export_xml(
    State(app): State<AppState>,
    Query(q): Query<ProjectQuery>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let pid = resolve_project_id(&app, &q.project_id)?;
    let export = export_qstory_xml(&app.project.paths, &pid).map_err(map_bad_request)?;
    let mut headers = HeaderMap::new();
    headers.insert(
        CONTENT_TYPE,
        HeaderValue::from_static("application/xml; charset=utf-8"),
    );
    let disposition = format!("attachment; filename=\"{}\"", export.filename);
    headers.insert(
        CONTENT_DISPOSITION,
        HeaderValue::from_str(&disposition).map_err(|error| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("XML filename: {error}"),
            )
        })?,
    );
    Ok((headers, export.xml))
}

fn resolve_project_id(app: &AppState, project_id: &str) -> Result<String, (StatusCode, String)> {
    if !project_id.trim().is_empty() {
        return Ok(project_id.trim().to_string());
    }
    app.project.active_project_id()
}

fn map_store_err(e: String) -> (StatusCode, String) {
    (StatusCode::INTERNAL_SERVER_ERROR, e)
}

fn map_bad_request(e: String) -> (StatusCode, String) {
    if e.contains("not found")
        || e.contains("invalid")
        || e.contains("required")
        || e.contains("already exists")
        || e.contains("nema segmenata")
        || e.contains("nema izvorni klip")
        || e.contains("nije pronađen")
        || e.contains("nije dostupna")
        || e.contains("Neispravan IN/OUT")
    {
        (StatusCode::BAD_REQUEST, e)
    } else {
        (StatusCode::INTERNAL_SERVER_ERROR, e)
    }
}
