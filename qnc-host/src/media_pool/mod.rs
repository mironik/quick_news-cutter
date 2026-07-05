mod api;
mod db;
mod ingest_db;
mod store;
mod transcripts;
mod virtual_shots;
mod workflow;

pub use api::router;
pub(crate) use ingest_db::proxy_path_for_clip;
pub(crate) use transcripts::{get_transcript, save_transcript};
