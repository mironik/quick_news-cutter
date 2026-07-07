/** QStory — transport glue (virtual shot UI, source editor/transport actions). */
window.QNC = window.QNC || {};

(function (QNC) {
  function create(deps) {
    const runtime = deps.runtime;
    const snap = deps.snap;
    const q = deps.q;
    const comp = deps.comp;
    const pluginCtx = deps.pluginCtx;
    const hasProject = deps.hasProject;
    const viewModels = deps.viewModels;
    const commands = deps.commands;
    const source = deps.source;
    const playback = deps.playback;

    let unbindVirtualShotPointer = null;

    async function selectVirtualShot(ctx, shotId) {
      const id = String(shotId || '').trim();
      if (!id || !hasProject(ctx)) return;
      try {
        const db = await commands.selectVirtualShot(ctx, id);
        const shotsPanel = q('[data-qnc-panel="qstory-virtual-shots"]');
        comp('qstory-virtual-shots')?.update?.(shotsPanel, viewModels.qstoryModel(ctx, db), {
          ...pluginCtx,
          onSelect: (nextShotId) => selectVirtualShot(ctx, nextShotId),
          onModeChange: (mode) => source.setSourceMode(ctx, mode),
          onSelectClip: (clip) => source.selectSourceClip(ctx, clip),
          onTransportAction: (action) => runSourceTransport(ctx, action),
        });
        ctx.setStatus('Odabran virtualni kadar: ' + id, 'ok');
      } catch (e) {
        ctx.setStatus('Odabir virtualnog kadra: ' + (e?.message || e), 'err');
      }
    }

    function bindVirtualShotPointer(ctx) {
      if (unbindVirtualShotPointer) return;
      const onPointerDown = (ev) => {
        if (QNC.getActiveTab?.() !== 'qstoryboard') return;
        const direct = ev.target?.closest?.(
          '#panel-qstoryboard [data-qnc-panel="qstory-virtual-shots"] .qstory-shot-card[data-shot-id]'
        );
        const card =
          direct ||
          document
            .elementsFromPoint(ev.clientX, ev.clientY)
            .map((node) => node.closest?.('.qstory-shot-card[data-shot-id]'))
            .find((node) => node?.closest?.('#panel-qstoryboard [data-qnc-panel="qstory-virtual-shots"]'));
        const shotId = String(card?.getAttribute?.('data-shot-id') || '').trim();
        if (!shotId) return;
        void selectVirtualShot(ctx, shotId);
      };
      document.addEventListener('pointerdown', onPointerDown, true);
      unbindVirtualShotPointer = () => {
        document.removeEventListener('pointerdown', onPointerDown, true);
        unbindVirtualShotPointer = null;
      };
    }

    function unbindVirtualShotPointerHandler() {
      if (unbindVirtualShotPointer) unbindVirtualShotPointer();
    }

    function virtualShotsHandlers(ctx) {
      return {
        onSelect: (shotId) => selectVirtualShot(ctx, shotId),
        onModeChange: (mode) => source.setSourceMode(ctx, mode),
        onSelectClip: (clip) => source.selectSourceClip(ctx, clip),
        onTransportAction: (action) => runSourceTransport(ctx, action),
      };
    }

    function runSourceEditorAction(ctx, action) {
      if (action === 'play') void source.toggleSourcePlayback(ctx);
      else if (action === 'mark-in') source.setSourcePoint(ctx, 'in');
      else if (action === 'mark-out') source.setSourcePoint(ctx, 'out');
      else if (action === 'save') void commands.saveSourceSelection(ctx, false);
      else if (action === 'save-add') void commands.saveSourceSelection(ctx, true);
    }

    function setQuickCoverMode(ctx, enabled) {
      runtime.quickCoverMode = !!enabled;
      const button = q(
        '[data-qnc-panel="qstory-virtual-shots"] [data-qstory-transport="quick-cover"]'
      );
      if (button) {
        button.classList.toggle('is-active', runtime.quickCoverMode);
        button.setAttribute('aria-pressed', runtime.quickCoverMode ? 'true' : 'false');
        button.title = runtime.quickCoverMode
          ? 'Quick B uključen — odaberi virtualni kadar i pritisni B'
          : 'Quick B isključen — pokrivanje koristi postojeći shortcut';
      }
      ctx.setStatus(
        runtime.quickCoverMode
          ? 'Quick B uključen — odaberi pokrivalicu i pritisni B.'
          : 'Quick B isključen — koristi postojeći shortcut za svaku pokrivalicu.',
        'ok'
      );
    }

    function runSourceTransport(ctx, action) {
      if (action === 'export-xml') {
        void commands.exportXml(ctx);
        return;
      }
      if (action === 'quick-cover') {
        setQuickCoverMode(ctx, !runtime.quickCoverMode);
        return;
      }
      if (action === 'play') {
        if (runtime.sourceMode === 'all') void source.toggleSourcePlayback(ctx);
        else void playback.togglePlayback(ctx);
        return;
      }
      if (action === 'mark-in') {
        if (runtime.sourceMode === 'all') source.setSourcePoint(ctx, 'in');
        else commands.markSegmentIo(ctx, 'in');
        return;
      }
      if (action === 'mark-out') {
        if (runtime.sourceMode === 'all') source.setSourcePoint(ctx, 'out');
        else commands.markSegmentIo(ctx, 'out');
      }
    }

    function toggleStoryPlayback(ctx) {
      if (runtime.sourceMode === 'all') void source.toggleSourcePlayback(ctx);
      else void playback.togglePlayback(ctx);
    }

    return Object.freeze({
      selectVirtualShot,
      bindVirtualShotPointer,
      unbindVirtualShotPointer: unbindVirtualShotPointerHandler,
      virtualShotsHandlers,
      runSourceEditorAction,
      runSourceTransport,
      toggleStoryPlayback,
    });
  }

  QNC.qstoryTransport = Object.freeze({ create });
})(window.QNC);
