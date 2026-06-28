# QNC v2 recovery blueprint — DB-first plugin rebuild

Status: working recovery contract

This document defines how QNC v2 is recovered from the current partial Rust work and the original Jetson/QNC_v1 reference.

## Core rule

QNC v2 is database-first from end to end.

- SQLite is the only source of truth.
- Global state lives in `data/project_store.db`.
- Project and plugin workflow state lives in `{project_dir}/qnc_project.db`.
- Plugin JS, DOM, JSON files, batch files, and temporary runtime objects must not own workflow state.
- Each plugin tab is a standalone application.
- Plugins do not communicate directly with each other.
- Cross-plugin data access happens only through the project database and Rust APIs.
- The shell coordinates active project, workspace, tab lifecycle, and mount/show/hide.

## Source roles

| Source | Role |
|--------|------|
| Active Rust repo | Technical infrastructure only: Rust host, shell, SDK, SQLite access, components |
| Jetson/QNC_v1 | Behavioral reference for original plugins |
| Current v2 plugins | Partial sketches; not authoritative unless validated against this document |

Do not copy Python runtime, FastAPI server, Jetson setup scripts, CUDA/Riva assumptions, or v1 monoliths into the active v2 path.

## New v2 features

Not everything from the active Rust version should be discarded. New v2 features are classified separately:

| Class | Meaning |
|-------|---------|
| Keep | Already follows DB-first and matches product direction |
| Keep and harden | Useful feature, but must be tightened to this contract |
| Rewrite | Useful behavior, weak implementation |
| Drop | Conflicts with the architecture or product direction |

Default stance: keep the idea, reject weak persistence.

### Keyboard shortcuts

Keyboard shortcuts are a "keep and harden" feature.

Target contract:

- Static default preset catalog may live in `app/shell/keyboard-shortcuts.json`.
- User shortcut overrides live in `project_store.db` under `app_settings.keyboard_shortcuts_user`.
- Project/template-selected active preset lives in project settings as `keyboard_shortcuts.active_preset`.
- Runtime application of the active preset is a shell projection, not state ownership.
- Plugin shortcut bindings are scoped by plugin/tab id.
- Components may display and emit preset selection intent, but must not own shortcut state.
- Legacy `localStorage` may be read once for migration only, then cleared. It is not a fallback source of truth.
- `keyboard-shortcuts:changed` is an invalidation signal only.

The feature must remain, but any future custom binding editor must write through Rust API -> SQLite and reload the shell shortcut snapshot.

### Current v2 feature classification

| Feature | Class | Decision |
|---------|-------|----------|
| Rust host / Axum runtime | Keep | Product runtime; all backend work stays here |
| Per-project `qnc_project.db` | Keep | Core persistence model |
| `project_store.db` global state | Keep | Global project/shell state |
| Plugin SDK (`QNC.createPluginApp`, `ctx.store`, `ctx.action`) | Keep and harden | Good direction; enforce reload-after-write and no workflow cache |
| DB-first docs/guard/diagnostics | Keep and harden | Keep, expand checks as plugins are rebuilt |
| Native shell dialogs (`pick-directory`, `pick-files`) | Keep | Shell service, not workflow state |
| Keyboard shortcuts | Keep and harden | Keep feature; SQLite-backed user overrides and project/template preset |
| Component-first UI packages | Keep and audit | Components can stay if they render snapshots and emit intents only |
| Design tools | Keep as dev add-on | Non-production add-on; state must stay in global SQLite/settings, not runtime JSON |
| `sdk_demo` | Keep as scaffold only | Useful example; disabled/non-product |
| Story components and Rust `story` module | Rewrite against v1 behavior | Schema ideas useful; current plugin is not authoritative |
| Media Pool components and Rust `media_pool` module | Rewrite/harden against v1 behavior | Keep useful schema/API pieces, but validate behavior from original |
| Ingest Rust module | Keep and harden | Closest to target; validate against original ingest workflow |
| Project plugin | Keep and harden | Must be the stable entry point and workspace source |
| ASR module | Keep as placeholder | Core must not depend on AI; future AI plugin/capability only |
| Missing `shot_library` | Rebuild | Original v1 tab must become standalone plugin |
| Missing `search` / AI Search | Rebuild later | Reads transcript tables; AI capability stays optional |
| Missing `audio` | Rebuild later | Standalone plugin with project DB settings |
| Missing `preview` / export | Rebuild later | Standalone plugin with export job tables |

