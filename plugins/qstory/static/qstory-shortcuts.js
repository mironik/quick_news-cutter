/** QStory — keyboard shortcut binding. */
window.QNC = window.QNC || {};

(function (QNC) {
  function create(deps) {
    const runtime = deps.runtime;
    const commands = deps.commands;
    const source = deps.source;
    const playback = deps.playback;
    const toggleStoryPlayback = deps.toggleStoryPlayback;

    let unbindQStoryShortcuts = null;

    async function bind(ctx) {
      if (!QNC.keyboardShortcuts?.bind) {
        QNC.log('[QStory] QNC.keyboardShortcuts nije ucitan — M/V marker shortcut ne radi', 'warn');
        return;
      }
      if (typeof QNC.keyboardShortcuts.load === 'function') {
        await QNC.keyboardShortcuts.load().catch(() => {});
      }
      if (unbindQStoryShortcuts) {
        unbindQStoryShortcuts();
        unbindQStoryShortcuts = null;
      }
      unbindQStoryShortcuts = await QNC.keyboardShortcuts.bind(
        'qstoryboard',
        {
          add_marker: () => commands.addMarkerAtPlayhead(ctx),
          add_marker_continue: () => commands.addMarkerAtPlayhead(ctx),
          mark_in: () =>
            runtime.sourceMode === 'all' ? source.setSourcePoint(ctx, 'in') : commands.markSegmentIo(ctx, 'in'),
          mark_out: () =>
            runtime.sourceMode === 'all' ? source.setSourcePoint(ctx, 'out') : commands.markSegmentIo(ctx, 'out'),
          save_virtual_shot: () => {
            if (runtime.sourceMode === 'all') void commands.saveSourceSelection(ctx, false);
          },
          quick_overwrite_cover: () => {
            if (!runtime.quickCoverMode) return false;
            if (runtime.sourceMode !== 'virtual') {
              ctx.setStatus('Quick B: otvori Virtual i odaberi pokrivalicu.', 'err');
              return true;
            }
            return commands.createCoverFromSelectedSlot(ctx);
          },
          overwrite_cover: () => commands.createCoverFromSelectedSlot(ctx),
          add_off_segment: () => commands.runMutation(ctx, 'qstory.part.create', { kind: 'offovi' }),
          add_ton_segment: () => commands.runMutation(ctx, 'qstory.part.create', { kind: 'tonovi' }),
          play_pause: () => toggleStoryPlayback(ctx),
          step_back_frame: () => commands.nudgeActiveEditable(ctx, -1),
          step_forward_frame: () => commands.nudgeActiveEditable(ctx, 1),
          delete_part: () => commands.deleteSelectedPart(ctx),
          step_prev_part: () => commands.selectRelativePart(ctx, -1),
          step_next_part: () => commands.selectRelativePart(ctx, 1),
          close_player: () => playback.stopPlayback(ctx, false),
        },
        {
          isActive: () => QNC.getActiveTab && QNC.getActiveTab() === 'qstoryboard',
          ignoreInputIds: [],
        }
      );
    }

    function unbind() {
      if (unbindQStoryShortcuts) {
        unbindQStoryShortcuts();
        unbindQStoryShortcuts = null;
      }
    }

    return Object.freeze({ bind, unbind });
  }

  QNC.qstoryShortcuts = Object.freeze({ create });
})(window.QNC);
