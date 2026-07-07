use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rusqlite::params;
use serde_json::json;
use tracing::{info, warn};

use crate::filmstrip::FilmstripWorker;
use crate::media::{import_source_path, is_breaking_news, proxy_policy_copy};
use crate::project::db::{
    bump_project_data_revision, ensure_project_dirs, open_global, project_settings_snapshot,
    ProjectPaths,
};
use crate::project::list_project_ids;

use super::asset_row::IngestAssetRow;
use super::db::{
    ingest_asset_meta, mark_ingest_job_done, mark_ingest_job_error, mark_ingest_job_processing,
    open_ingest, queue_ingest_job, reset_processing_ingest_jobs, thumbnail_path,
};
use super::store::{reconcile_thumbnail_rows, row_import_error};

#[derive(Clone)]
pub struct ImportWorker {
    paths: ProjectPaths,
    pending: Arc<Mutex<HashSet<String>>>,
    blocked: Arc<Mutex<HashSet<String>>>,
    thumbs: Arc<super::worker::ThumbWorker>,
    filmstrip: Arc<FilmstripWorker>,
}

const FILMSTRIP_FRAMES: u32 = 10;

impl ImportWorker {
    pub fn new(
        paths: ProjectPaths,
        thumbs: Arc<super::worker::ThumbWorker>,
        filmstrip: Arc<FilmstripWorker>,
    ) -> Self {
        Self {
            paths,
            pending: Arc::new(Mutex::new(HashSet::new())),
            blocked: Arc::new(Mutex::new(HashSet::new())),
            thumbs,
            filmstrip,
        }
    }

    pub fn block_project(&self, project_id: &str) {
        let pid = project_id.trim();
        if pid.is_empty() {
            return;
        }
        self.blocked
            .lock()
            .expect("import block")
            .insert(pid.to_string());
        self.pending.lock().expect("import queue").remove(pid);
        self.thumbs.block_project(pid);
    }

    fn is_blocked(&self, project_id: &str) -> bool {
        self.blocked
            .lock()
            .expect("import block")
            .contains(project_id)
    }

    pub fn enqueue(&self, project_id: &str) {
        let pid = project_id.trim();
        if pid.is_empty() || self.is_blocked(pid) {
            return;
        }
        self.pending
            .lock()
            .expect("import queue")
            .insert(pid.to_string());
    }