Rule: a "keep" decision does not exempt code from DB-first review. It only means the product idea survives the recovery.

## Plugin runtime loop

Every plugin follows the same workflow.

Read-only show:

```text
onShow
  -> GET /api/<plugin>/state?project_id=...
  -> Rust reads qnc_project.db
  -> orchestrator renders snapshot into components
```

User action:

```text
component emits intent
  -> orchestrator maps intent to action
  -> POST /api/<plugin>/<action>
  -> Rust writes qnc_project.db
  -> GET /api/<plugin>/state
  -> orchestrator renders the new snapshot
```

No step may be skipped for workflow-affecting operations.

## Allowed local JS state

Allowed in plugin JS:

- DOM listener cleanup handles
- timer handles
- `AbortController`
- video/audio element references
- in-flight request bookkeeping
- render-only dedupe tokens that can be discarded at any time

Forbidden in plugin JS:

- selected clip ids
- current clip id
- mark in/out
- active virtual shot
- transcript text/status
- ASR job state
- story parts, markers, covers
- export jobs
- audio mix settings
- any workflow field that must survive reload/navigation

## JSON rule

Allowed JSON:

- `plugin.json`
- `component.json`
- `registry.json`
- static defaults/seeds
- design demo/reference data

Forbidden JSON:

- live project state
- plugin workflow state
- shell module runtime state
- mirrors such as `projects.json` used as truth

If a value affects workflow and is not in SQLite, it is not application state.

## Original v1 plugin map

The Jetson/QNC_v1 reference contains these original plugin tabs:

| v1 tab | v2 plugin target | Status |
|--------|------------------|--------|
| `project` | `project` | exists, must be revalidated |
| `ingest` | `ingest` | exists, must be revalidated |
| `pool` / Media | `media_pool` | partial, must be revalidated |
| `storyboard` | `story` | partial, must be revalidated |
| `library` / Kadrovi | `shot_library` | missing |
| `search` / AI Search | `search` or `ai_search` | missing |
| `audio` | `audio` | missing |
| `preview` / Export | `export` or `preview` | missing |

## Database ownership

Global database: `data/project_store.db`

- projects
- active project
- project templates
- source templates
- module enable state
- shell/global settings
- global UI settings that are not project workflow

Project database: `{project_dir}/qnc_project.db`

- project settings
- project workflow steps/state
- ingest sources/assets/selection
- media pool clips/workflow/selection
- virtual shots
- filmstrips and filmstrip frames
- transcripts and transcript segments
- story parts/markers/marker slots/covers
- shot library state and categories
- search state
- audio mix settings
- export jobs and preview timeline

## Initial target schemas

These are target ownership areas, not final SQL definitions.

### Project

- `project_settings`
- `project_settings_kv`
- `project_template_snapshot`
- `project_snapshot_kv`
- `project_workflow_steps`
- `project_workflow_state`
- `project_workflow_step_kv`

### Ingest

- `ingest_sources`
- `ingest_assets`
- `ingest_selection`
- `ingest_jobs`

Avoid storing business state in `metadata_json` when a typed column is appropriate.

### Media Pool

- `pool_clips`
- `media_pool_workflow`
- `media_pool_selection`
- `virtual_shots`
- `clip_transcripts`
- `clip_transcript_segments`

Avoid `state_json` and `data_json` for fields that are part of workflow. Use typed columns.

### Filmstrip

- `filmstrips`
- `filmstrip_frames`

### Story

- `story_state`
- `story_parts`
- `story_markers`
- `story_marker_slots`
- `story_covers`

### Shot Library

- `shot_library_state`
- `shot_categories`
- read virtual shots through Rust/database, not plugin JS

### Search

