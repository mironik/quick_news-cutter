# Static DB-first guard — no server required.
# Fails on patterns that indicate workflow state in plugin JS or stale sdk_demo manifest.
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)

function Fail($msg) {
    Write-Host "FAIL  $msg"
    exit 1
}

function Warn($msg) {
    Write-Host "WARN  $msg"
}

Write-Host "DB-first guard (static)"
Write-Host "Root: $Root"
Write-Host ""

$requiredDocs = @(
    "docs\architecture-db-first.md",
    "docs\plugin-sdk-v1.md"
)
foreach ($rel in $requiredDocs) {
    if (-not (Test-Path (Join-Path $Root $rel))) {
        Fail "missing doc: $rel"
    }
}
Write-Host "OK    required docs present"

$sdkDemo = Join-Path $Root "plugins\sdk_demo\plugin.json"
if (-not (Test-Path $sdkDemo)) { Fail "missing plugins/sdk_demo/plugin.json" }
$sdkRaw = Get-Content $sdkDemo -Raw
if ($sdkRaw -match 'in_memory_demo|"in_memory"') {
    Fail "sdk_demo plugin.json uses in_memory persistence"
}
if ($sdkRaw -match 'in-memory Rust state') {
    Fail "sdk_demo plugin.json description references in-memory Rust state"
}
if ($sdkRaw -notmatch 'project_db') {
    Fail "sdk_demo plugin.json missing project_db persistence"
}
Write-Host "OK    sdk_demo manifest"

$orchestrators = @(
    "plugins\ingest\static\qnc-ingest.js",
    "plugins\media_pool\static\qnc-media-pool.js",
    "plugins\project\static\qnc-project.js",
    "plugins\sdk_demo\static\qnc-sdk-demo.js",
    "plugins\story\static\qnc-story.js"
)
$forbidden = @(
    @{ Pattern = '\blet\s+pool\s*='; Label = "let pool = workflow store" },
    @{ Pattern = '\bconst\s+pool\s*='; Label = "const pool = workflow store" },
    @{ Pattern = '\btimelines\s*:\s*(\x7b\x7d|new\s)'; Label = "timelines object cache" },
    @{ Pattern = '\btranscripts\s*:\s*(\x7b\x7d|new\s)'; Label = "transcripts object cache" },
    @{ Pattern = 'QNC\.mediaPool\s*='; Label = "QNC.mediaPool global" }
)
foreach ($rel in $orchestrators) {
    $path = Join-Path $Root $rel
    if (-not (Test-Path $path)) { Fail "missing orchestrator: $rel" }
    $text = Get-Content $path -Raw
    foreach ($rule in $forbidden) {
        if ($text -match $rule.Pattern) {
            Fail "${rel}: $($rule.Label)"
        }
    }
    if ($text -match "document\.addEventListener\(['""]keydown['""]") {
        Fail "${rel}: production plugin must use QNC.keyboardShortcuts.bind for global shortcuts"
    }
}
Write-Host "OK    production orchestrators (no workflow object stores)"
Write-Host "OK    production orchestrators (shortcuts use shell service)"

$projectJs = Join-Path $Root "plugins\project\static\qnc-project.js"
$projRaw = Get-Content $projectJs -Raw
if ($projRaw -match 'async\s+onShow\s*\(\s*ctx\s*\)\s*\{[^}]*showProjectOnly') {
    Fail "project onShow must not call showProjectOnly (lifecycle re-entry loop)"
}
Write-Host "OK    project onShow lifecycle (no showProjectOnly re-entry)"

$mediaPool = Join-Path $Root "plugins\media_pool\static\qnc-media-pool.js"
$mp = Get-Content $mediaPool -Raw
if ($mp -match 'function\s+transcriptStatus\s*\([^)]*\)\s*\{[^}]*transcribingClips') {
    Fail "media_pool transcriptStatus uses transcribingClips for display status"
}
Write-Host "OK    media_pool transcriptStatus uses snapshot only"

$directPluginCouplingFiles = @(
    "plugins\ingest\static\qnc-ingest.js",
    "plugins\media_pool\static\qnc-media-pool.js",
    "plugins\media_pool\plugin.json"
)
foreach ($rel in $directPluginCouplingFiles) {
    $path = Join-Path $Root $rel
    if (-not (Test-Path $path)) { Fail "missing direct-coupling check target: $rel" }
    $text = Get-Content $path -Raw
    if ($text -match 'ingest:import-queued') {
        Fail "${rel}: direct ingest -> media_pool shell event coupling"
    }
}
Write-Host "OK    no direct ingest -> media_pool event coupling"

$ingestRustFiles = Get-ChildItem -Path (Join-Path $Root "qnc-host\src\ingest") -Recurse -File -Filter "*.rs"
foreach ($file in $ingestRustFiles) {
    $text = Get-Content $file.FullName -Raw
    if ($text -match 'crate::media_pool|sync_pool_from_ingest_db') {
        $rel = Resolve-Path -Path $file.FullName -Relative
        Fail "${rel}: direct ingest -> media_pool Rust coupling"
    }
}
Write-Host "OK    no direct ingest -> media_pool Rust coupling"

$mediaPoolDb = Join-Path $Root "qnc-host\src\media_pool\db.rs"
$mediaPoolDbRaw = Get-Content $mediaPoolDb -Raw
if ($mediaPoolDbRaw -match '\bdata_json\s*=\s*json!' -or $mediaPoolDbRaw -match 'params!\[[^\]]*\bdata_json\b') {
    Fail "media_pool virtual_shots writes business state into data_json"
}
if ($mediaPoolDbRaw -match '"cover_path":\s*data\.get|"in_tc":\s*data\.get|"out_tc":\s*data\.get') {
    Fail "media_pool list_virtual_shots reads workflow fields from data_json"
}
$mediaPoolVirtualShots = Join-Path $Root "qnc-host\src\media_pool\virtual_shots.rs"
$mediaPoolVirtualShotsRaw = Get-Content $mediaPoolVirtualShots -Raw
if ($mediaPoolVirtualShotsRaw -match 'data_json') {
    Fail "media_pool virtual_shots runtime uses data_json"
}
Write-Host "OK    media_pool virtual shots typed fields"

$mediaPoolWorkflow = Join-Path $Root "qnc-host\src\media_pool\workflow.rs"
$mediaPoolWorkflowRaw = Get-Content $mediaPoolWorkflow -Raw
if ($mediaPoolWorkflowRaw -match 'state_json') {
    Fail "media_pool workflow runtime uses state_json"
}
Write-Host "OK    media_pool workflow typed fields"

$storyJs = Join-Path $Root "plugins\story\static\qnc-story.js"
$storyRaw = Get-Content $storyJs -Raw
if ($storyRaw -match 'virtual_shots\s*:\s*\[\]') {
    Fail "story orchestrator uses placeholder virtual_shots: []"
}
if ($storyRaw -match 'ctx\.store|store\.get|store\.reload') {
    Fail "story orchestrator must read story state directly from Rust/SQLite API, not SDK store cache"
}
if ($storyRaw -match 'commit API u sljedećoj fazi') {
    Fail "story orchestrator uses placeholder commit"
}
Write-Host "OK    story state read through Rust/SQLite API"
Write-Host "OK    story commit uses backend action"

$registry = Join-Path $Root "app\components\registry.json"
if (Test-Path $registry) {
    $regRaw = Get-Content $registry -Raw
    if ($regRaw -match '"owns_state"\s*:\s*true') {
        Fail "registry.json contains owns_state: true"
    }
    Write-Host "OK    component registry owns_state"
}

Write-Host ""
Write-Host "DB-first guard passed."
