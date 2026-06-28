/* Media pool clip list — SDK snapshot; inkrementalni patch (Jetson reconcileRows). */
window.QNC = window.QNC || {};

(function (QNC) {
  const PANEL_ID = 'media-pool-clip-list';

  function panelRoot(root) {
    if (!root) return null;
    if (root.matches?.('[data-qnc-panel="' + PANEL_ID + '"]')) return root;
    return root.querySelector?.('[data-qnc-panel="' + PANEL_ID + '"]') || null;
  }

  function rowsSlot(root) {
    return panelRoot(root)?.querySelector?.('[data-qnc-slot="clip-rows"]') || null;
  }

  function emit(pluginId, action, payload) {
    if (!QNC.emitComponent) return Promise.resolve();
    return QNC.emitComponent(pluginId || 'media_pool', PANEL_ID, action, payload || {});
  }

  function esc(v) {
    return String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatDuration(seconds) {
    const v = Number(seconds || 0);
    if (!v) return '0:00';
    const m = Math.floor(v / 60);
    const s = Math.floor(v % 60).toString().padStart(2, '0');
    return m + ':' + s;
  }

  function clipDuration(c) {
    if (c?.timeline_duration_sec) return Number(c.timeline_duration_sec);
    if (c?.duration_sec) return Number(c.duration_sec);
    return 0;
  }

  function transcriptStatus(c, rowNotes) {
    const id = c?.clip_id || '';
    if (rowNotes?.[id]?.indexOf('greška') >= 0) return 'failed';
    if (c?.has_transcript || c?.transcript_status === 'complete') return 'complete';
    if (c?.transcript_status === 'failed') return 'failed';
    if (c?.transcript_status === 'pending' || rowNotes?.[id]?.indexOf('ASR') >= 0) return 'pending';
    return 'none';
  }

  function transcriptLabel(c, rowNotes) {
    const st = transcriptStatus(c, rowNotes);
    if (st === 'complete') return 'Transkript OK';
    if (st === 'failed') return 'Transkript greška';
    if (st === 'pending') return 'Transkript…';
    return 'Transkript —';
  }

  function clipNote(c, rowNotes) {
    const id = c?.clip_id || '';
    const note = rowNotes?.[id] || '';
    if (note) return note;
    const parts = [];
    if (c?.transferred) parts.push('u projektu');
    else if (c?.discovered) parts.push('detektiran');
    if (c?.has_transcript) parts.push('transkript');
    const fs = String(c?.filmstrip_status || 'missing');
    if (fs === 'building') parts.push('filmstrip…');
    if (fs === 'error') parts.push('filmstrip greška');
    return parts.join(' · ') || '—';
  }

  function timelineKey(clip) {
    const seeks = (clip?.timeline_seeks || []).join(',');
    const frames = (clip?.filmstrip_frames || [])
      .map((f) => String(f.frame_index ?? f.index ?? '') + '@' + Number(f.seek_sec ?? 0).toFixed(3))
      .join(',');
    return [
      clip?.filmstrip_status || 'missing',
      clip?.filmstrip_error || '',
      seeks,
      frames,
      clip?.timeline_duration_sec || clip?.duration_sec || 0,
    ].join('|');
  }

  function rowStateKey(clip, data) {
    const id = clip?.clip_id || '';
    const rowNotes = data?.row_notes || {};
    return [
      transcriptStatus(clip, rowNotes),
      clipNote(clip, rowNotes),
      formatDuration(clipDuration(clip)),
      clip?.name || id,
      (data?.selected_ids || []).includes(id) ? '1' : '0',
      data?.current_clip_id === id ? '1' : '0',
    ].join('|');
  }

  function timelineSlotHtml(clipId) {
    return (
      '<div class="pool-main-timeline-host" data-qnc-slot="clip-timeline" data-clip-id="' +
      esc(clipId) +
      '"></div>'
    );
  }

  function renderRow(clip, data) {
    const id = clip.clip_id || '';
    const rowNotes = data?.row_notes || {};
    const sel = (data?.selected_ids || []).includes(id);
    const current = data?.current_clip_id === id;
    const dur = clipDuration(clip);
    const st = transcriptStatus(clip, rowNotes);
    const rowCls =
      'timeline-row' +
      (current ? ' pool-row-active' : '') +
      (st === 'complete' ? ' pool-row-ok' : '') +
      (st === 'failed' ? ' pool-row-err' : '');
    return (
      '<div class="' +
      rowCls +
      '" data-clip-id="' +
      esc(id) +
      '">' +
      '<div class="timeline-label">' +
      '<div class="timeline-title">' +
      '<input type="checkbox" class="pool-row-chk" data-id="' +
      esc(id) +
      '"' +
      (sel ? ' checked' : '') +
      '/>' +
      '<span class="timeline-filename">' +
      esc(clip.name || id) +
      '</span></div>' +
      '<div class="timeline-meta">' +
      esc(formatDuration(dur)) +
      ' | ' +
      esc(transcriptLabel(clip, rowNotes)) +
      ' | ' +
      esc(clipNote(clip, rowNotes)) +
      '</div></div>' +
      timelineSlotHtml(id) +
      '<button type="button" class="clip-edge-btn" data-id="' +
      esc(id) +
      '">' +
      esc(formatDuration(dur)) +
      '</button></div>'
    );
  }

  function patchRowMeta(row, clip, data) {
    if (!row || !clip) return;
    const rowNotes = data?.row_notes || {};
    const meta = row.querySelector('.timeline-meta');
    if (meta) {
      meta.textContent =
        formatDuration(clipDuration(clip)) +
        ' | ' +
        transcriptLabel(clip, rowNotes) +
        ' | ' +
        clipNote(clip, rowNotes);
    }
    const title = row.querySelector('.timeline-filename');
    if (title) title.textContent = clip.name || clip.clip_id || '';
    const edge = row.querySelector('.clip-edge-btn[data-id]');
    if (edge) edge.textContent = formatDuration(clipDuration(clip));

    const st = transcriptStatus(clip, rowNotes);
    row.classList.toggle('pool-row-ok', st === 'complete');
    row.classList.toggle('pool-row-err', st === 'failed');
    row.classList.toggle('pool-row-active', data?.current_clip_id === clip.clip_id);

    const chk = row.querySelector('.pool-row-chk[data-id]');
    if (chk) chk.checked = (data?.selected_ids || []).includes(clip.clip_id);
  }

  async function renderAll(rows, clips, data, ctx) {
    if (!rows) return;
    if (!clips.length) {
      rows.innerHTML =
        '<p class="grid-empty muted">Nema uvezenih klipova — prvo Uvezi na Ingest tabu, zatim Osvježi pool.</p>';
      return;
    }
    rows.innerHTML = clips.map((c) => renderRow(c, data)).join('');
  }

  async function appendRow(rows, clip, data, ctx) {
    if (!rows || !clip?.clip_id) return;
    if (rows.querySelector('.grid-empty')) rows.innerHTML = '';
    rows.insertAdjacentHTML('beforeend', renderRow(clip, data));
  }

  async function reconcileRows(rows, clips, data, ctx, prevClips) {
    const prev = Array.isArray(prevClips) ? prevClips : [];
    const prevById = new Map(prev.map((c) => [c.clip_id, c]));
    const prevIds = prev.map((c) => c.clip_id).filter(Boolean);
    const nextIds = clips.map((c) => c.clip_id).filter(Boolean);
    const prevSet = new Set(prevIds);
    const nextSet = new Set(nextIds);
    const wasEmpty = !prevIds.length;
    const removed = prevIds.some((id) => !nextSet.has(id));
    const orderChanged =
      prevIds.length !== nextIds.length || nextIds.some((id, idx) => id !== prevIds[idx]);

    if (wasEmpty || removed || orderChanged || !rows.querySelector('.timeline-row')) {
      await renderAll(rows, clips, data, ctx);
      return;
    }

    for (const clip of clips) {
      const id = clip.clip_id;
      if (!id) continue;

      if (!prevSet.has(id)) {
        await appendRow(rows, clip, data, ctx);
        continue;
      }

      const row = rows.querySelector('.timeline-row[data-clip-id="' + CSS.escape(id) + '"]');
      if (!row) {
        await renderAll(rows, clips, data, ctx);
        return;
      }

      const old = prevById.get(id) || {};
      const nextTimeline = timelineKey(clip);
      const prevTimeline = row.dataset.qncTimelineKey || timelineKey(old);
      if (nextTimeline !== prevTimeline) row.dataset.qncTimelineKey = nextTimeline;

      const prevRowState = row.dataset.qncRowState || rowStateKey(old, data);
      const nextRowState = rowStateKey(clip, data);
      if (nextRowState !== prevRowState) {
        row.dataset.qncRowState = nextRowState;
        patchRowMeta(row, clip, data);
      }
    }
  }

  function bindList(panel, pluginId) {
    if (panel.dataset.qncPoolListBound === '1') return;
    panel.dataset.qncPoolListBound = '1';
    const rows = rowsSlot(panel);
    if (!rows) return;
    rows.addEventListener('change', (ev) => {
      const chk = ev.target.closest?.('.pool-row-chk[data-id]');
      if (!chk) return;
      emit(pluginId, 'clip.toggle', {
        clip_id: chk.getAttribute('data-id') || '',
        checked: chk.checked,
      });
    });
    rows.addEventListener('click', (ev) => {
      const edge = ev.target.closest?.('.clip-edge-btn[data-id]');
      if (edge) {
        emit(pluginId, 'clip.play', { clip_id: edge.getAttribute('data-id') || '', edge: true });
        return;
      }
      if (
        ev.target.closest?.(
          '.pool-row-chk, .pool-main-timeline-host'
        )
      ) {
        return;
      }
      const row = ev.target.closest?.('.timeline-row[data-clip-id]');
      if (row) emit(pluginId, 'clip.play', { clip_id: row.getAttribute('data-clip-id') || '' });
    });
  }

  async function update(root, data, ctx) {
    const panel = panelRoot(root);
    if (!panel) return;
    const pluginId = ctx?.pluginId || 'media_pool';
    bindList(panel, pluginId);

    const clips = Array.isArray(data?.clips) ? data.clips : [];
    const rows = rowsSlot(panel);
    if (!rows) return;

    if (!clips.length) {
      rows.innerHTML =
        '<p class="grid-empty muted">Nema uvezenih klipova — prvo Uvezi na Ingest tabu, zatim Osvježi pool.</p>';
      return;
    }

    if (data?.forceFull) {
      await renderAll(rows, clips, data, ctx);
      return;
    }

    await reconcileRows(rows, clips, data, ctx, data?.prev_clips || []);
  }

  function mount(root, ctx) {
    const panel = panelRoot(root);
    if (!panel) return;
    bindList(panel, ctx?.pluginId || 'media_pool');
    update(root, { clips: [], forceFull: true }, ctx);
  }

  QNC.components = QNC.components || { registry: new Map() };
  if (QNC.components.register) {
    QNC.components.register(PANEL_ID, {
      PANEL_ID,
      mount,
      update,
      reconcileRows,
    });
  }
})(window.QNC);