- `search_state`
- reads `clip_transcripts` and segments from the project database

### Audio

- `audio_mix_settings`
- `audio_preview_jobs`

### Export / Preview

- `export_jobs`
- `export_artifacts`
- `preview_timeline`

## Rebuild order

1. Lock and enforce this DB-first recovery contract.
2. Revalidate `project` against v1 behavior and DB-first rules.
3. Revalidate `ingest`.
4. Rebuild `media_pool` contract: clips, selection, marks, virtual shots, transcripts, filmstrip.
5. Rebuild `story`.
6. Add missing standalone plugins: `shot_library`, `search`, `audio`, `export/preview`.

## Background process parity

The old Jetson/QNC_v1 app worked partly because background processes kept doing work after UI actions. QNC v2 must keep the useful behavior, but not the old implementation style.

Rule: every background process is SQLite-backed. An in-memory queue is allowed only as a wakeup/throughput optimization. Job identity, status, progress, errors, inputs, and output artifact paths must be recoverable from `qnc_project.db`. On host startup, workers must reconcile `queued` and interrupted `processing` rows before accepting new work.

| v1 background behavior | v2 status | Decision |
|------------------------|-----------|----------|
| Ingest import/process used FastAPI background work and thread pools | Rust `ImportWorker` exists and writes `ingest_assets.import_status` | Keep; add startup recovery and typed `ingest_jobs` |
| Thumbnail/poster warmup after ingest | Rust `ThumbWorker` exists and writes DB-backed thumb status/artifacts | Keep; persist jobs if retry/recovery must survive restart |
| Filmstrip/timeline thumbnail build | Rust `FilmstripWorker` exists and writes `filmstrips` / `filmstrip_frames` | Keep; in-memory queue is acceptable only if recoverable from DB rows |
| ASR transcription stream/batch | v2 has placeholder/stream surface, but no DB job owner | Rebuild as DB-backed ASR/transcript jobs before Search depends on it |
| Shot mining daemon (`qnc-shot-mining`) | Missing in v2 | Rebuild later as optional capability; writes virtual shots/categories through SQLite |
| Export status/start worker | v1 was mostly stubbed | Build fresh DB-backed `export_jobs`; do not copy stub contract as truth |
| Plan B XML export | v1 generated XML from committed story/EDL | Rebuild from typed Story/export projection |
| Audio preview/mix worker | v1 endpoints were mostly stubs | Build fresh from `audio_mix_settings` / `audio_preview_jobs` |
| Preview timeline/render | v1 endpoints were mostly stubs | Build fresh from `preview_timeline` and Story/export projection |

Current v2 worker risk:

- `ImportWorker`, `ThumbWorker`, and `FilmstripWorker` start from `qnc-host/src/main.rs`.
- Their runtime queues are currently in-memory. The database stores much of the artifact/status state, but startup recovery is not yet complete.
- `ImportWorker` still calls Media Pool sync directly after import. Target direction: Ingest writes imported asset/job state; Media Pool owns its own database read/sync on snapshot load.
- UI polling in Ingest and Media Pool is allowed only as refresh behavior. Polling must not become the source of workflow truth.

Recovery order for background work:

1. Preserve existing Rust import/thumb/filmstrip workers.
2. Add DB job tables and startup reconciliation for existing workers.
3. Remove backend module coupling from Ingest into Media Pool.
4. Rebuild `shot_library` and shot mining as optional, DB-backed capability.
5. Add ASR/transcript job persistence before rebuilding Search.
6. Add Story commit/export projection, then Plan B XML/export jobs.
7. Add audio and preview workers only after their DB ownership is defined.

## Keep / rewrite / discard

Keep:

- Rust host structure
- shell lifecycle
- plugin SDK pattern
- per-project `qnc_project.db`
- reusable components when they accept snapshots and emit intents only

Rewrite or heavily audit:

- existing plugin orchestrators
- any `state_json`, `data_json`, `metadata_json` workflow use
- any plugin-to-plugin JS coupling
- any direct DOM-as-state behavior

Discard from active v2 path:

