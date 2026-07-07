/** QStory — timeline navigacija (playhead seek, marker slot lookup). */
window.QNC = window.QNC || {};

(function (QNC) {
  function create(deps) {
    const runtime = deps.runtime;
    const snap = deps.snap;
    const partSpan = deps.partSpan;
    const partTimelineWindow = deps.partTimelineWindow;
    const setPlayhead = deps.setPlayhead;
    const applyLocalPlayhead = deps.applyLocalPlayhead;
    const render = deps.render;
    const persistPartSelect = deps.persistPartSelect;

    function markerSlotAtGlobalSec(db, globalSec) {
      const t = Number(globalSec) || 0;
      return (
        (db.marker_slots || []).find((slot) => {
          const start = Number(slot.start_sec || 0);
          const end = Number(slot.end_sec || 0);
          return t >= start - 0.001 && t < end - 0.001;
        }) || null
      );
    }

    function syncPlayheadToSelectedPart(db, partId, localSec) {
      const win = partTimelineWindow(db, partId);
      if (!win) return;
      applyLocalPlayhead(partId, localSec != null ? localSec : 0, db);
    }

    async function selectTimelineSecond(ctx, db, targetSec) {
      const parts = Array.isArray(db.parts) ? db.parts : [];
      const target = Math.max(0, Number(targetSec) || 0);
      let cursor = 0;
      for (const part of parts) {
        const span = partSpan(part);
        if (target <= cursor + span + 0.001) {
          setPlayhead(part.part_id, span > 0 ? (target - cursor) / span : 0, db);
          if (runtime.playing) render.renderTimelinePlayheads(ctx, db);
          else {
            await render.renderAll(ctx);
            persistPartSelect(ctx, part.part_id);
          }
          return true;
        }
        cursor += span;
      }
      await render.renderAll(ctx);
      return false;
    }

    return Object.freeze({
      markerSlotAtGlobalSec,
      syncPlayheadToSelectedPart,
      selectTimelineSecond,
    });
  }

  QNC.qstoryTimelineNav = Object.freeze({ create });
})(window.QNC);
