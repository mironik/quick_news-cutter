/** QStory — DB mutacije i visokorazinski editor commandi (bez timeline rendera). */
window.QNC = window.QNC || {};

(function (QNC) {
  function create(deps) {
    const runtime = deps.runtime;
    const hasProject = deps.hasProject;
    const snap = deps.snap;
    const getStateStore = deps.getStateStore;
    const renderAll = deps.renderAll;

    const globalPlayheadSec = deps.globalPlayheadSec;
    const partTimelineWindow = deps.partTimelineWindow;
    const partAtGlobalSec = deps.partAtGlobalSec;
    const partFps = deps.partFps;
    const partSpan = deps.partSpan;
    const qstoryDuration = deps.qstoryDuration;
    const localSecFromFrame = deps.localSecFromFrame;
    const snapLocalFrame = deps.snapLocalFrame;
    const secondsToTc = deps.secondsToTc;
    const markerSlotAtGlobalSec = deps.markerSlotAtGlobalSec;

    const selectTimelineSecond = deps.selectTimelineSecond;
    const nudgeSourcePoint = deps.nudgeSourcePoint;
    const sourceClipById = deps.sourceClipById;
    const sourceClipDuration = deps.sourceClipDuration;

    if (!getStateStore || !renderAll) {
      console.error('[QStory] qstoryCommands: getStateStore i renderAll su obavezni');
      return null;
    }

    async function read(ctx) {
      return getStateStore().read(ctx);
    }

    async function write(ctx, actionId, body) {
      return getStateStore().write(ctx, actionId, body);
    }

    async function runMutation(ctx, actionId, body) {
      if (!hasProject(ctx)) {
        ctx.setStatus('QStory: prvo otvori projekt.', 'err');
        return;
      }
      if (runtime.playing && actionId === 'qstory.part.select') return;
      if (runtime.busy) return;
      runtime.busy = true;
      try {
        const db = await write(ctx, actionId, body);
        await renderAll(ctx, db);
      } catch (e) {
        ctx.setStatus('QStory: ' + e.message, 'err');
        await renderAll(ctx);
      } finally {
        runtime.busy = false;
      }
    }

    function markSegmentIo(ctx, edge) {
      const db = snap();
      const partId = String(db.selected_part_id || '').trim();
      if (!partId) {
        ctx.setStatus('QStory: odaberi segment.', 'err');
        return;
      }
      const win = partTimelineWindow(db, partId);
      if (!win) {
        ctx.setStatus('QStory: odaberi segment.', 'err');
        return;
      }
      const global = globalPlayheadSec(db);
      if (global < win.start - 0.001 || global > win.end + 0.001) {
        ctx.setStatus('QStory: postavi playhead unutar odabranog segmenta.', 'err');
        return;
      }
      const localSec = global - win.start;
      const snapped = localSecFromFrame(snapLocalFrame(localSec, win.part), win.part);
      runtime.activeIoTarget = { scope: 'segment', partId, edge: edge === 'out' ? 'out' : 'in' };
      runtime.selectedMarkerId = '';
      const actionId = edge === 'out' ? 'qstory.part.mark_out' : 'qstory.part.mark_in';
      return runMutation(ctx, actionId, { part_id: partId, local_sec: snapped });
    }

    async function addMarkerAtPlayhead(ctx) {
      const db = snap();
      const global = globalPlayheadSec(db);
      const hit = partAtGlobalSec(db, global);
      if (!hit?.part) {
        ctx.setStatus('QStory: klikni na timeline da postaviš playhead.', 'err');
        return;
      }
      const snapped = localSecFromFrame(snapLocalFrame(hit.localSec, hit.part), hit.part);
      const timelineSec = hit.start + snapped;
      const globalTc = secondsToTc(timelineSec, 25);
      await runMutation(ctx, 'qstory.marker.create', {
        part_id: hit.part.part_id,
        local_sec: snapped,
        timeline_sec: timelineSec,
        label: globalTc,
      });
    }

    async function nudgeSelectedMarker(ctx, direction) {
      const db = snap();
      const markerId = String(runtime.selectedMarkerId || '').trim();
      if (!markerId) return false;
      const marker = (db.markers || []).find(
        (item) => String(item.marker_id || '') === markerId
      );
      if (!marker) {
        runtime.selectedMarkerId = '';
        return false;
      }
      const current = Number(marker.timeline_sec || 0);
      if (current < 0.001) {
        ctx.setStatus('Početni M marker je zaključan.', 'err');
        return false;
      }
      const frame = 1 / 25;
      const duration = Math.max(0, qstoryDuration(db));
      const targetFrame = Math.round(current * 25) + (direction < 0 ? -1 : 1);
      const target = Math.max(frame, Math.min(duration, targetFrame * frame));
      if (Math.abs(target - current) < 0.0005) return false;
      await runMutation(ctx, 'qstory.marker.update', {
        marker_id: markerId,
        timeline_sec: target,
        label: String(marker.label || marker.tc || '').trim(),
      });
      await selectTimelineSecond(ctx, snap(), target);
      ctx.setStatus('M marker: ' + secondsToTc(target, 25), 'ok');
      return true;
    }

    function virtualShotForPart(db, part) {
      const shotId = String(part?.virtual_shot_id || '').trim();
      if (!shotId) return null;
      return (
        (db.virtual_shots || []).find(
          (shot) => String(shot.shot_id || shot.id || '') === shotId
        ) || null
      );
    }

    async function nudgeSelectedIo(ctx, direction) {
      const target = runtime.activeIoTarget;
      if (!target) return false;
      if (target.scope === 'source') return nudgeSourcePoint(ctx, direction);
      if (target.scope !== 'segment') return false;

      const db = snap();
      const part = (db.parts || []).find(
        (item) => String(item.part_id || '') === String(target.partId || '')
      );
      if (!part) {
        runtime.activeIoTarget = null;
        return false;
      }

      const edge = target.edge === 'out' ? 'out' : 'in';
      const fps = partFps(part);
      const frame = 1 / fps;
      const currentIn = Number(part.in_seconds || 0);
      const currentOut = Number(part.out_seconds || currentIn + frame);
      const shot = virtualShotForPart(db, part);
      const sourceClip = sourceClipById(db, part.clip_id);
      const clipDuration = sourceClipDuration(sourceClip);
      const sourceMin = 0;
      const sourceMax =
        clipDuration > 0
          ? Math.max(currentOut, clipDuration)
          : Math.max(
              currentOut,
              Number(shot?.out_seconds ?? shot?.duration_seconds ?? currentOut)
            );
      const current = edge === 'out' ? currentOut : currentIn;
      const requested = current + (direction < 0 ? -frame : frame);
      const next =
        edge === 'out'
          ? Math.max(currentIn + frame, Math.min(sourceMax, requested))
          : Math.max(sourceMin, Math.min(currentOut - frame, requested));
      const snapped = Math.round(next * fps) / fps;
      if (Math.abs(snapped - current) < 0.0005) return false;

      await runMutation(
        ctx,
        edge === 'out' ? 'qstory.part.mark_out' : 'qstory.part.mark_in',
        { part_id: part.part_id, local_sec: 0, source_sec: snapped }
      );
      ctx.setStatus(edge.toUpperCase() + ' marker: ' + secondsToTc(snapped, fps), 'ok');
      return true;
    }

    function nudgeActiveEditable(ctx, direction) {
      if (runtime.activeIoTarget) return nudgeSelectedIo(ctx, direction);
      if (runtime.selectedMarkerId) return nudgeSelectedMarker(ctx, direction);
      return false;
    }

    async function createCoverFromSelectedSlot(ctx) {
      const db = snap();
      let slotId = String(db.selected_slot_id || '').trim();
      if (!slotId) {
        const slot = markerSlotAtGlobalSec(db, globalPlayheadSec(db));
        if (slot?.slot_id) slotId = String(slot.slot_id);
      }
      const shotId = String(db.selected_shot_id || '').trim();
      if (!slotId) {
        ctx.setStatus('QStory: odaberi odsječak ili postavi playhead u odsječak.', 'err');
        return;
      }
      if (!shotId) {
        ctx.setStatus('QStory: odaberi virtualni kadar za overwrite.', 'err');
        return;
      }
      await runMutation(ctx, 'qstory.cover.create', {
        slot_id: slotId,
        virtual_shot_id: shotId,
      });
      ctx.setStatus('QStory: overwrite videa i A2 spremljen.', 'ok');
    }

    async function deleteSelectedPart(ctx) {
      const db = snap();
      const partId = String(db.selected_part_id || '').trim();
      if (!partId) return;
      delete runtime.playheadByPart[partId];
      await runMutation(ctx, 'qstory.part.delete', { part_id: partId });
    }

    async function selectRelativePart(ctx, delta) {
      const db = snap();
      const parts = Array.isArray(db.parts) ? db.parts : [];
      if (!parts.length) return;
      const selectedId = String(db.selected_part_id || '').trim();
      const current = Math.max(0, parts.findIndex((part) => part.part_id === selectedId));
      const next = Math.max(0, Math.min(parts.length - 1, current + delta));
      const partId = parts[next]?.part_id;
      if (!partId || partId === selectedId) return;
      await runMutation(ctx, 'qstory.part.select', { part_id: partId });
    }

    async function selectVirtualShot(ctx, shotId) {
      const id = String(shotId || '').trim();
      if (!id || !hasProject(ctx)) return null;
      const db = await write(ctx, 'qstory.shot.select', { virtual_shot_id: id });
      const selectedId = String(db?.selected_shot_id || '').trim();
      if (selectedId !== id) {
        throw new Error('baza nije potvrdila odabrani virtualni kadar');
      }
      return db;
    }

    async function saveSourceSelection(ctx, addToTimeline) {
      const draft = runtime.sourceDraft;
      if (!ctx || !draft || runtime.busy) return;
      if (draft.out_seconds <= draft.in_seconds) {
        ctx.setStatus('Virtualni kadar: OUT mora biti nakon IN.', 'err');
        return;
      }
      runtime.busy = true;
      try {
        const result = await QNC.api('POST', '/api/qstory/virtual-shot', {
          project_id: ctx.projectId,
          clip_id: draft.clip_id,
          in_seconds: draft.in_seconds,
          out_seconds: draft.out_seconds,
        });
        const shotId = String(result?.shot?.shot_id || result?.shot?.id || '').trim();
        if (!shotId) throw new Error('baza nije vratila virtualni kadar');
        let state;
        if (addToTimeline) {
          state = await write(ctx, 'qstory.part.create', {
            kind: 'tonovi',
            virtual_shot_id: shotId,
          });
        } else {
          state = await read(ctx);
        }
        runtime.sourceMode = 'all';
        runtime.sourceClipId = draft.clip_id;
        await renderAll(ctx, state);
        ctx.setStatus(
          addToTimeline
            ? 'Virtualni kadar spremljen i dodan u segment timeline.'
            : 'Virtualni kadar spremljen.',
          'ok'
        );
      } catch (error) {
        ctx.setStatus('Virtualni kadar: ' + (error?.message || error), 'err');
      } finally {
        runtime.busy = false;
      }
    }

    async function exportXml(ctx) {
      if (!hasProject(ctx)) {
        ctx.setStatus('QStory XML: nema aktivnog projekta.', 'err');
        return;
      }
      if (!Array.isArray(snap().parts) || snap().parts.length === 0) {
        ctx.setStatus('QStory XML: nema segmenata za export.', 'err');
        return;
      }
      ctx.setStatus('QStory: pripremam Resolve XML...', 'busy');
      try {
        const response = await fetch(
          '/api/qstory/export/xml?project_id=' + encodeURIComponent(ctx.projectId),
          { cache: 'no-store' }
        );
        if (!response.ok) {
          const message = (await response.text()).trim();
          throw new Error(message || 'XML export nije uspio.');
        }
        const disposition = response.headers.get('content-disposition') || '';
        const match = disposition.match(/filename="([^"]+)"/i);
        const filename = match?.[1] || 'QStory_Resolve.xml';
        const url = URL.createObjectURL(await response.blob());
        try {
          const link = document.createElement('a');
          link.href = url;
          link.download = filename;
          link.style.display = 'none';
          document.body.appendChild(link);
          link.click();
          link.remove();
        } finally {
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        }
        ctx.setStatus('QStory: Resolve XML je izvezen.', 'ok');
      } catch (e) {
        ctx.setStatus('QStory XML: ' + e.message, 'err');
      }
    }

    return Object.freeze({
      read,
      write,
      runMutation,
      markSegmentIo,
      addMarkerAtPlayhead,
      nudgeSelectedMarker,
      nudgeSelectedIo,
      nudgeActiveEditable,
      createCoverFromSelectedSlot,
      deleteSelectedPart,
      selectRelativePart,
      selectVirtualShot,
      saveSourceSelection,
      exportXml,
    });
  }

  QNC.qstoryCommands = Object.freeze({ create });
})(window.QNC);