- Python runtime/server/storage
- Jetson/CUDA/Riva defaults
- v1 setup and SMB scripts
- JSON runtime workflow state

## Validation gate

Before accepting any plugin rebuild:

- `cargo check` passes
- `.\test.ps1` passes
- `scripts\db-first-guard.ps1` passes
- no new runtime JSON workflow state
- no direct plugin-to-plugin JS calls
- every workflow write reloads its plugin snapshot from Rust/SQLite

## Plugin audit: Project

Status: keep and harden.

### Original v1 behavior

The v1 Project tab is a simple launcher:

- list projects
- create project
- open project
- delete project
- set active project
- switch to first workflow tab after open/create

Relevant v1 endpoints:

- `GET /api/projects`
- `POST /api/projects`
- `POST /api/projects/open`
- `POST /api/projects/delete`
- `GET /api/projects/workflow`
- `GET/POST /api/tabs/{tab_key}` for legacy tab slices

v1 used SQLite internally but still mirrored project/workflow JSON for backup. In v2, JSON mirrors are not truth.

### Current v2 additions to preserve

The active Rust version adds useful product features:

- project templates
- source templates
- template-derived project settings
- workspace tab selection from project settings
- workflow steps/state in `qnc_project.db`
- module enable state in `project_store.db`
- project tab UI snapshot in `project_store.db`
- keyboard shortcut preset in project/template settings
- native folder picking for project/export roots

These features stay.

### Target ownership

`project_store.db` owns:

- `projects`
- `active_project_id` in `app_settings`
- `project_templates`
- `source_templates`
- `project_template_kv`
- `project_template_sources`
- `source_template_kv`
- `module_state`
- project tab UI draft state
- keyboard shortcut user overrides

`qnc_project.db` owns:

- `project_settings`
- `project_settings_kv`
- `project_template_snapshot`
- `project_snapshot_kv`
- `project_workflow_steps`
- `project_workflow_state`
- `project_workflow_step_kv`
- `project_members`

### Target API contract

Snapshots:

- `GET /api/projects` -> project index and active project id
- `GET /api/project-templates` -> templates and source templates
- `GET /api/modules` -> module enable snapshot
- `GET /api/projects/ui-state` -> project tab draft UI state plus server-computed effective settings
- `GET /api/projects/{project_id}/settings` -> persisted project settings
- `GET /api/projects/{project_id}/workspace` -> workflow tabs/steps from `qnc_project.db`

Actions:

- `POST /api/projects/open`
- `POST /api/projects/delete`
- `POST /api/projects/from-template`
- `POST /api/project-templates`
- `POST /api/projects/ui-state`
- `POST /api/settings/keyboard-shortcuts`
- `POST /api/modules/{module_id}/enable`

### Keep

- Rust global/project DB split.
- Template and workspace model.
- KV tables replacing large settings JSON blobs.
- `keyboard_shortcuts.active_preset` in project/template settings.
- Native folder picker actions.
- Shell opening flow through `GET /api/projects/{id}/workspace`.

### Harden

- Project orchestrator must not derive workflow behavior beyond calling shell open-workspace lifecycle.
- Project UI draft state in `project_tab_ui_state` is allowed only for launcher/template form state, not workflow state of other plugins.
- `settings_override` is acceptable only as template/project creation draft, not as live workflow for active plugins.
- `collab_session_id` should be reviewed: if collaboration becomes product workflow, move it out of UI draft state into typed session/member tables.
- `project:opened`, `project:changed`, and related shell events are lifecycle/invalidation signals only.
- Delete/open flows should avoid plugin-to-plugin assumptions; shell decides footer/workspace from project DB.

### Rewrite / remove

- Do not restore v1 generic `GET/POST /api/tabs/{tab_key}` as a write path. Each plugin gets its own Rust API and typed tables.
- Do not use `projects.json` or `workflow.json` as live mirrors.
- Do not let Project own Ingest/Media/Story business state.

### First implementation checkpoint

Before changing Project code:

