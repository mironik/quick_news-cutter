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
    "plugins\qstory\static\qnc-qstory.js",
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

$pluginNavigationFiles = Get-ChildItem -Path (Join-Path $Root "plugins") -Recurse -File -Filter "*.js"
foreach ($file in $pluginNavigationFiles) {
    $text = Get-Content $file.FullName -Raw
    if ($text -match 'QNC\.switchTab\s*(\?\.|\()') {
        $rel = Resolve-Path -Path $file.FullName -Relative
        Fail "${rel}: plugin directly controls shell navigation with QNC.switchTab"
    }
}
$ingestJs = Join-Path $Root "plugins\ingest\static\qnc-ingest.js"
$ingestNavigationRaw = Get-Content $ingestJs -Raw
if ($ingestNavigationRaw -notmatch 'QNC\.advanceWorkflow\([''"]ingest[''"]\)') {
    Fail "ingest import must delegate next-step navigation to shell workflow"
}
Write-Host "OK    plugins do not control form-to-form navigation"
Write-Host "OK    ingest delegates workflow advance to shell"

$ingestRustFiles = Get-ChildItem -Path (Join-Path $Root "qnc-host\src\ingest") -Recurse -File -Filter "*.rs"
foreach ($file in $ingestRustFiles) {
    $text = Get-Content $file.FullName -Raw
    if ($text -match 'crate::media_pool|sync_pool_from_ingest_db') {
        $rel = Resolve-Path -Path $file.FullName -Relative
        Fail "${rel}: direct ingest -> media_pool Rust coupling"
    }
}
Write-Host "OK    no direct ingest -> media_pool Rust coupling"

