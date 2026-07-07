/** QStory — snapshot + runtime → view modeli za komponente (bez DOM-a i bez playbacka). */
window.QNC = window.QNC || {};

(function (QNC) {
  function create(deps) {
    const runtime = deps.runtime;
    const globalPlayheadSec = deps.globalPlayheadSec;
    const playheadModelForWindow = deps.playheadModelForWindow;
    const segmentDurationTc = deps.segmentDurationTc;
    const secondsToTc = deps.secondsToTc;
    const isSourcePlaying = deps.isSourcePlaying || (() => false);

    const PM = QNC.qstoryPartMath;
    if (!PM) {
      console.error('[QStory] qstoryPartMath nije učitan');
      return null;
    }

    const {
      partSpan,
      partFps,
      partDurationFrames,
      qstoryDuration,
      timelineWindows,
      partTimelineWindow,
      isOffPart,
      pct,
      rangeHit,
      filmstripFramesForSource,
    } = PM;

    function actionShortcutLabel(scopeId, actionId) {
      const scope = String(scopeId || 'qstoryboard').trim() || 'qstoryboard';
      const action = String(actionId || '').trim();
      const ks = QNC.keyboardShortcuts;
      if (!ks?.getBindings || !action) return '—';
      const bindings =
        ks.getBindings(scope)?.[action] ||
        ks.getBindings('timeline_modal')?.[action] ||
        ks.getBindings('media_pool')?.[action];
      if (!Array.isArray(bindings) || !bindings.length) return '—';
      if (typeof ks.formatBinding === 'function') {
        const formatted = ks.formatBinding(bindings[0]);
        if (formatted) return formatted;
      }
      const key = bindings[0]?.key;
      if (typeof key === 'string' && key.length) {
        return key.length === 1 ? key.toUpperCase() : key;
      }
      const code = String(bindings[0]?.code || '').replace(/^Key/, '').replace(/^Arrow/, '');
      return code || '—';
    }

    function markerShortcutLabel(scopeId) {
      return actionShortcutLabel(scopeId, 'add_marker');
    }

    function qstoryShortcutLabels(scopeId) {
      const scope = String(scopeId || 'qstoryboard').trim() || 'qstoryboard';
      return {
        marker: markerShortcutLabel(scope),
        in: actionShortcutLabel(scope, 'mark_in'),
        out: actionShortcutLabel(scope, 'mark_out'),
        ton: actionShortcutLabel(scope, 'add_ton_segment'),
        off: actionShortcutLabel(scope, 'add_off_segment'),
        overwrite: actionShortcutLabel(scope, 'overwrite_cover'),
        play: actionShortcutLabel(scope, 'play_pause'),
      };
    }

    function actionDescribe(actionId) {
      return QNC.keyboardShortcuts?.describeAction?.(actionId) || '';
    }

    function slotHasCover(db, slot) {
      const slotId = String(slot?.slot_id || '').trim();
      const slotIndex = Number(slot?.slot_index);
      return (db.covers || []).some((cover) => {
        if (slotId && String(cover.slot_id || '').trim() === slotId) return true;
        if (Number.isFinite(slotIndex) && Number(cover.slot_index) === slotIndex) return true;
        return (
          Math.abs(Number(cover.timeline_start_sec || 0) - Number(slot.start_sec || 0)) < 0.001 &&
          Math.abs(Number(cover.timeline_end_sec || 0) - Number(slot.end_sec || 0)) < 0.001
        );
      });
    }

    function localSlots(db, win) {
      return (db.marker_slots || [])
        .map((slot) => {
          const hit = rangeHit(slot.start_sec, slot.end_sec, win);
          if (!hit) return null;
          return {
            slot_id: slot.slot_id || '',
            index: Number(slot.slot_index || 0),
            left_pct: hit.left_pct,
            width_pct: hit.width_pct,
            label: slotHasCover(db, slot) ? 'pokriveno' : 'odsječak ' + (Number(slot.slot_index || 0) + 1),
            selected: String(db.selected_slot_id || '') === String(slot.slot_id || ''),
            has_cover: slotHasCover(db, slot),
          };
        })
        .filter(Boolean);
    }

    function sourceFrames(db, source, slots) {
      return filmstripFramesForSource(db, source, slots);
    }

    function localCovers(ctx, db, win) {
      return (db.covers || [])
        .map((cover) => {
          const hit = rangeHit(cover.timeline_start_sec, cover.timeline_end_sec, win);
          if (!hit) return null;
          return {
            cover_id: cover.cover_id || '',
            left_pct: hit.left_pct,
            width_pct: hit.width_pct,
            label: cover.title || cover.clip_id || 'pokrivanje',
            frames: sourceFrames(db, cover, 6),
          };
        })
        .filter(Boolean);
    }

    function partSegmentIo(part, shortcutLabels, selectedEdge) {
      const labels = shortcutLabels || qstoryShortcutLabels('qstoryboard');
      const inTcLocal = '00:00:00:00';
      const outTcLocal = segmentDurationTc(part);
      const inKey = String(labels.in || actionShortcutLabel('qstoryboard', 'mark_in'));
      const outKey = String(labels.out || actionShortcutLabel('qstoryboard', 'mark_out'));
      return {
        in_out_ranges: [
          {
            id: (part.part_id || 'part') + ':io',
            kind: 'active',
            left_pct: 0,
            width_pct: 100,
            in_label: inTcLocal,
            out_label: outTcLocal,
            source_in_label: String(part.in_tc || ''),
            source_out_label: String(part.out_tc || ''),
          },
        ],
        io_pins: [
          {
            id: (part.part_id || 'part') + ':in',
            kind: 'in',
            left_pct: 0,
            label: inKey,
            key: inKey,
            tc: inTcLocal,
            selected: selectedEdge === 'in',
          },
          {
            id: (part.part_id || 'part') + ':out',
            kind: 'out',
            left_pct: 100,
            label: outKey,
            key: outKey,
            tc: outTcLocal,
            selected: selectedEdge === 'out',
          },
        ],
      };
    }

    function localMarkers(db, win) {
      return (db.markers || [])
        .map((marker) => {
          const t = Number(marker.timeline_sec || 0);
          if (t < win.start - 0.001 || t > win.end + 0.001) return null;
          const globalTc = marker.tc || secondsToTc(t, 25);
          return {
            marker_id: marker.marker_id || '',
            left_pct: pct(t - win.start, 0, win.span).left_pct,
            label: globalTc,
            tc: globalTc,
            selected: String(marker.marker_id || '') === runtime.selectedMarkerId,
          };
        })
        .filter(Boolean);
    }

    function qstoryPartFrames(ctx, db, part, slots) {
      if (String(part?.kind || '') === 'offovi') return [];
      return sourceFrames(db, part, slots);
    }

    function partTimelineModel(ctx, db, part, partIndex) {
      const parts = Array.isArray(db.parts) ? db.parts : [];
      const selectedId = String(db.selected_part_id || '').trim();
      const shortcuts = qstoryShortcutLabels('qstoryboard');
      const markerShortcut = db.marker_shortcut_label || shortcuts.marker;
      const inShortcut = db.in_shortcut_label || shortcuts.in;
      const outShortcut = db.out_shortcut_label || shortcuts.out;
      if (!part) {
        return {
          part_id: '',
          mode: 'qstory-segment',
          labels: {
            empty: 'Nema qstory segmenta',
            marker_shortcut: markerShortcut,
            in_shortcut: inShortcut,
            out_shortcut: outShortcut,
          },
          tracks: { 'audio-1': 'off', video: 'on-visible', 'audio-2': 'off' },
        };
      }
      const win = timelineWindows(parts).find((item) => item.part.part_id === part.part_id) || {
        part,
        start: 0,
        end: partSpan(part),
        span: partSpan(part),
      };
      const covers = localCovers(ctx, db, win);
      const isStatement = String(part.kind || 'tonovi') === 'tonovi';
      const isOff = isOffPart(part);
      const playhead = playheadModelForWindow(db, win);
      const markers = localMarkers(db, win);
      const span = win.span;
      const fps = partFps(part);
      const selectedEdge =
        runtime.activeIoTarget?.scope === 'segment' &&
        runtime.activeIoTarget?.partId === part.part_id
          ? runtime.activeIoTarget.edge
          : '';
      const io = partSegmentIo(
        part,
        { marker: markerShortcut, in: inShortcut, out: outShortcut },
        selectedEdge
      );
      const markerPins = markers.map((marker) => ({
        id: marker.marker_id,
        kind: 'marker',
        left_pct: marker.left_pct,
        label: marker.tc,
        tc: marker.tc,
        selected: marker.selected,
      }));
      return {
        part_id: part.part_id,
        project_id: db.project_id || ctx.projectId || '',
        clip_id: part.clip_id || '',
        in_seconds: 0,
        out_seconds: span,
        in_tc: '00:00:00:00',
        out_tc: segmentDurationTc(part),
        source_in_seconds: part.in_seconds,
        source_out_seconds: part.out_seconds,
        mode: 'qstory-segment',
        type: part.kind || 'tonovi',
        focused: part.part_id === selectedId,
        playing: runtime.playing && !runtime.paused && runtime.playPartId === part.part_id,
        show_playhead: playhead.show_playhead,
        duration_sec: span,
        duration_frames: partDurationFrames(part),
        fps,
        playhead_ratio: playhead.playhead_ratio,
        playhead_tc: playhead.playhead_tc,
        actions: { delete: true },
        tracks: {
          'audio-1': 'on-visible',
          video: 'on-visible',
          'audio-2': 'on-visible',
        },
        filmstrip_frames: isStatement
          ? qstoryPartFrames(ctx, db, part, 12)
          : isOff && covers.length
            ? covers[0].frames || []
            : [],
        marker_slots: localSlots(db, win),
        covers,
        markers: [],
        in_out_ranges: io.in_out_ranges,
        io_pins: io.io_pins,
        timeline_pins: [...io.io_pins, ...markerPins],
        audio: {
          'audio-1': [{ id: part.part_id + ':a1', left_pct: 0, width_pct: 100 }],
          'audio-2': covers.map((cover) => ({
            id: cover.cover_id + ':a2',
            left_pct: cover.left_pct,
            width_pct: cover.width_pct,
          })),
        },
        labels: {
          empty: part.clip_id || part.title || 'QStory segment',
          audio_1: 'A1 - Kostur',
          audio_2: 'A2 - Pokrivanje',
          marker_shortcut: markerShortcut,
          in_shortcut: inShortcut,
          out_shortcut: outShortcut,
        },
      };
    }

    function virtualTimelineModel(ctx, db) {
      const parts = Array.isArray(db.parts) ? db.parts : [];
      const windows = timelineWindows(parts);
      const duration = windows.length ? windows[windows.length - 1].end : 0;
      if (!parts.length || duration <= 0) return null;
      const selectedId = String(db.selected_part_id || '').trim();
      const globalRatio = duration > 0 ? globalPlayheadSec(db) / duration : 0;
      const markerShortcut = db.marker_shortcut_label || qstoryShortcutLabels('qstoryboard').marker;
      const shortcuts = qstoryShortcutLabels('qstoryboard');
      const inShortcut = db.in_shortcut_label || shortcuts.in;
      const outShortcut = db.out_shortcut_label || shortcuts.out;
      return {
        part_id: '__qstory_virtual__',
        project_id: db.project_id || ctx.projectId || '',
        mode: 'virtual',
        type: 'qstory',
        focused: true,
        playing: runtime.playing && !runtime.paused,
        duration_sec: duration,
        fps: 25,
        playhead_ratio: globalRatio,
        playhead_tc: secondsToTc(globalPlayheadSec(db), 25),
        show_playhead: duration > 0,
        tracks: { 'audio-1': 'on-visible', video: 'on-visible', 'audio-2': 'on-visible' },
        in_out_ranges: [],
        marker_slots: (db.marker_slots || []).map((slot) => ({
          slot_id: slot.slot_id || '',
          index: Number(slot.slot_index || 0),
          left_pct: (Number(slot.start_sec || 0) / duration) * 100,
          width_pct: ((Number(slot.end_sec || 0) - Number(slot.start_sec || 0)) / duration) * 100,
          label: slotHasCover(db, slot) ? 'pokriveno' : 'odsječak ' + (Number(slot.slot_index || 0) + 1),
          selected: String(db.selected_slot_id || '') === String(slot.slot_id || ''),
          has_cover: slotHasCover(db, slot),
        })),
        covers: (db.covers || []).map((cover) => ({
          cover_id: cover.cover_id || '',
          left_pct: (Number(cover.timeline_start_sec || 0) / duration) * 100,
          width_pct:
            ((Number(cover.timeline_end_sec || 0) - Number(cover.timeline_start_sec || 0)) / duration) * 100,
          label: cover.title || cover.clip_id || 'pokrivanje',
          frames: sourceFrames(db, cover, 24),
        })),
        markers: [],
        timeline_pins: (db.markers || []).map((marker) => ({
          id: marker.marker_id || '',
          kind: 'marker',
          left_pct: (Number(marker.timeline_sec || 0) / duration) * 100,
          label: marker.tc || secondsToTc(Number(marker.timeline_sec || 0), 25),
          tc: marker.tc || secondsToTc(Number(marker.timeline_sec || 0), 25),
          selected: String(marker.marker_id || '') === runtime.selectedMarkerId,
        })),
        segments: windows.map((win) => ({
          part_id: win.part.part_id,
          type: win.part.kind || 'tonovi',
          left_pct: (win.start / duration) * 100,
          width_pct: (win.span / duration) * 100,
          label: win.part.title || win.part.clip_id || win.part.kind || '',
          focused: win.part.part_id === selectedId,
          frames:
            String(win.part.kind || 'tonovi') === 'tonovi'
              ? qstoryPartFrames(ctx, db, win.part, 24)
              : [],
        })),
        audio: {
          'audio-1': windows.map((win) => ({
            id: win.part.part_id + ':a1',
            left_pct: (win.start / duration) * 100,
            width_pct: (win.span / duration) * 100,
          })),
          'audio-2': (db.covers || []).map((cover) => ({
            id: cover.cover_id + ':a2',
            left_pct: (Number(cover.timeline_start_sec || 0) / duration) * 100,
            width_pct:
              ((Number(cover.timeline_end_sec || 0) - Number(cover.timeline_start_sec || 0)) / duration) * 100,
          })),
        },
        labels: {
          empty: 'Virtualni qstory timeline',
          audio_1: 'A1 - Kostur',
          audio_2: 'A2 - Pokrivanje',
          marker_shortcut: markerShortcut,
          in_shortcut: inShortcut,
          out_shortcut: outShortcut,
        },
      };
    }

    function wrapTimelineModel(ctx, db) {
      const parts = Array.isArray(db.parts) ? db.parts : [];
      return {
        segments: parts.map((part, index) => partTimelineModel(ctx, db, part, index)),
      };
    }

    function qstoryModel(ctx, state) {
      const db = state || {};
      const virtualShots = Array.isArray(db.virtual_shots) ? db.virtual_shots : Array.of();
      const shortcuts = qstoryShortcutLabels('qstoryboard');
      return {
        project_id: db.project_id || ctx.projectId || '',
        selected_part_id: db.selected_part_id || '',
        selected_shot_id: db.selected_shot_id || '',
        selected_slot_id: db.selected_slot_id || '',
        selected_cover_id: db.selected_cover_id || '',
        covers: Array.isArray(db.covers) ? db.covers : [],
        parts: Array.isArray(db.parts) ? db.parts : [],
        markers: Array.isArray(db.markers) ? db.markers : [],
        marker_slots: Array.isArray(db.marker_slots) ? db.marker_slots : [],
        virtual_shots: virtualShots,
        all_clips: Array.isArray(db.all_clips) ? db.all_clips : [],
        source_mode: runtime.sourceMode,
        selected_all_clip_id: runtime.sourceClipId,
        source_playing: isSourcePlaying(),
        quick_cover_mode: runtime.quickCoverMode,
        part_count: db.summary?.part_count ?? (Array.isArray(db.parts) ? db.parts.length : 0),
        duration_sec: db.summary?.duration_sec ?? 0,
        draft_updated_at: db.draft_updated_at,
        committed_at: db.committed_at,
        playhead_by_part: runtime.playheadByPart,
        global_playhead_sec: globalPlayheadSec(db),
        preview_open: runtime.previewOpen,
        preview_label: runtime.previewLabel,
        playing: runtime.playing,
        paused: runtime.paused,
        can_play: Array.isArray(db.parts) && db.parts.length > 0,
        busy: runtime.busy,
        marker_shortcut_label: shortcuts.marker,
        in_shortcut_label: shortcuts.in,
        out_shortcut_label: shortcuts.out,
        ton_segment_shortcut_label: shortcuts.ton,
        off_segment_shortcut_label: shortcuts.off,
        overwrite_shortcut_label: shortcuts.overwrite,
        play_shortcut_label: shortcuts.play,
        ton_segment_action_label: actionDescribe('add_ton_segment'),
        off_segment_action_label: actionDescribe('add_off_segment'),
        overwrite_action_label: actionDescribe('overwrite_cover'),
        play_action_label: actionDescribe('play_pause'),
        keyboard_shortcuts_preset: QNC.keyboardShortcuts?.getActivePreset?.() || 'default',
      };
    }

    return Object.freeze({
      actionShortcutLabel,
      markerShortcutLabel,
      qstoryShortcutLabels,
      actionDescribe,
      qstoryModel,
      partTimelineModel,
      virtualTimelineModel,
      wrapTimelineModel,
    });
  }

  QNC.qstoryViewModels = Object.freeze({ create });
})(window.QNC);