1. Decide how to handle dirty runtime `data/project_store.db`.
2. Run `scripts\db-first-guard.ps1`.
3. Run `.\test.ps1`.
4. Inspect whether `project_tab_ui_state` contains only draft launcher/template state.
5. Add Project-specific guard checks for forbidden workflow fields in Project JS/UI state.

## Plugin audit: Ingest

Status: keep and harden.

Ingest is the closest current module to the target architecture. It already uses Rust routes, component-first UI, and the project database. It must be hardened before it becomes the model for the other plugin rebuilds.

### Original v1 behavior

The v1 Ingest tab handled:

- source selection (`fx6_private`, `fx6_xdroot`, custom/local)
- source/card discovery
- FX6-style media grouping from card paths such as `PRIVATE/XDROOT/Clip` and `PRIVATE/XDROOT/Sub`
- selected clip import/process
- thumbnail/poster handling
- register/import files
- handoff to Media Pool after ingest

Relevant v1 endpoints:

- `POST /api/ingest/discover`
- `POST /api/ingest/process`
- `POST /api/ingest/scan`
- `POST /api/ingest/scan-inventory`
- `POST /api/ingest/register`
- `POST /api/ingest/metadata`
- legacy `GET /api/tabs/ingest`

v1 held selected clips and ingest UI state in JS objects. That behavior must not be copied. v1 is only a behavioral reference for scan/import semantics.

### Current v2 additions to preserve

The active Rust version adds useful pieces:

- per-project `ingest_assets` in `{project_dir}/qnc_project.db`
- `ingest_meta` for active source and browse/card paths
- typed ingest asset columns for source/original/proxy/project proxy/thumb/card thumb paths
- typed status columns for import and thumbnail processing
- native folder picking through shell API
- reusable components: `ingest-toolbar`, `ingest-source-picker`, `ingest-actions`, `ingest-clip-grid`, `media-thumb`, `folder-picker`
- background Rust import worker
- thumbnail copy/generation flow
- filmstrip enqueue after import
- Media Pool snapshot can read imported clips from the project database

These pieces stay, subject to the hardening rules below.

### Current v2 API contract

Snapshots:

- `GET /api/ingest/state?project_id=...` -> reads `qnc_project.db`
- `GET /api/ingest/thumbnail?project_id=...&clip_id=...` -> serves a stored thumbnail file path recorded in SQLite

Actions:

- `POST /api/ingest/source`
- `POST /api/ingest/selection`
- `POST /api/ingest/selection/toggle`
- `POST /api/ingest/selection/select-all`
- `POST /api/ingest/discover`
- `POST /api/ingest/import`
- `POST /api/ingest/browse`
- `POST /api/ingest/register-files`
- `POST /api/ingest/thumbs/copy-card`
- `POST /api/ingest/thumbs/from-proxy`

This route shape is acceptable because every workflow write goes through Rust and reloads the Ingest snapshot from SQLite.

### Target ownership

`qnc_project.db` owns:

- ingest source definitions or source-template references
- active source id
- browse path
- source scan/card root metadata
- discovered ingest assets
- selection state
- import status
- thumbnail status and paths
- import/thumb job rows

Allowed filesystem state:

- source media files outside the project
- copied project proxy files under the project directory
- thumbnail/poster image files under the project directory
- filmstrip image files under the project directory

All file paths that affect workflow must be recorded in SQLite. Files are artifacts, not source-of-truth workflow state.

### Keep

- Rust `qnc-host/src/ingest` as the backend owner for Ingest.
- `open_ingest()` using the project database.
- Ingest components as snapshot renderers that emit intents only.
- `qnc-ingest.js` SDK pattern: action -> Rust write -> snapshot reload -> render.
- Native `folder-picker`.
- Typed columns migrated out of `metadata_json`.
- Thumbnail polling timer as a technical refresh handle only.

### Harden

