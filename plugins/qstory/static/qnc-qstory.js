/* QStory orkestrator — samo wiring: lifecycle, eventi, render koordinacija. Logika u qstory-*.js modulima. */
window.QNC = window.QNC || {};

(function (QNC) {
  if (!QNC.createPluginApp) {
    console.error('[QStory] QNC.createPluginApp nije učitan (qnc-plugin-sdk.js)');
    return;
  }
  if (
    !QNC.qstoryPartMath ||
    !QNC.qstoryPlaylist ||
    !QNC.qstoryPlayhead ||
    !QNC.qstoryStateStore ||
    !QNC.qstoryTimelineNav ||
    !QNC.qstoryViewModels ||
    !QNC.qstoryCommands ||
    !QNC.qstoryRender ||
    !QNC.qstorySourceMode ||
    !QNC.qstoryPlayback ||
    !QNC.qstoryTransport ||
    !QNC.qstoryShortcuts ||
    !QNC.qstoryLifecycle
  ) {
    console.error('[QStory] qstory moduli (plugin.json module_js) nisu učitani prije orkestratora');
    return;
  }

  const PM = QNC.qstoryPartMath;
  const PL = QNC.qstoryPlaylist;

  const runtime = {
    mounted: false,
    busy: false,
    rendering: false,
    renderPending: false,
    playing: false,
    paused: false,
    playPartId: '',
    playMode: '',
    qstoryVideoKey: '',
    preparedQStoryPlayer: null,
    playTimer: null,
    playToken: 0,
    playheadByPart: {},
    globalPlayheadSec: 0,
    playlist: null,
    previewOpen: false,
    previewLabel: '',
    selectedMarkerId: '',
    activeIoTarget: null,
    quickCoverMode: false,
    sourceMode: 'all',
    sourceClipId: '',
    sourceDraft: null,
    sourcePreviewActive: false,
    sourceAssetTimer: null,
    sourceAssetAttempt: 0,
    stateStore: null,
    state: {},
  };
  const PH = QNC.qstoryPlayhead.create(runtime, PM);
  const PLUGIN_CTX = { pluginId: 'qstory' };
  const TIMELINE_STRUCTURE_V = '1.6.6';
  const SOURCE_TIMELINE_ID = '__qstory_source_clip__';

  function panel() {
    return document.getElementById('panel-qstoryboard');
  }

  function q(selector) {
    return (panel() || document).querySelector(selector);
  }

  function comp(id) {
    return QNC.components?.get?.(id);
  }

  function qstoryRoots() {
    return {
      layout: q('[data-qnc-panel="qstory-tab-layout"]'),
      toolbar: q('[data-qnc-panel="qstory-toolbar"]'),
      preview: q('[data-qnc-panel="qstory-preview-overlay"]'),
      shots: q('[data-qnc-panel="qstory-virtual-shots"]'),
      wrapTimeline: q('[data-qnc-panel="qstory-wrap-timeline"]'),
      virtualTimelineCol: q('[data-qnc-slot="qstory-virtual-timeline"]'),
    };
  }

  function snap() {
    return runtime.state || {};
  }

  function hasProject(ctx) {
    return !!String(ctx.projectId || '').trim();
  }

  function stateStore() {
    if (!runtime.stateStore) {
      runtime.stateStore = QNC.qstoryStateStore.create(runtime, { hasProject });
    }
    return runtime.stateStore;
  }

  function tcFormat(seconds, fps) {
    return comp('qstory-main-timeline')?.sdk?.secondsToTimecode?.(seconds, fps);
  }

  const {
    partSpan,
    partInSec,
    partOutSec,
    partFps,
    localSecFromFrame,
    snapLocalFrame,
    qstoryDuration,
    partTimelineWindow,
    partAtGlobalSec,
    isOffPart,
  } = PM;

  const {
    buildQStoryPlayPlaylist,
    playlistDuration,
    locateOnVirtualTimeline,
    coverAtSegmentLocal,
  } = PL;

  const applyLocalPlayhead = (partId, localSec, db) =>
    PH.applyLocalPlayhead(partId, localSec, db || snap());
  const globalPlayheadSec = (db) => PH.globalPlayheadSec(db);
  const playheadModelForWindow = (db, win) => PH.playheadModelForWindow(db, win, tcFormat);
  const applyLocalPlayheadSegment = (segment, localSec) =>
    PH.applyLocalPlayheadSegment(segment, localSec);
  const applyVirtualPlayhead = (playlist, globalSec) =>
    PH.applyVirtualPlayhead(playlist, globalSec, locateOnVirtualTimeline);
  const segmentForPart = (ctx, db, partId) => PL.segmentForPart(db, ctx, runtime, partId);
  const setPlayhead = (partId, ratio, db) => PH.setPlayhead(partId, ratio, db || snap());
  const setPlayheadLocalSec = (partId, localSec, db) =>
    PH.setPlayheadLocalSec(partId, localSec, db || snap());
  const secondsToTc = (seconds, fps) => PM.secondsToTc(seconds, fps, tcFormat);

  const playbackRenderBridge = {
    ensureMounted: () => {},
    updatePlaybackChrome: () => {},
    renderAll: async () => {},
    renderTimelinePlayheads: () => {},
  };

  const navPersistBridge = { persistPartSelect: () => {} };

  const NAV = QNC.qstoryTimelineNav.create({
    runtime,
    snap,
    partSpan,
    partTimelineWindow,
    setPlayhead,
    applyLocalPlayhead,
    render: playbackRenderBridge,
    persistPartSelect: (ctx, partId) => navPersistBridge.persistPartSelect(ctx, partId),
  });
  if (!NAV) return;

  let PLAYBACK = QNC.qstoryPlayback.create({
    runtime,
    snap,
    panel,
    q,
    comp,
    pluginCtx: PLUGIN_CTX,
    render: playbackRenderBridge,
    partSpan,
    partInSec,
    partOutSec,
    partFps,
    isOffPart,
    buildQStoryPlayPlaylist,
    playlistDuration,
    locateOnVirtualTimeline,
    coverAtSegmentLocal,
    segmentForPart,
    applyLocalPlayhead,
    applyLocalPlayheadSegment,
    applyVirtualPlayhead,
    setPlayhead,
    partTimelineWindow,
    globalPlayheadSec,
  });
  if (!PLAYBACK) return;

  const VM = QNC.qstoryViewModels.create({
    runtime,
    globalPlayheadSec,
    playheadModelForWindow,
    segmentDurationTc: (part) => PM.segmentDurationTc(part, tcFormat),
    secondsToTc,
    isSourcePlaying: () =>
      runtime.sourcePreviewActive && !!PLAYBACK.qstoryPlayer() && !PLAYBACK.qstoryPlayer().paused,
  });
  if (!VM) return;

  const renderBridge = {
    renderAll: async () => {},
    updateTransportPlayState: () => {},
  };

  const transportBridge = { virtualShotsHandlers: () => ({}) };

  let SOURCE = QNC.qstorySourceMode.create({
    runtime,
    snap,
    q,
    comp,
    qstoryRoots,
    pluginCtx: PLUGIN_CTX,
    viewModels: VM,
    secondsToTc,
    sourceTimelineId: SOURCE_TIMELINE_ID,
    renderAll: (ctx, state) => renderBridge.renderAll(ctx, state),
    updateTransportPlayState: (playing) => renderBridge.updateTransportPlayState(playing),
    qstoryPlayer: PLAYBACK.qstoryPlayer,
    qstoryPlayers: PLAYBACK.qstoryPlayers,
    activateQStoryPlayer: PLAYBACK.activateQStoryPlayer,
    ensurePlaybackReady: PLAYBACK.ensurePlaybackReady,
    stopCoverPlayback: PLAYBACK.stopCoverPlayback,
    setPreviewVideoMode: PLAYBACK.setPreviewVideoMode,
    openPreviewForPlay: PLAYBACK.openPreviewForPlay,
    ensureQStoryAudioMix: PLAYBACK.ensureQStoryAudioMix,
  });
  if (!SOURCE) return;

  let RENDER = QNC.qstoryRender.create({
    runtime,
    snap,
    getStateStore: stateStore,
    viewModels: VM,
    pluginCtx: PLUGIN_CTX,
    timelineStructureV: TIMELINE_STRUCTURE_V,
    q,
    comp,
    qstoryRoots,
    playheadModelForWindow,
    globalPlayheadSec,
    partTimelineWindow,
    qstoryDuration,
    secondsToTc,
    renderSourceTimeline: SOURCE.renderSourceTimeline,
    virtualShotsHandlers: (ctx) => transportBridge.virtualShotsHandlers(ctx),
  });
  if (!RENDER) return;

  renderBridge.renderAll = RENDER.renderAll;
  renderBridge.updateTransportPlayState = RENDER.updateTransportPlayState;
  playbackRenderBridge.ensureMounted = RENDER.ensureMounted;
  playbackRenderBridge.updatePlaybackChrome = RENDER.updatePlaybackChrome;
  playbackRenderBridge.renderAll = RENDER.renderAll;
  playbackRenderBridge.renderTimelinePlayheads = RENDER.renderTimelinePlayheads;

  let CMD = QNC.qstoryCommands.create({
    runtime,
    hasProject,
    snap,
    getStateStore: stateStore,
    renderAll: RENDER.renderAll,
    globalPlayheadSec,
    partTimelineWindow,
    partAtGlobalSec,
    partFps,
    partSpan,
    qstoryDuration,
    localSecFromFrame,
    snapLocalFrame,
    secondsToTc,
    markerSlotAtGlobalSec: NAV.markerSlotAtGlobalSec,
    selectTimelineSecond: NAV.selectTimelineSecond,
    nudgeSourcePoint: SOURCE.nudgeSourcePoint,
    sourceClipById: SOURCE.sourceClipById,
    sourceClipDuration: SOURCE.sourceClipDuration,
  });
  if (!CMD) return;

  function persistPartSelect(ctx, partId) {
    if (runtime.playing) return;
    const id = String(partId || '').trim();
    if (!id) return;
    const db = snap();
    if (id !== String(db.selected_part_id || '').trim()) {
      void CMD.runMutation(ctx, 'qstory.part.select', { part_id: id });
    }
  }
  navPersistBridge.persistPartSelect = persistPartSelect;

  let TRANSPORT = QNC.qstoryTransport.create({
    runtime,
    snap,
    q,
    comp,
    pluginCtx: PLUGIN_CTX,
    hasProject,
    viewModels: VM,
    commands: CMD,
    source: SOURCE,
    playback: PLAYBACK,
  });
  if (!TRANSPORT) return;
  transportBridge.virtualShotsHandlers = TRANSPORT.virtualShotsHandlers;

  let SHORTCUTS = QNC.qstoryShortcuts.create({
    runtime,
    commands: CMD,
    source: SOURCE,
    playback: PLAYBACK,
    toggleStoryPlayback: TRANSPORT.toggleStoryPlayback,
  });
  if (!SHORTCUTS) return;

  const LIFECYCLE = QNC.qstoryLifecycle.create({
    runtime,
    snap,
    hasProject,
    sourceTimelineId: SOURCE_TIMELINE_ID,
    timelineStructureV: TIMELINE_STRUCTURE_V,
    q,
    comp,
    pluginCtx: PLUGIN_CTX,
    commands: CMD,
    render: RENDER,
    source: SOURCE,
    playback: PLAYBACK,
    transport: TRANSPORT,
    shortcuts: SHORTCUTS,
    timelineNav: NAV,
    partSpan,
    partTimelineWindow,
    qstoryDuration,
    globalPlayheadSec,
    setPlayhead,
    setPlayheadLocalSec,
    persistPartSelect,
  });
  if (!LIFECYCLE) return;

  const app = QNC.createPluginApp({
    pluginId: 'qstory',
    tabId: 'qstoryboard',
    apiNamespace: '/api/qstory',
    snapshots: [],
    snapshotLoaders: {},
    listens: ['project:changed', 'project:data-changed', 'keyboard-shortcuts:changed'],
  });

  app.lifecycle(LIFECYCLE);
  app.register();
})(window.QNC);
