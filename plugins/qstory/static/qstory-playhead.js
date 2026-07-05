/** QStory — runtime playhead (radnja, ne baza). */
window.QNC = window.QNC || {};

(function (QNC) {
  function create(runtime, PM) {
    function applyLocalPlayheadSegment(segment, localSec) {
      if (!segment?.part) return 0;
      const part = segment.part;
      const frame = PM.snapLocalFrame(localSec, part);
      const snapped = PM.localSecFromFrame(frame, part);
      const ratio = segment.span > 0 ? snapped / segment.span : 0;
      runtime.playheadByPart[segment.part_id] = ratio;
      runtime.globalPlayheadSec = segment.global_start + snapped;
      return ratio;
    }

    return {
      globalPlayheadSec(db) {
        const dur = PM.qstoryDuration(db);
        const sec = Number(runtime.globalPlayheadSec);
        if (!Number.isFinite(sec) || sec < 0) return 0;
        return dur > 0 ? Math.min(dur, sec) : sec;
      },

      setGlobalPlayheadSec(db, sec) {
        const dur = PM.qstoryDuration(db);
        const clamped =
          dur > 0 ? Math.max(0, Math.min(dur, Number(sec) || 0)) : Math.max(0, Number(sec) || 0);
        runtime.globalPlayheadSec = clamped;
        let cursor = 0;
        for (const part of db?.parts || []) {
          const span = PM.partSpan(part);
          if (clamped <= cursor + span + 0.001) {
            runtime.playheadByPart[part.part_id] = span > 0 ? (clamped - cursor) / span : 0;
            return;
          }
          cursor += span;
        }
      },

      applyLocalPlayhead(partId, localSec, db) {
        const win = PM.partTimelineWindow(db, partId);
        if (!win?.part) {
          runtime.playheadByPart[partId] = 0;
          return 0;
        }
        const frame = PM.snapLocalFrame(localSec, win.part);
        const snapped = PM.localSecFromFrame(frame, win.part);
        const ratio = win.span > 0 ? snapped / win.span : 0;
        runtime.playheadByPart[partId] = ratio;
        this.setGlobalPlayheadSec(db, win.start + snapped);
        return ratio;
      },

      applyLocalPlayheadSegment,

      applyVirtualPlayhead(playlist, globalSec, locateOnVirtualTimeline) {
        const located = locateOnVirtualTimeline(playlist, globalSec);
        applyLocalPlayheadSegment(located.segment, located.localSec);
        return located;
      },

      playheadModelForWindow(db, win, formatTc) {
        if (!win) return { show_playhead: false, playhead_ratio: 0, playhead_tc: '00:00:00:00' };
        const global = this.globalPlayheadSec(db);
        if (global < win.start - 0.001 || global > win.end + 0.001) {
          return { show_playhead: false, playhead_ratio: 0, playhead_tc: '00:00:00:00' };
        }
        const localSec = global - win.start;
        const ratio = win.span > 0 ? localSec / win.span : 0;
        return {
          show_playhead: true,
          playhead_ratio: Math.max(0, Math.min(1, ratio)),
          playhead_tc: PM.segmentLocalTc(localSec, win.part, formatTc),
        };
      },

      setPlayhead(partId, ratio, db) {
        if (!partId) return;
        const win = PM.partTimelineWindow(db, partId);
        if (!win) {
          runtime.playheadByPart[partId] = Math.max(0, Math.min(1, Number(ratio) || 0));
          return;
        }
        const localSec = Math.max(0, Math.min(win.span, (Number(ratio) || 0) * win.span));
        this.applyLocalPlayhead(partId, localSec, db);
      },

      setPlayheadLocalSec(partId, localSec, db) {
        if (!partId) return;
        this.applyLocalPlayhead(partId, localSec, db);
      },
    };
  }

  QNC.qstoryPlayhead = { create };
})(window.QNC);