- Replace broad `ingest_meta` usage with typed tables/columns where the value is stable workflow state.
- Add an `ingest_sources` table instead of deriving all sources only from project settings at render time.
- Add `ingest_jobs` for import/thumb/discover job state; the import worker's in-memory `pending` set is only a wakeup optimization, not truth.
- Keep `metadata_json = '{}'` for workflow rows; permit JSON only for raw, non-authoritative probe details.
- Validate `source_id` against project/source tables before writes.
- Record scan/import errors per row or job in SQLite, not only as transient status text.
- `runtime.busy`, mount flags, and polling timer in JS are allowed technical state; selected clip ids and active source must stay in SQLite only.
- Shell event `project:changed` remains an invalidation signal only.

### Rewrite / remove

- Do not restore legacy `GET /api/tabs/ingest` or generic tab storage.
- Do not keep v1 JS selection sets or local ingest workflow objects.
- Do not make Ingest call Media Pool from JS. Current `ingest:import-queued` must become either a shell-level invalidation signal with no business payload dependency, or be replaced by Media Pool reloading from the database on show/poll.
- Avoid backend module coupling where Ingest directly owns Media Pool sync. Preferred target: Ingest writes imported rows/job status; Media Pool reads/syncs from the database in its own snapshot API.
- Do not add SMB/CIFS, Jetson, CUDA, or `/tmp/jetson_*` defaults to v2. Card/source discovery must stay multiplatform filesystem logic.

### First implementation checkpoint

Before changing Ingest code:

1. Run `scripts\db-first-guard.ps1`.
2. Run `.\test.ps1`.
3. Inspect `ingest_meta` values in a real project database and classify which keys need typed schema.
4. Add guard checks for `ingest:import-queued` direct plugin coupling.
5. Add or confirm tests for selection persistence, discover -> DB rows, import queue persistence, and reload-after-write behavior.

## Plugin audit: Media Pool

Status: rewrite/harden against v1 behavior.

Media Pool is usable infrastructure, but it is the highest-risk current plugin because it combines playback, clip selection, mark IN/OUT, virtual shots, transcripts, filmstrip jobs, keyboard shortcuts, and AI entry points. Every durable field must stay in `qnc_project.db`.

### Original v1 behavior

The v1 Media Pool handled:

- list imported/confirmed clips
- show Media Pool summary
- play proxy media
- show timeline thumbnails
- select clips for transcription/indexing
- mark IN/OUT and save virtual shots
- list/delete virtual shots
- load transcript text/segments
- queue or run ASR/AI-search related work
- handoff virtual shots to Shot Library / Storyboard

Relevant v1 endpoints:

- `GET /api/media-pool/clips`
- `POST /api/media-pool/confirm`
- `GET /api/media-pool/media`
- `GET /api/media-pool/thumbnail`
- `POST /api/media-pool/timeline/build`
- `POST /api/media-pool/virtual-shot`
- `DELETE /api/media-pool/virtual-shot/{shot_id}`
- `POST /api/media-pool/index`
- `GET /api/ai-search/transcript/{clip_id}`

The v1 JS held `pool.clips`, `pool.selected`, `pool.currentClipId`, `pool.markIn`, `pool.markOut`, `pool.virtualShots`, and `pool.transcripts`. In v2 those fields must be database-backed snapshots, not JS ownership.

### Current v2 additions to preserve

The active Rust version adds useful pieces:

- `pool_clips`
- `media_pool_workflow`
- `media_pool_workflow_selection`
- typed `current_clip_id`, `mark_in_sec`, `mark_out_sec`, `active_virtual_shot_id`
- `virtual_shots` with typed clip/source/quality/duration/in/out fields
- `clip_transcripts`
- `clip_transcript_segments`
- filmstrip/thumbnail serving through Rust
- Media Pool keyboard shortcuts scoped to `media_pool`
- Media Pool snapshot includes clips, summary, virtual shots, and workflow
- transcript migration from old files into SQLite

These pieces stay.

### Current v2 API contract

Snapshots:

- `GET /api/media-pool/clips?project_id=...` -> clips, summary, virtual shots, workflow
- `GET /api/media-pool/transcript?project_id=...&clip_id=...`

Actions:

- `POST /api/media-pool/workflow`
- `POST /api/media-pool/transcript`
- `POST /api/media-pool/timeline/build`
- `POST /api/media-pool/virtual-shot`
- `DELETE /api/media-pool/virtual-shot/{shot_id}`