    pub fn enqueue_recoverable_projects(&self) -> Result<usize, String> {
        let global = open_global(&self.paths).map_err(|e| e.to_string())?;
        let mut queued = 0usize;
        for project_id in list_project_ids(&global).map_err(|e| e.to_string())? {
            if self.is_blocked(&project_id) {
                continue;
            }
            let conn = open_ingest(&self.paths, &project_id).map_err(|e| e.to_string())?;
            reset_processing_ingest_jobs(&conn).map_err(|e| e.to_string())?;
            let count: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM ingest_assets
                     WHERE import_status IN ('queued', 'processing')",
                    [],
                    |r| r.get(0),
                )
                .unwrap_or(0);
            if count > 0 {
                self.enqueue(&project_id);
                queued += 1;
            }
        }
        Ok(queued)
    }

    pub fn spawn(self: Arc<Self>) {
        tokio::spawn(async move {
            loop {
                let batch: Vec<String> = {
                    let mut set = self.pending.lock().expect("import queue");
                    set.drain().collect()
                };
                if batch.is_empty() {
                    tokio::time::sleep(Duration::from_secs(2)).await;
                    continue;
                }
                for project_id in batch {
                    let worker = self.clone();
                    let pid_log = project_id.clone();
                    let thumbs = self.thumbs.clone();
                    let result =
                        tokio::task::spawn_blocking(move || worker.process_project(&project_id))
                            .await;
                    match result {
                        Ok(Ok(count)) if count > 0 => {
                            info!("ingest import: project={} processed={}", pid_log, count);
                            thumbs.enqueue_proxy_generate(&pid_log, &[]);
                        }
                        Ok(Ok(_)) => {}
                        Ok(Err(e)) => warn!("ingest import: project={} err={}", pid_log, e),
                        Err(e) => warn!("ingest import: project={} task err={}", pid_log, e),
                    }
                }
            }
        });
    }

    fn process_project(&self, project_id: &str) -> Result<usize, String> {
        if self.is_blocked(project_id) {
            return Ok(0);
        }
        ensure_project_dirs(&self.paths, project_id).map_err(|e| e.to_string())?;
        let conn = open_ingest(&self.paths, project_id).map_err(|e| e.to_string())?;
        reconcile_thumbnail_rows(&self.paths, project_id, &conn).map_err(|e| e.to_string())?;

        let project =
            project_settings_snapshot(&self.paths, project_id).unwrap_or_else(|_| json!({}));
        let breaking = is_breaking_news(&project);
        let copy_proxy = proxy_policy_copy(&project);

        let mut stmt = conn
            .prepare(
                "SELECT source_id, clip_id, source_path, original_path, proxy_path,
                        project_proxy_path, card_thumb_path, file_extension,
                        read_from_card, card_locked, poster_source, import_status
                 FROM ingest_assets
                 WHERE import_status IN ('queued', 'processing')
                 ORDER BY clip_id",
            )
            .map_err(|e| e.to_string())?;
        let rows: Vec<IngestAssetRow> = stmt
            .query_map([], IngestAssetRow::from_row)
            .map_err(|e| e.to_string())?
            .collect::<Result<_, _>>()
            .map_err(|e| e.to_string())?;
        let had_rows = !rows.is_empty();

        let proxy_dir = self.paths.project_dir(project_id).join("proxy");
        fs::create_dir_all(&proxy_dir).map_err(|e| e.to_string())?;

        let mut done = 0usize;
        for row in rows {
            if self.is_blocked(project_id) {
                break;
            }
            conn.execute(
                "UPDATE ingest_assets SET import_status = 'processing' WHERE source_id = ?1 AND clip_id = ?2",
                params![row.source_id, row.clip_id],
            )
            .map_err(|e| e.to_string())?;
            queue_ingest_job(&conn, "import", &row.source_id, &row.clip_id)
                .map_err(|e| e.to_string())?;
            mark_ingest_job_processing(&conn, "import", &row.source_id, &row.clip_id)
                .map_err(|e| e.to_string())?;

            let meta = ingest_asset_meta(&row.meta_input_without_project_proxy());
            let result = if breaking {
                import_breaking_card(&meta, &project, copy_proxy, &proxy_dir, &row.clip_id)
            } else {
                let src = import_source_path(&meta, &project);
                match src {
                    Some(path) if path.is_file() => {
                        let dest = copy_into_proxy(&proxy_dir, &row.clip_id, &path)?;
                        Ok((dest, "ready".to_string(), false))
                    }
                    Some(path) => Err(format!("izvor ne postoji: {}", path.display())),
                    None => Err("metadata nema putanju medija".into()),
                }
            };

            match result {
                Ok((dest_or_link, asset_status, on_card)) => {
                    let project_proxy_path = if dest_or_link.is_file() {
                        dest_or_link.to_string_lossy().to_string()
                    } else {
                        String::new()
                    };
                    let read_from_card = on_card;
                    let card_locked = on_card;
                    let poster = thumbnail_path(&self.paths, project_id, &row.clip_id);
                    let thumb_st = if poster.is_file() { "ready" } else { "pending" };
                    let thumb_path = if poster.is_file() {
                        poster.to_string_lossy().to_string()
                    } else {
                        String::new()
                    };
                    conn.execute(
                        "UPDATE ingest_assets SET
                            import_status = 'imported',
                            status = ?3,
                            thumb_status = ?4,
                            thumb_error = '',
                            project_proxy_path = ?5,
                            thumb_path = CASE WHEN ?6 = '' THEN thumb_path ELSE ?6 END,
                            read_from_card = ?7,
                            card_locked = ?8,
                            metadata_json = '{}'
                         WHERE source_id = ?1 AND clip_id = ?2",
                        params![
                            row.source_id,
                            row.clip_id,
                            asset_status,
                            thumb_st,
                            project_proxy_path,
                            thumb_path,
                            if read_from_card { 1 } else { 0 },
                            if card_locked { 1 } else { 0 },
                        ],
                    )
                    .map_err(|e| e.to_string())?;
                    done += 1;
                    if dest_or_link.is_file() {
                        self.filmstrip.enqueue(
                            project_id,
                            &row.clip_id,
                            &dest_or_link,
                            FILMSTRIP_FRAMES,
                        );
                    }
                    mark_ingest_job_done(&conn, "import", &row.source_id, &row.clip_id)
                        .map_err(|e| e.to_string())?;
                }
                Err(err) => {
                    row_import_error(&conn, &row.source_id, &row.clip_id, &err)
                        .map_err(|e| e.to_string())?;
                    mark_ingest_job_error(&conn, "import", &row.source_id, &row.clip_id, &err)
                        .map_err(|e| e.to_string())?;
                }
            }
        }
        if had_rows {
            bump_project_data_revision(&conn, "ingest").map_err(|e| e.to_string())?;
        }
        Ok(done)
    }
}

fn import_breaking_card(
    meta: &serde_json::Value,
    project: &serde_json::Value,
    copy_proxy: bool,
    proxy_dir: &Path,
    clip_id: &str,
) -> Result<(PathBuf, String, bool), String> {
    let proxy_on_card = meta
        .get("proxy_path")
        .and_then(|v| v.as_str())
        .map(PathBuf::from)
        .filter(|p| p.is_file());
    let original_on_card = meta
        .get("original_path")
        .or_else(|| meta.get("source_path"))
        .and_then(|v| v.as_str())
        .map(PathBuf::from)
        .filter(|p| p.is_file());

    if let Some(proxy) = proxy_on_card {
        if copy_proxy {
            let dest = copy_into_proxy(proxy_dir, clip_id, &proxy)?;
            Ok((dest, "ready".to_string(), false))
        } else {
            Ok((proxy, "on_card".to_string(), true))
        }
    } else if let Some(path) = original_on_card {
        // Ne kopiraj original — samo čitaj s kartice.
        Ok((path, "on_card".to_string(), true))
    } else {
        let _ = import_source_path(meta, project);
        Err("nema proxy ni originala na kartici".into())
    }
}

fn copy_into_proxy(proxy_dir: &Path, clip_id: &str, src: &Path) -> Result<PathBuf, String> {
    let safe = clip_id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect::<String>();
    let safe = if safe.is_empty() { "clip".into() } else { safe };
    let ext = src
        .extension()
        .and_then(|e| e.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("mp4");
    let dest = proxy_dir.join(format!("{}.{}", safe, ext));
    if src.canonicalize().map_err(|e| e.to_string())? == dest.canonicalize().unwrap_or(dest.clone())
    {
        return Ok(dest);
    }
    fs::copy(src, &dest).map_err(|e| format!("kopiranje: {e}"))?;
    Ok(dest)
}
