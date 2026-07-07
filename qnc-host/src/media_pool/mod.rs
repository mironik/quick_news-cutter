mod api;
mod db;
mod ingest_db;
mod store;
mod transcripts;
mod virtual_shots;
mod workflow;

pub use api::router;
pub(crate) use db::{add_virtual_shot, list_virtual_shots, update_virtual_shot};
pub(crate) use ingest_db::proxy_path_for_clip;
pub(crate) use store::{list_clips_enriched, mark_filmstrip_building};
pub(crate) use transcripts::{get_transcript, save_transcript};
pub(crate) use virtual_shots::cover_path_for_shot;