Media/file serving:

- `GET /api/media-pool/media`
- `GET /api/media-pool/thumbnail`
- `GET /api/media-pool/virtual-shot/{shot_id}/thumb`

This route shape is acceptable if every action writes SQLite and reloads the Media Pool snapshot.

### Target ownership

`qnc_project.db` owns:

- imported pool clip membership
- selected pool clips
- current clip id
- mark IN/OUT
- active virtual shot id
- virtual shot metadata
- transcript status/body/segments
- filmstrip status and frame metadata
- ASR/job/indexing status if Media Pool exposes these controls

Allowed local JS state:

- player element reference and current playback position
- scrubber interaction state
- timer handles
- in-flight ASR mutex set
- last render signature and previous clip list for DOM diffing
- thumbnail revision counter for cache busting

Forbidden local JS state:

- selected clip ownership
- durable current clip
- durable mark IN/OUT
- virtual shot list ownership
- transcript cache as source of truth
- ASR job status as source of truth

### Keep

- Rust `qnc-host/src/media_pool` as Media Pool backend.
- Snapshot-driven `qnc-media-pool.js` pattern where workflow reads from `ctx.store`.
- `media_pool_workflow_selection` instead of JS `Set`.
- Keyboard shortcuts for play/pause, IN, OUT, save shot, frame stepping.
- Filmstrip worker and typed filmstrip tables.
- Transcript typed tables.
- `list_clips_enriched()` reading imported Ingest clips from the project database.

### Harden

- Remove `state_json` as live workflow storage after migration. It may remain only as a legacy migration source.
- Split `virtual_shots.data_json` into typed columns for `cover_path`, `out_cover_path`, `in_tc`, `out_tc`, `description`, and category/tag linkage when Shot Library is rebuilt.
- Make `transcript.save` the only persistence path for transcripts in Media Pool. Old transcript files may be migration input only.
- Make ASR/transcription a job table or standalone plugin capability. Media Pool may request transcription, but persistent status belongs in SQLite.
- `handles.transcribingClips` is allowed only as an in-flight mutex; UI status must be `clip_transcripts.status` or a typed job row.
- `ingest:import-queued` must not be a business dependency. Media Pool should reload/sync from SQLite on show or on shell invalidation.
- `clips.list` may sync `pool_clips` from imported ingest rows, but this is Media Pool-owned read/sync logic.
- Validate all workflow patches against known pool clip ids.
- Do not let Media Pool write Story or Shot Library state directly. It only writes virtual shots; other plugins read them from the database.

### Rewrite / remove

- Remove v1 `POST /api/media-pool/confirm` concept from the v2 flow. Ingest import status in SQLite is enough.
- Do not restore `pool.selected`, `pool.currentClipId`, `pool.markIn`, `pool.markOut`, `pool.virtualShots`, or `pool.transcripts` as JS-owned state.
- Do not call `/api/ai-search/transcribe-stream` directly as durable workflow. Replace with Rust job/API that records status in SQLite, then streams progress as optional UI feedback.
- Do not store Shot Library categories only inside `virtual_shots.data_json`.
- Do not couple Media Pool to Storyboard/Story writes.

### First implementation checkpoint

Before changing Media Pool code:

1. Run `scripts\db-first-guard.ps1`.
2. Run `.\test.ps1`.
3. Add guard checks for `state_json`, `data_json`, direct `/api/ai-search/transcribe-stream`, and `ingest:import-queued`.
4. Add tests for `workflow.patch` persistence and reload.
5. Add tests for transcript save/load using `clip_transcripts` and `clip_transcript_segments`.
6. Add tests for virtual shot creation and deletion with typed IN/OUT fields.

## Plugin audit: Story

Status: rewrite/harden against v1 behavior.

The current Story module has a stronger database shape than the original v1 Storyboard, but it is not yet product-complete. Keep the schema direction, but validate the workflow against the original editorial behavior.

### Original v1 behavior

The v1 Storyboard handled:

