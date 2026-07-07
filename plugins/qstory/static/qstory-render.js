/** QStory — mount + full/partial render pipeline (toolbar, timelines, playhead overlay). */
window.QNC = window.QNC || {};

(function (QNC) {
  function create(deps) {
    const runtime = deps.runtime;
    const snap = deps.snap;
    const getStateStore = deps.getStateStore;
    const viewModels = deps.viewModels;
    const pluginCtx = deps.pluginCtx;
    const timelineStructureV = deps.timelineStructureV;

    const q = deps.q;
    const comp = deps.comp;
    const qstoryRoots = deps.qstoryRoots;

    const playheadModelForWindow = deps.playheadModelForWindow;
    const globalPlayheadSec = deps.globalPlayheadSec;
    const partTimelineWindow = deps.partTimelineWindow;
    const qstoryDuration = deps.qstoryDuration;
    const secondsToTc = deps.secondsToTc;

    const renderSourceTimeline = deps.renderSourceTimeline;
    const virtualShotsHandlers = deps.virtualShotsHandlers;

    if (!viewModels || !getStateStore || !renderSourceTimeline || !virtualShotsHandlers) {
      console.error('[QStory] qstoryRender: obavezni deps nedostaju');
      return null;
    }

    function mountedRoot(root) {
      return !!root && root.dataset.qncComponentMounted === '1';
    }

    function qstoryTimelinesReady() {
      const roots = qstoryRoots();
      return !!roots.layout && !!roots.wrapTimeline && !!roots.virtualTimelineCol;
    }

    function qstoryComponentsMounted() {
      const roots = qstoryRoots();
      return (
        mountedRoot(roots.layout) &&
        mountedRoot(roots.toolbar) &&
        mountedRoot(roots.preview) &&
        mountedRoot(roots.shots)
      );
    }

    function mountComponents() {
      const roots = qstoryRoots();
      if (!roots.layout) {
        runtime.mounted = false;
        return false;
      }
      comp('qstory-tab-layout')?.mount?.(roots.layout, pluginCtx);
      comp('qstory-toolbar')?.mount?.(roots.toolbar, pluginCtx);
      comp('qstory-preview-overlay')?.mount?.(roots.preview, pluginCtx);
      comp('qstory-virtual-shots')?.mount?.(roots.shots, pluginCtx);
      runtime.mounted = qstoryComponentsMounted();
      if (!runtime.mounted) QNC.log('[QStory] komponente nisu potpuno montirane', 'err');
      return runtime.mounted;
    }

    function ensureMounted() {
      if (!q('[data-qnc-panel="qstory-tab-layout"]')) {
        runtime.mounted = false;
        return false;
      }
      if (runtime.mounted && qstoryComponentsMounted()) return true;
      return mountComponents();
    }

    function updateTransportPlayState(playing) {
      const button = q('[data-qnc-panel="qstory-virtual-shots"] [data-qstory-transport="play"]');
      if (!button) return;
      button.textContent = playing ? '||' : '>';
      button.classList.toggle('is-playing', !!playing);
      button.setAttribute('aria-pressed', playing ? 'true' : 'false');
    }

    function renderTimelinePlayheads(ctx, db, opts) {
      const roots = qstoryRoots();
      const parts = Array.isArray(db.parts) ? db.parts : [];
      const onlyPartId = String(opts?.onlyPartId || '').trim();

      if (roots.wrapTimeline) {
        const byPart = {};
        const isPlaying = runtime.playing && !runtime.paused;
        const visibleParts = onlyPartId
          ? parts.filter((part) => String(part.part_id || '') === onlyPartId)
          : parts;
        visibleParts.forEach((part) => {
          const partId = String(part.part_id || '');
          if (!partId) return;
          const win = partTimelineWindow(db, partId);
          if (!win) return;
          const ph = playheadModelForWindow(db, win);
          byPart[partId] = {
            playhead_ratio: ph.playhead_ratio,
            playhead_tc: ph.playhead_tc,
            show_playhead: ph.show_playhead,
            playing: isPlaying,
            focused: partId === db.selected_part_id || runtime.playPartId === partId,
          };
        });
        comp('qstory-wrap-timeline')?.updatePlayheadOverlay?.(
          roots.wrapTimeline,
          { byPart, onlyPartId },
          pluginCtx
        );
      }

      if (roots.virtualTimelineCol && runtime.sourceMode === 'virtual') {
        const virtualTimeline = roots.virtualTimelineCol.querySelector(
          '[data-qnc-panel="qstory-main-timeline"]'
        );
        if (virtualTimeline) {
          const duration = qstoryDuration(db);
          comp('qstory-main-timeline')?.updatePlayheadOverlay?.(
            virtualTimeline,
            {
              playhead_ratio: duration > 0 ? globalPlayheadSec(db) / duration : 0,
              playhead_tc: secondsToTc(globalPlayheadSec(db), 25),
              show_playhead: duration > 0,
            },
            pluginCtx
          );
        }
      }
    }

    function renderSegmentPanels(ctx, db) {
      const wrapRoot = qstoryRoots().wrapTimeline;
      if (!wrapRoot) return;
      const qswt = comp('qstory-wrap-timeline');
      if (!qswt) {
        QNC.log('[QStory] qstory-wrap-timeline nije registriran', 'err');
        return;
      }
      qswt.mount?.(wrapRoot, pluginCtx);
      qswt.update?.(wrapRoot, viewModels.wrapTimelineModel(ctx, db), pluginCtx);
    }

    function renderVirtualTimeline(ctx, model) {
      const col = qstoryRoots().virtualTimelineCol;
      if (!col) return;
      if (
        col.dataset.sourceMode === 'all' ||
        col.querySelector('[data-qnc-panel="qstory-source-editor"]')
      ) {
        col.replaceChildren();
        delete col.dataset.sourceMode;
      }
      const timelineModel = viewModels.virtualTimelineModel(ctx, model);
      if (!timelineModel) {
        col.replaceChildren();
        col.removeAttribute('data-timeline-structure-v');
        return;
      }
      const mainTimeline = comp('qstory-main-timeline');
      if (!mainTimeline) return;
      if (!col.isConnected) return;
      mainTimeline.mount?.(col, pluginCtx);
      mainTimeline.update?.(
        col,
        viewModels.virtualTimelineModel(ctx, snap()) || timelineModel,
        pluginCtx
      );
      col.dataset.timelineStructureV = timelineStructureV;
    }

    function updatePlaybackChrome(ctx, db) {
      ensureMounted();
      const state = db || snap();
      const model = viewModels.qstoryModel(ctx, state);
      comp('qstory-toolbar')?.update?.(q('[data-qnc-panel="qstory-toolbar"]'), model, pluginCtx);
      comp('qstory-preview-overlay')?.update?.(
        q('[data-qnc-panel="qstory-preview-overlay"]'),
        model,
        pluginCtx
      );
      updateTransportPlayState(runtime.playing && !runtime.paused);
      renderTimelinePlayheads(ctx, state);
    }

    async function renderAllInner(ctx, state) {
      const fullyMounted = ensureMounted();
      if (!qstoryTimelinesReady()) {
        QNC.log('[QStory] timeline slotovi nisu u DOM-u — preskacem render', 'err');
        return;
      }
      if (!fullyMounted) {
        QNC.log('[QStory] djelomican mount (toolbar/preview/shots) — timeline render nastavlja', 'warn');
      }
      const db = state != null ? state : await getStateStore().read(ctx);
      if (
        runtime.selectedMarkerId &&
        !(db.markers || []).some(
          (marker) => String(marker.marker_id || '') === runtime.selectedMarkerId
        )
      ) {
        runtime.selectedMarkerId = '';
      }
      if (
        runtime.activeIoTarget?.scope === 'segment' &&
        !(db.parts || []).some(
          (part) => String(part.part_id || '') === String(runtime.activeIoTarget.partId || '')
        )
      ) {
        runtime.activeIoTarget = null;
      }
      const model = viewModels.qstoryModel(ctx, db);
      const virtualShotsPanel = q('[data-qnc-panel="qstory-virtual-shots"]');
      comp('qstory-tab-layout')?.update?.(
        q('[data-qnc-panel="qstory-tab-layout"]'),
        model,
        pluginCtx
      );
      comp('qstory-toolbar')?.update?.(q('[data-qnc-panel="qstory-toolbar"]'), model, pluginCtx);
      comp('qstory-preview-overlay')?.update?.(
        q('[data-qnc-panel="qstory-preview-overlay"]'),
        model,
        pluginCtx
      );
      await renderSegmentPanels(ctx, db);
      if (runtime.sourceMode === 'all') renderSourceTimeline(ctx, db);
      else renderVirtualTimeline(ctx, model);
      if (virtualShotsPanel) {
        comp('qstory-virtual-shots')?.update?.(virtualShotsPanel, model, {
          ...pluginCtx,
          ...virtualShotsHandlers(ctx),
        });
      } else if (model.virtual_shots.length) {
        QNC.log(
          '[QStory] qstory-virtual-shots panel nije pronadjen za ' + model.virtual_shots.length + ' kadrova',
          'err'
        );
      }
    }

    async function renderAll(ctx, state) {
      if (runtime.rendering) {
        runtime.renderPending = true;
        return;
      }
      runtime.rendering = true;
      try {
        await renderAllInner(ctx, state);
        if (runtime.renderPending) {
          runtime.renderPending = false;
          await renderAllInner(ctx, null);
        }
      } finally {
        runtime.rendering = false;
      }
    }

    return Object.freeze({
      mountComponents,
      ensureMounted,
      renderTimelinePlayheads,
      renderSegmentPanels,
      renderVirtualTimeline,
      renderAll,
      updateTransportPlayState,
      updatePlaybackChrome,
    });
  }

  QNC.qstoryRender = Object.freeze({ create });
})(window.QNC);