$serviceNamespaces = @(
    "shell",
    "health",
    "settings",
    "modules",
    "collab",
    "projects",
    "project-templates",
    "asr",
    "ai-search",
    "translation"
)
$productionPluginNamespaces = @{
    "ingest" = "ingest"
    "media_pool" = "media-pool"
    "project" = "project"
    "sdk_demo" = "sdk-demo"
    "story" = "story"
    "qstory" = "qstory"
}
foreach ($entry in $productionPluginNamespaces.GetEnumerator()) {
    $pluginDir = Join-Path $Root ("plugins\" + $entry.Key)
    if (-not (Test-Path $pluginDir)) { continue }
    $jsFiles = Get-ChildItem -Path $pluginDir -Recurse -File -Filter "*.js"
    foreach ($file in $jsFiles) {
        $text = Get-Content $file.FullName -Raw
        $matches = [regex]::Matches($text, '/api/([a-zA-Z0-9_-]+)')
        foreach ($match in $matches) {
            $namespace = $match.Groups[1].Value
            if ($namespace -eq $entry.Value -or $serviceNamespaces -contains $namespace) {
                continue
            }
            $rel = Resolve-Path -Path $file.FullName -Relative
            Fail "${rel}: plugin '$($entry.Key)' directly calls foreign API namespace '/api/$namespace'"
        }
    }
}
Write-Host "OK    no plugin -> foreign plugin HTTP namespace coupling"

$ownedComponentChecks = @(
    @{ Owner = "story"; Path = "app\components\story-virtual-shots" },
    @{ Owner = "qstory"; Path = "app\components\qstory-virtual-shots" }
)
foreach ($check in $ownedComponentChecks) {
    $componentDir = Join-Path $Root $check.Path
    if (-not (Test-Path $componentDir)) { continue }
    $jsFiles = Get-ChildItem -Path $componentDir -Recurse -File -Filter "*.js"
    foreach ($file in $jsFiles) {
        $text = Get-Content $file.FullName -Raw
        $matches = [regex]::Matches($text, '/api/([a-zA-Z0-9_-]+)')
        foreach ($match in $matches) {
            $namespace = $match.Groups[1].Value
            if ($namespace -eq $check.Owner -or $serviceNamespaces -contains $namespace) {
                continue
            }
            $rel = Resolve-Path -Path $file.FullName -Relative
            Fail "${rel}: component owned by '$($check.Owner)' calls foreign API namespace '/api/$namespace'"
        }
    }
}
Write-Host "OK    owned components do not call foreign plugin HTTP namespaces"

$coreComponentFiles = @(
    "app\components\media-thumb\component.js",
    "app\components\filmstrip-viewer\component.js",
    "app\components\editorial-timeline\component.js"
)
foreach ($rel in $coreComponentFiles) {
    $path = Join-Path $Root $rel
    if (-not (Test-Path $path)) { continue }
    $text = Get-Content $path -Raw
    if ($text -match '/api/(ingest|media-pool|story|qstory|project)(/|["''?])') {
        Fail "${rel}: shared core component hard-codes a production form API namespace"
    }
}
Write-Host "OK    shared core components do not hard-code form API namespaces"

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

$qstoryJs = Join-Path $Root "plugins\qstory\static\qnc-qstory.js"
$qstoryStore = Join-Path $Root "plugins\qstory\static\qstory-state-store.js"
$qstoryManifest = Join-Path $Root "plugins\qstory\plugin.json"
if (-not (Test-Path $qstoryStore)) {
    Fail "qstory DB state store module is missing"
}
$qstoryRaw = Get-Content $qstoryJs -Raw
$qstoryStoreRaw = Get-Content $qstoryStore -Raw
$qstoryManifestRaw = Get-Content $qstoryManifest -Raw
if ($qstoryRaw -match 'ctx\.api\.get\(\s*[''"]/state' -or $qstoryRaw -match 'ctx\.action\(') {
    Fail "qstory orchestrator directly owns DB snapshot/mutation transport"
}
if ($qstoryStoreRaw -match '\bdocument\b|querySelector|createElement') {
    Fail "qstory state store contains DOM access"
}
if ($qstoryManifestRaw -notmatch 'qstory-state-store\.js') {
    Fail "qstory manifest does not load qstory-state-store module"
}
Write-Host "OK    qstory DB transport isolated from form orchestrator"

$qstoryPlaybackJs = Join-Path $Root "plugins\qstory\static\qstory-playback.js"
if (-not (Test-Path $qstoryPlaybackJs)) {
    Fail "qstory playback module is missing"
}
$qstoryPlaybackRaw = Get-Content $qstoryPlaybackJs -Raw
if ($qstoryManifestRaw -notmatch 'qstory-playback\.js') {
    Fail "qstory manifest does not load qstory-playback module"
}

$playStart = $qstoryPlaybackRaw.IndexOf("async function playQStoryTimeline")
$playEnd = $qstoryPlaybackRaw.IndexOf("function activateQStoryPlayer", $playStart)
if ($playStart -lt 0 -or $playEnd -le $playStart) {
    Fail "qstory playback section could not be verified"
}
$playbackRaw = $qstoryPlaybackRaw.Substring($playStart, $playEnd - $playStart)
if ($playbackRaw -match 'QNC\.api|ctx\.api|ctx\.action|fetch\(') {
    Fail "qstory playback loop performs DB/API transport"
}
$qstoryTimelineComponent = Join-Path $Root "app\components\qstory-cut-part\component.js"
$qstoryTimelineRaw = Get-Content $qstoryTimelineComponent -Raw
if ($qstoryTimelineRaw -match '\blane\.clientWidth\b') {
    Fail "qstory playhead forces timeline layout reads during playback"
}
if ($qstoryRaw -match 'qstory-source-editor-workspace|document\.createElement\([''"]section[''"]\)') {
    Fail "qstory orchestrator builds source editor DOM instead of using its SDK component"
}
$qstoryVirtualRender = Join-Path $Root "plugins\qstory\static\qstory-virtual-render.js"
$qstoryVirtualRenderRaw = Get-Content $qstoryVirtualRender -Raw
if ($qstoryVirtualRenderRaw -match 'rel\s*=\s*[''"]prefetch|preloadOnElement|warmUrls|qncVirtualPreload') {
    Fail "qstory virtual render performs unbounded media warming"
}
$qstoryPreviewHtml = Get-Content (Join-Path $Root "app\components\qstory-preview-overlay\component.html") -Raw
if ($qstoryPreviewHtml -match 'preload=[''"]auto[''"]') {
    Fail "qstory preview video uses unbounded preload=auto"
}
$editorAssetsRaw = Get-Content (Join-Path $Root "qnc-host\src\editor_assets.rs") -Raw
if ($editorAssetsRaw -notmatch 'media_chunk_bytes' -or $editorAssetsRaw -notmatch 'chunk_sec\.clamp\(0\.25,\s*10\.0\)') {
    Fail "qstory media endpoint does not enforce <=10 second response chunks"
}
if (
    $qstoryPlaybackRaw -notmatch '/api/qstory/virtual-stream' -or
    $editorAssetsRaw -notmatch 'frames:v' -or
    $editorAssetsRaw -notmatch 'ensure_virtual_stream'
) {
    Fail "qstory playback does not use frame-precise virtual IN/OUT streams"
}
$qstoryExportXmlRaw = Get-Content (Join-Path $Root "qnc-host\src\qstory\export_xml.rs") -Raw
if (
    $qstoryExportXmlRaw -match 'prefer_original' -or
    $qstoryExportXmlRaw -match 'project_proxy_path,\s*proxy_path'
) {
    Fail "qstory XML export can fall back to proxy instead of original master"
}
Write-Host "OK    qstory playback loop is storage-independent"
Write-Host "OK    qstory playhead overlay has no forced layout read"
Write-Host "OK    qstory source editor DOM belongs to its SDK component"
Write-Host "OK    qstory media loading is bounded to 10-second chunks"
Write-Host "OK    qstory preview streams exact proxy frames; XML links original masters"

$registry = Join-Path $Root "app\components\registry.json"
if (Test-Path $registry) {
    $regRaw = Get-Content $registry -Raw
    if ($regRaw -match '"owns_state"\s*:\s*true') {
        Fail "registry.json contains owns_state: true"
    }
    $qstoryManifestJson = $qstoryManifestRaw | ConvertFrom-Json
    $registryJson = $regRaw | ConvertFrom-Json
    $qstoryVersion = [string]$qstoryManifestJson.asset_version
    $qstoryComponents = $registryJson.components.PSObject.Properties |
        Where-Object { $_.Value.source_plugin_id -eq "qstory" }
    foreach ($component in $qstoryComponents) {
        if ([string]$component.Value.version -ne $qstoryVersion) {
            Fail "qstory component '$($component.Name)' version '$($component.Value.version)' differs from release '$qstoryVersion'"
        }
    }
    $qstoryComponentManifests = Get-ChildItem -Path (Join-Path $Root "app\components") -Directory -Filter "qstory-*" |
        ForEach-Object { Join-Path $_.FullName "component.json" } |
        Where-Object { Test-Path $_ }
    foreach ($componentManifest in $qstoryComponentManifests) {
        $componentJson = Get-Content $componentManifest -Raw | ConvertFrom-Json
        if ([string]$componentJson.version -ne $qstoryVersion) {
            $rel = Resolve-Path -Path $componentManifest -Relative
            Fail "${rel}: version '$($componentJson.version)' differs from qstory release '$qstoryVersion'"
        }
    }
    Write-Host "OK    qstory scripts and components share release $qstoryVersion"
    Write-Host "OK    component registry owns_state"
}

Write-Host ""
Write-Host "DB-first guard passed."