- load story tab draft
- save story draft
- save EDL
- commit story
- append EDL segment
- use story EDL for export
- work with parts, markers, marker slots, and selected shot

Relevant v1 endpoints:

- `GET /api/storyboard/load`
- `POST /api/storyboard/save`
- `POST /api/storyboard/commit`
- `POST /api/storyboard/segment`
- export reads story/EDL state

v1 accepted broad JSON payloads for `edl`, `parts`, `markers`, and `marker_slots`. In v2 those payloads must be represented by typed project database tables.

### Current v2 additions to preserve

The active Rust version adds useful pieces:

- `story_state`
- `story_parts`
- `story_markers`
- `story_marker_slots`
- `story_covers`
- typed selected part/slot/cover fields
- materialized marker slots derived from markers
- cover normalization when marker slots change
- component-first Story UI
- snapshot route `GET /api/story/state`
- per-action Rust writes followed by snapshot reload

These pieces stay.

### Current v2 API contract

Snapshot:

- `GET /api/story/state?project_id=...`

Actions:

- `POST /api/story/part/create`
- `POST /api/story/part/update`
- `POST /api/story/part/delete`
- `POST /api/story/part/reorder`
- `POST /api/story/part/select`
- `POST /api/story/marker/create`
- `POST /api/story/marker/delete`
- `POST /api/story/marker/move`
- `POST /api/story/marker_slot/select`
- `POST /api/story/cover/create`
- `POST /api/story/cover/update`
- `POST /api/story/cover/delete`
- `POST /api/story/cover/select`

This route shape is acceptable, but missing product actions must be added before Story is considered recovered.

### Target ownership

`qnc_project.db` owns:

- selected part id
- selected virtual shot id
- selected marker slot id
- selected cover id
- story parts
- story text and titles
- part timing and virtual shot linkage
- markers and marker slots
- covers
- draft updated time
- committed time
- export/EDL projection or typed export timeline rows

Allowed local JS state:

- preview overlay open/closed state
- preview label
- technical busy flag
- playhead ratio for transient UI preview

Forbidden local JS state:

- story parts
- marker ownership
- marker slot ownership
- cover ownership
- committed/draft story state
- EDL truth
- selected shot/part/slot/cover ownership

### Keep

- Rust `qnc-host/src/story` as the backend owner for Story.
- Typed story tables instead of v1 JSON draft blobs.
- Materialized marker slot model.
- Cover rows tied to marker slots.
- Component-first Story UI.
- `project:changed` as invalidation only.

### Harden

- Add real `commit` action that writes committed state in SQLite.
- Add export-facing Story/EDL projection from typed tables; do not restore JSON EDL as truth.
- Populate Story virtual shot data from `virtual_shots` in the project database through Rust. Current `virtual_shots: []` in `qnc-story.js` is a placeholder.
- Validate `clip_id` and `virtual_shot_id` references against Media Pool/virtual shot tables.
- Replace direct document `keydown` handling with shell keyboard shortcut binding scoped to `story`.
- If playhead position becomes durable product state, move it to `story_state`; otherwise keep it transient only.
- Ensure deleting/reordering parts keeps markers, slots, covers, and selected ids consistent in one SQLite transaction.
- Keep TEST/preview as UI behavior, but actual preview/export must be backed by typed project DB rows.

### Rewrite / remove

- Do not restore v1 broad `POST /api/storyboard/save` JSON blob as a persistence endpoint.
- Do not store EDL JSON as live truth.
- Do not let Story write Media Pool or Shot Library state directly.
- Do not let Story components own part/marker/cover arrays.
- Do not keep placeholder `story.commit` and `story.test` as final behavior.

### First implementation checkpoint

Before changing Story code:

1. Run `scripts\db-first-guard.ps1`.
2. Run `.\test.ps1`.
3. Add guard checks for broad Story JSON save paths and direct document-level Story shortcuts.
4. Add tests for part create/update/delete/reorder persistence.
5. Add tests for marker slot recomputation and cover normalization.
6. Add tests for Story reading virtual shots from the project database.
7. Define the typed export/EDL projection before implementing commit/export.
