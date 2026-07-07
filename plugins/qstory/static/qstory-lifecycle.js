/** QStory — plugin lifecycle i event handleri. */
window.QNC = window.QNC || {};

(function (QNC) {
  function create(deps) {
    const runtime = deps.runtime;
    const snap = deps.snap;
    const hasProject = deps.hasProject;
    const sourceTimelineId = deps.sourceTimelineId;
    const timelineStructureV = deps.timelineStructureV;
    const q = deps.q;
    const comp = deps.comp;
    const pluginCtx = deps.pluginCtx;

    const commands = deps.commands;
    const render = deps.render;
    const source = deps.source;
    const playback = deps.playback;
    const transport = deps.transport;
    const shortcuts = deps.shortcuts;
    const timelineNav = deps.timelineNav;

    const partSpan = deps.partSpan;
    const partTimelineWindow = deps.partTimelineWindow;
    const qstoryDuration = deps.qstoryDuration;
    const globalPlayheadSec = deps.globalPlayheadSec;
    const setPlayhead = deps.setPlayhead;
    const setPlayheadLocalSec = deps.setPlayheadLocalSec;
    const persistPartSelect = deps.persistPartSelect;

    function onInit(ctx) {
      render.mountComponents();
      transport.bindVirtualShotPointer(ctx);
      ctx.on('qstory_source_editor.action', (ev) => {
        transport.runSourceEditorAction(ctx, String(ev.payload?.action || ''));
      });

      ctx.onShell('project:changed', () => {
        runtime.playheadByPart = {};
        runtime.globalPlayheadSec = 0;
        runtime.qstoryVideoKey = '';
        runtime.selectedMarkerId = '';
        runtime.activeIoTarget = null;
        runtime.quickCoverMode = false;
        runtime.sourceMode = 'all';
        runtime.sourceClipId = '';
        runtime.sourceDraft = null;
        runtime.sourcePreviewActive = false;
        source.stopSourceAssetPolling();
        playback.stopPlayback(ctx, false);
        QNC.qstoryVirtualRender?.release?.();
        runtime.previewOpen = false;
        runtime.state = {};
      });

      ctx.onShell('keyboard-shortcuts:changed', async () => {
        await shortcuts.bind(ctx);
        if (QNC.getActiveTab?.() === 'qstoryboard') {
          await render.renderAll(ctx);
        }
      });

      ctx.onShell('project:data-changed', async (payload) => {
        if (payload?.reason !== 'ingest-complete' || payload?.scope !== 'ingest') return;
        if (String(payload?.projectId || '') !== String(ctx.projectId || '')) return;
        if (QNC.getActiveTab?.() !== 'qstoryboard' || runtime.busy) return;
        try {
          const state = await commands.read(ctx);
          await render.renderAll(ctx, state);
          ctx.setStatus('QStory: uvoz klipova je dovršen, podaci su osvježeni.', 'ok');
        } catch (e) {
          ctx.setStatus('QStory osvježavanje nakon uvoza: ' + e.message, 'err');
        }
      });

      ctx.on('qstory.refresh', async () => {
        if (!hasProject(ctx)) return;
        try {
          const state = await commands.read(ctx);
          await render.renderAll(ctx, state);
        } catch (e) {
          ctx.setStatus('QStory: ' + e.message, 'err');
        }
      });

      ctx.on('qstory.export_xml', async () => {
        await commands.exportXml(ctx);
      });

      ctx.on('qstory.part.create', async (ev) => {
        const kind = String(ev.payload?.kind || 'tonovi').trim();
        await commands.runMutation(ctx, 'qstory.part.create', { kind });
      });

      ctx.on('qstory.part.delete', async (ev) => {
        const db = snap();
        const partId = String(ev.payload?.part_id || db.selected_part_id || '').trim();
        if (!partId) return;
        delete runtime.playheadByPart[partId];
        await commands.runMutation(ctx, 'qstory.part.delete', { part_id: partId });
      });

      ctx.on('qstory.part.select', async (ev) => {
        const partId = String(ev.payload?.part_id || '').trim();
        if (!partId) return;
        const db = snap();
        if (ev.payload?.playhead_ratio != null) {
          setPlayhead(partId, ev.payload.playhead_ratio, db);
        } else {
          const win = partTimelineWindow(db, partId);
          if (win) {
            const global = globalPlayheadSec(db);
            if (global < win.start - 0.001 || global > win.end + 0.001) {
              timelineNav.syncPlayheadToSelectedPart(db, partId, 0);
            }
          }
        }
        await commands.runMutation(ctx, 'qstory.part.select', { part_id: partId });
      });

      ctx.on('qstory.shot.select', async (ev) => {
        const shotId = String(ev.payload?.virtual_shot_id || '').trim();
        if (!shotId) return;
        await transport.selectVirtualShot(ctx, shotId);
      });

      ctx.on('qstory.marker_slot.select', async (ev) => {
        const slotId = String(ev.payload?.slot_id || '').trim();
        if (!slotId) return;
        await commands.runMutation(ctx, 'qstory.marker_slot.select', { slot_id: slotId });
      });

      ctx.on('qstory.marker.delete', async (ev) => {
        const markerId = String(ev.payload?.marker_id || '').trim();
        if (!markerId) return;
        await commands.runMutation(ctx, 'qstory.marker.delete', { marker_id: markerId });
      });

      ctx.on('qstory.marker.move', async (ev) => {
        const markerId = String(ev.payload?.marker_id || '').trim();
        const direction = String(ev.payload?.direction || '').trim();
        if (!markerId || !direction) return;
        await commands.runMutation(ctx, 'qstory.marker.move', { marker_id: markerId, direction });
      });

      ctx.on('qstory.marker.update', async (ev) => {
        const markerId = String(ev.payload?.marker_id || '').trim();
        const timelineSec = Number(ev.payload?.timeline_sec);
        if (!markerId || !Number.isFinite(timelineSec)) return;
        await commands.runMutation(ctx, 'qstory.marker.update', {
          marker_id: markerId,
          timeline_sec: timelineSec,
          label: String(ev.payload?.label || '').trim(),
        });
      });

      ctx.on('qstory.cover.create', async (ev) => {
        const db = snap();
        const slotId = String(ev.payload?.slot_id || db.selected_slot_id || '').trim();
        const shotId = String(ev.payload?.virtual_shot_id || db.selected_shot_id || '').trim();
        if (!slotId) {
          ctx.setStatus('QStory: odaberi odsječak na timelineu.', 'err');
          return;
        }
        if (!shotId) {
          ctx.setStatus('QStory: odaberi virtualni kadar za overwrite.', 'err');
          return;
        }
        await commands.runMutation(ctx, 'qstory.cover.create', {
          slot_id: slotId,
          virtual_shot_id: shotId,
        });
      });

      ctx.on('qstory.cover.select', async (ev) => {
        const coverId = String(ev.payload?.cover_id || '').trim();
        if (!coverId) return;
        await commands.runMutation(ctx, 'qstory.cover.select', { cover_id: coverId });
      });

      ctx.on('qstory.cover.delete', async (ev) => {
        const coverId = String(ev.payload?.cover_id || '').trim();
        if (!coverId) return;
        await commands.runMutation(ctx, 'qstory.cover.delete', { cover_id: coverId });
      });

      ctx.on('qstory.play_toggle', () => transport.toggleStoryPlayback(ctx));
      ctx.on('qstory.test', () => transport.toggleStoryPlayback(ctx));

      ctx.on('qstory.commit', async () => {
        await commands.runMutation(ctx, 'qstory.commit');
        ctx.setStatus('QStory GOTOVO: spremljeno u projekt.', 'ok');
      });

      ctx.on('qstory.preview.close', () => {
        if (runtime.sourcePreviewActive) {
          playback.qstoryPlayer()?.pause?.();
          runtime.sourcePreviewActive = false;
          runtime.previewOpen = false;
          void render.renderAll(ctx);
          return;
        }
        playback.stopPlayback(ctx, false);
      });

      ctx.on('qstory_main_timeline.seek', async (ev) => {
        const eventPartId = String(ev.payload?.part_id || '').trim();
        if (eventPartId === sourceTimelineId && runtime.sourceMode === 'all') {
          const draft = runtime.sourceDraft;
          if (!draft) return;
          draft.active_point = '';
          runtime.activeIoTarget = null;
          draft.playhead_sec = source.snapSourceSecond(
            ev.payload?.seconds != null
              ? Number(ev.payload.seconds)
              : Number(ev.payload?.ratio || 0) * draft.duration,
            draft.fps,
            draft.duration
          );
          const player = source.sourceEditorElements().player;
          if (player) {
            player.pause();
            player.currentTime = draft.playhead_sec;
          }
          source.updateSourcePlaybackChrome();
          return;
        }
        const db = snap();
        runtime.selectedMarkerId = '';
        runtime.activeIoTarget = null;
        const ratio = Math.max(0, Math.min(1, Number(ev.payload?.ratio) || 0));
        const partId = eventPartId;
        if (runtime.playing) playback.stopPlayback(ctx, true);

        let focusPartId = partId;

        if (partId === '__qstory_virtual__') {
          const parts = Array.isArray(db.parts) ? db.parts : [];
          const dur = qstoryDuration(db);
          const target = ratio * Math.max(0, dur);
          let cursor = 0;
          for (const part of parts) {
            const span = partSpan(part);
            if (target <= cursor + span + 0.001) {
              const localSec = span > 0 ? target - cursor : 0;
              setPlayheadLocalSec(part.part_id, localSec, db);
              playback.seekPreviewPlayer(ctx, part, localSec);
              focusPartId = part.part_id;
              break;
            }
            cursor += span;
          }
        } else if (partId) {
          const part = (db.parts || []).find((item) => item.part_id === partId);
          const localSec =
            ev.payload?.seconds != null
              ? Number(ev.payload.seconds)
              : ratio * (partTimelineWindow(db, partId)?.span || 0);
          setPlayheadLocalSec(partId, localSec, db);
          if (part) playback.seekPreviewPlayer(ctx, part, localSec);
        }

        render.renderTimelinePlayheads(ctx, db);
        persistPartSelect(ctx, focusPartId);
      });

      ctx.on('qstory_main_timeline.slot.select', async (ev) => {
        const slotId = String(ev.payload?.slot_id || '').trim();
        if (!slotId) return;
        await commands.runMutation(ctx, 'qstory.marker_slot.select', { slot_id: slotId });
      });

      ctx.on('qstory_main_timeline.cover.select', async (ev) => {
        const coverId = String(ev.payload?.cover_id || '').trim();
        if (!coverId) return;
        await commands.runMutation(ctx, 'qstory.cover.select', { cover_id: coverId });
      });

      ctx.on('qstory_main_timeline.marker.select', async (ev) => {
        const db = snap();
        const markerId = String(ev.payload?.marker_id || '').trim();
        const marker = (db.markers || []).find((item) => String(item.marker_id || '') === markerId);
        if (!marker) return;
        runtime.activeIoTarget = null;
        if (runtime.sourceDraft) runtime.sourceDraft.active_point = '';
        if (Number(marker.timeline_sec || 0) < 0.001) {
          runtime.selectedMarkerId = '';
          ctx.setStatus('Početni M marker je zaključan.', 'err');
        } else {
          runtime.selectedMarkerId = markerId;
          ctx.setStatus('M marker odabran — pomakni ga tipkama ← i →.', 'ok');
        }
        await timelineNav.selectTimelineSecond(ctx, db, Number(marker.timeline_sec || 0));
      });

      ctx.on('qstory_main_timeline.pin.select', async (ev) => {
        const edge = String(ev.payload?.pin_kind || '').trim();
        if (edge !== 'in' && edge !== 'out') return;
        const partId = String(ev.payload?.part_id || '').trim();
        runtime.selectedMarkerId = '';

        if (partId === sourceTimelineId && runtime.sourceMode === 'all') {
          const draft = runtime.sourceDraft;
          if (!draft) return;
          draft.active_point = edge;
          draft.playhead_sec = edge === 'out' ? draft.out_seconds : draft.in_seconds;
          runtime.activeIoTarget = { scope: 'source', partId, edge };
          const player = source.sourceEditorElements().player;
          if (player) {
            player.pause();
            player.currentTime = draft.playhead_sec;
          }
          source.renderSourceTimeline(ctx, snap());
          ctx.setStatus(edge.toUpperCase() + ' marker odabran — pomakni ga tipkama ← i →.', 'ok');
          return;
        }

        const db = snap();
        const part = (db.parts || []).find((item) => String(item.part_id || '') === partId);
        if (!part) return;
        runtime.activeIoTarget = { scope: 'segment', partId, edge };
        if (String(db.selected_part_id || '') !== partId) {
          await commands.runMutation(ctx, 'qstory.part.select', { part_id: partId });
        } else {
          await render.renderAll(ctx, db);
        }
        ctx.setStatus(edge.toUpperCase() + ' marker odabran — pomakni ga tipkama ← i →.', 'ok');
      });

      ctx.on('qstory_main_timeline.segment.select', async (ev) => {
        const partId = String(ev.payload?.part_id || '').trim();
        if (!partId || partId === '__qstory_virtual__') return;
        const db = snap();
        timelineNav.syncPlayheadToSelectedPart(db, partId, 0);
        if (partId !== db.selected_part_id) {
          await commands.runMutation(ctx, 'qstory.part.select', { part_id: partId });
        } else {
          render.renderTimelinePlayheads(ctx, db, { onlyPartId: partId });
        }
      });

      ctx.on('qstory_main_timeline.delete', async (ev) => {
        const db = snap();
        const partId = String(ev.payload?.id || ev.payload?.part_id || db.selected_part_id || '').trim();
        if (!partId || partId === '__qstory_virtual__') return;
        delete runtime.playheadByPart[partId];
        await commands.runMutation(ctx, 'qstory.part.delete', { part_id: partId });
      });

      ctx.on('qstory.timeline.scrub', (ev) => {
        const db = snap();
        const ratio = Number(ev.payload?.ratio);
        if (!Number.isFinite(ratio)) return;
        const parts = db.parts || [];
        const dur = qstoryDuration(db);
        const target = ratio * dur;
        let cursor = 0;
        for (const part of parts) {
          const span = partSpan(part);
          if (target <= cursor + span + 0.001) {
            setPlayhead(part.part_id, span > 0 ? (target - cursor) / span : 0, db);
            persistPartSelect(ctx, part.part_id);
            render.renderTimelinePlayheads(ctx, db);
            return;
          }
          cursor += span;
        }
      });

      void shortcuts.bind(ctx);
      QNC.log('[QStory] DB-first timeline v' + timelineStructureV, 'ok');
    }

    async function onShow(ctx) {
      transport.bindVirtualShotPointer(ctx);
      if (!hasProject(ctx)) {
        ctx.setStatus('Prvo otvori projekt na Project tabu.', 'err');
        await render.renderAll(ctx);
        return;
      }
      runtime.busy = false;
      render.ensureMounted();
      const toolbar = q('[data-qnc-panel="qstory-toolbar"]');
      comp('qstory-toolbar')?.mount?.(toolbar, pluginCtx);
      await shortcuts.bind(ctx);
      try {
        const state = await commands.read(ctx);
        await render.renderAll(ctx, state);
      } catch (e) {
        ctx.setStatus('QStory: ' + e.message, 'err');
      }
    }

    function onDestroy(ctx) {
      runtime.mounted = false;
      playback.stopPlayback(ctx, false);
      source.stopSourceAssetPolling();
      const sourcePlayer = source.sourceEditorElements().player;
      if (sourcePlayer) {
        sourcePlayer.pause();
        sourcePlayer.removeAttribute('src');
        try {
          sourcePlayer.load();
        } catch (_) {}
      }
      transport.unbindVirtualShotPointer();
      shortcuts.unbind();
      playback.releaseQStoryAudioMix();
      ctx.teardown();
    }

    return Object.freeze({ onInit, onShow, onDestroy });
  }

  QNC.qstoryLifecycle = Object.freeze({ create });
})(window.QNC);
