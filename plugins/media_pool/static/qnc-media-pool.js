/* Media Pool — Plugin SDK v1. Clips/virtual_shots/workflow iz ctx.store; samo tehnički handle-i lokalno. */
window.QNC = window.QNC || {};

(function (QNC) {
  if (!QNC.createPluginApp) {
    console.error('[Media Pool] QNC.createPluginApp nije učitan (qnc-plugin-sdk.js)');
    return;
  }

  let sdkCtx = null;
  let actionsInstalled = false;
  let busInstalled = false;

  const ROWS_ID = 'pool-timeline-rows';
  const THUMB_W = 112;

  function maxFilmstripFrames() {
    return 24;
  }

  const handles = {
    thumbRev: 0,
    pollTimer: null,
    pollBusy: false,
    buildingTimeline: new Set(),
    transcribingClips: new Set(), // in-flight mutex only — not used for transcript UI status
    translatingClips: new Set(), // in-flight mutex; transcript remains authoritative in DB
    liveTranscriptClip: null,
    liveSnapshot: null,
    lastPoolSignature: '',
    lastClips: [],
    importWatchUntil: 0,
    importWatchCount: 0,
    playToggleBusy: false,
    controlSeq: 0,
    transportPositionClipId: '',
    transportPositionSec: 0,
    activeEditPoint: '',
  };

  function snap(ctx) {
    const c = ctx || sdkCtx;
    return handles.liveSnapshot || (c && c.store?.get?.('media_pool.clips')) || {};
  }

  function snapClips(ctx) {
    return snap(ctx).clips || [];
  }

  function snapVirtualShots(ctx) {
    return snap(ctx).virtual_shots || [];
  }

  function snapSummary(ctx) {
    return snap(ctx).summary || {};
  }

  function snapWorkflow(ctx) {
    return snap(ctx).workflow || {};
  }

  function workflowSelectedIds(ctx) {
    const c = ctx || sdkCtx;
    return (snapWorkflow(c).selected_clip_ids || []).map(String).filter(Boolean);
  }

  function wfCurrentClipId(ctx) {
    const id = String(snapWorkflow(ctx || sdkCtx).current_clip_id || '').trim();
    return id || null;
  }

  function wfMarkIn(ctx) {
    const v = snapWorkflow(ctx || sdkCtx).mark_in_sec;
    return v == null || v === undefined ? null : Number(v);
  }

  function wfMarkOut(ctx) {
    const v = snapWorkflow(ctx || sdkCtx).mark_out_sec;
    return v == null || v === undefined ? null : Number(v);
  }

  function wfActiveVirtualShotId(ctx) {
    const id = String(snapWorkflow(ctx || sdkCtx).active_virtual_shot_id || '').trim();
    return id || null;
  }

  function wfPlayhead(ctx) {
    const wf = snapWorkflow(ctx || sdkCtx);
    return {
      frame: Math.max(0, Number(wf.playhead_frame || 0)),
      seconds: Math.max(0, Number(wf.playhead_sec || 0)),
      tc: String(wf.playhead_tc || '00:00:00:00'),
      fps: Number(wf.playhead_fps || 25) || 25,
    };
  }

  async function writeWorkflow(ctx, patch) {
    const activeCtx = ctx || sdkCtx;
    if (!activeCtx?.action) throw new Error('[Media Pool] SDK nije spreman');
    await activeCtx.action('workflow.patch', { project_id: poolProjectId(), ...(patch || {}) });
    const d = await activeCtx.store.reload('media_pool.clips');
    return setPoolSnapshot(d);
  }

  function shotsForCurrentClip(ctx, allShots) {
    const clipId = wfCurrentClipId(ctx);
    if (!clipId) return [];
    const source = allShots || snapVirtualShots(ctx);
    return source.filter((s) => String(s.clip_id || '') === clipId);
  }

  /** Prazan project_id → host koristi aktivni projekt (ne šalji 'default'). */
  function poolProjectId() {
    return QNC.getProjectId?.() || '';
  }

  function panelRoot() {
    return document.getElementById('panel-pool');
  }

  function ref(name) {
    return panelRoot()?.querySelector('[data-qnc-ref="' + name + '"]') || null;
  }

  function timelineRowsEl() {
    return (
      ref('timeline-rows') ||
      document.querySelector('#panel-pool [data-qnc-ref="timeline-rows"]') ||
      document.querySelector('#panel-pool [data-qnc-slot="clip-rows"]') ||
      document.querySelector('#panel-pool .timeline-view')
    );
  }

  function clipListPanel() {
    return document.querySelector('#panel-pool [data-qnc-panel="media-pool-clip-list"]');
  }

  function loadMainTimelineHtml() {
    return fetch('/app/components/story-cut-part/component.html', { cache: 'no-store' })
      .then((res) => {
        if (!res.ok) throw new Error('main-timeline HTML nije ucitan');
        return res.text();
      })
      .then((html) => String(html || '').trim());
  }

  function clipTimelineModel(clip, payload) {
    const duration = Math.max(0, clipDuration(clip));
    const fps = fpsForClip(clip);
    const current = payload.current_clip_id === clip.clip_id;
    const markIn = current && payload.mark_in_sec != null && Number.isFinite(Number(payload.mark_in_sec))
      ? Number(payload.mark_in_sec)
      : null;
    const markOut = current && payload.mark_out_sec != null && Number.isFinite(Number(payload.mark_out_sec))
      ? Number(payload.mark_out_sec)
      : null;
    const savedRanges = (payload.virtual_shots || [])
      .filter((shot) => String(shot.clip_id || '') === String(clip.clip_id || ''))
      .map((shot) => {
        const start = Math.max(0, Number(shot.in_seconds || 0));
        const end = Math.max(start, Number(shot.out_seconds || start));
        return {
          id: shot.shot_id || shot.id || '',
          kind: 'saved',
          left_pct: duration > 0 ? (start / duration) * 100 : 0,
          width_pct: duration > 0 ? ((end - start) / duration) * 100 : 0,
          in_label: shot.in_tc || secondsToTc(start, fps),
          out_label: shot.out_tc || secondsToTc(end, fps),
        };
      });
    const activeRange =
      markIn != null && markOut != null && markOut > markIn
        ? [{
            id: clip.clip_id + ':active-range',
            kind: 'active',
            left_pct: duration > 0 ? (markIn / duration) * 100 : 0,
            width_pct: duration > 0 ? ((markOut - markIn) / duration) * 100 : 0,
            in_label: secondsToTc(markIn, fps),
            out_label: secondsToTc(markOut, fps),
          }]
        : [];
    const pins = [];
    if (markIn != null) {
      pins.push({
        id: clip.clip_id + ':in',
        kind: 'in',
        left_pct: duration > 0 ? (markIn / duration) * 100 : 0,
        label: secondsToTc(markIn, fps),
      });
    }
    if (markOut != null) {
      pins.push({
        id: clip.clip_id + ':out',
        kind: 'out',
        left_pct: duration > 0 ? (markOut / duration) * 100 : 0,
        label: secondsToTc(markOut, fps),
      });
    }
    return {
      part_id: clip.clip_id || '',
      project_id: payload.project_id || '',
      clip_id: clip.clip_id || '',
      in_seconds: 0,
      out_seconds: duration,
      duration_sec: duration,
      fps,
      mode: 'clip',
      focused: current,
      playing: current && !!payload.playing,
      show_playhead: current,
      playhead_ratio: current && duration > 0 ? Number(payload.playhead_sec || 0) / duration : 0,
      tracks: { 'audio-1': 'on-visible', video: 'on-visible', 'audio-2': 'on-visible' },
      filmstrip_frames: Array.isArray(clip.filmstrip_frames) ? clip.filmstrip_frames : [],
      in_out_ranges: savedRanges.concat(activeRange),
      timeline_pins: pins,
      labels: {
        empty: clip.name || clip.clip_id || 'Klip',
        audio_1: 'A1 - Kostur',
        audio_2: 'A2 - Audio iz klipa',
      },
    };
  }

  async function mountPoolTimelines(payload) {
    const panel = clipListPanel();
    const mainTimeline = QNC.components?.get?.('main-timeline');
    if (!panel || !mainTimeline?.update) return;
    const html = await loadMainTimelineHtml();
    panel.querySelectorAll('.pool-main-timeline-host[data-clip-id]').forEach((host) => {
      const clipId = String(host.dataset.clipId || '').trim();
      const clip = (payload.clips || []).find((item) => String(item.clip_id || '') === clipId);
      if (!clip) return;
      let timeline = host.querySelector('[data-qnc-panel="main-timeline"]');
      if (!timeline) {
        host.innerHTML = html;
        timeline = host.querySelector('[data-qnc-panel="main-timeline"]');
      }
      if (!timeline) return;
      mainTimeline.mount?.(timeline, { pluginId: 'media_pool' });
      mainTimeline.update(timeline, clipTimelineModel(clip, payload), { pluginId: 'media_pool' });
    });
  }

  function buildRowNotes() {
    const notes = {};
    handles.transcribingClips.forEach((id) => {
      notes[id] = 'ASR…';
    });
    return notes;
  }

  function clipListPayload(prevClips, forceFull) {
    const player = $('pool-player');
    const currentId = wfCurrentClipId();
    return {
      clips: snapClips(),
      prev_clips: prevClips || handles.lastClips || [],
      forceFull: !!forceFull,
      selected_ids: selectedIds(),
      current_clip_id: currentId,
      thumb_rev: handles.thumbRev,
      project_id: poolProjectId(),
      row_notes: buildRowNotes(),
      thumbUrl: (id, sec) => thumbUrl(id, sec),
      snapFn: (sec, clip) => snapToFrame(sec, clip),
      virtual_shots: snapVirtualShots(),
      active_virtual_shot_id: wfActiveVirtualShotId(),
      mark_in_sec: wfMarkIn(),
      mark_out_sec: wfMarkOut(),
      playhead_sec:
        player && currentId && !player.paused
          ? Number(player.currentTime || 0)
          : wfPlayhead().seconds,
      playhead_frame: wfPlayhead().frame,
      playhead_tc: wfPlayhead().tc,
      playhead_fps: wfPlayhead().fps,
      duration_sec:
        player && currentId && Number.isFinite(player.duration) ? Number(player.duration) : 0,
      playing: !!(player && currentId && !player.paused),
    };
  }

  function syncClipRowPlayback() {
    const player = $('pool-player');
    const clip = activePlayerClip();
    const mainTimeline = QNC.components?.get?.('main-timeline');
    if (!player || !clip || !mainTimeline?.updatePlayback) return;
    const duration = Math.max(0, clipDuration(clip) || Number(player.duration || 0));
    const host = clipListPanel()?.querySelector(
      '.pool-main-timeline-host[data-clip-id="' + CSS.escape(clip.clip_id) + '"]'
    );
    const timeline = host?.querySelector?.('[data-qnc-panel="main-timeline"]');
    if (!timeline) return;
    mainTimeline.updatePlayback(timeline, {
      playhead_ratio: duration > 0 ? Number(player.currentTime || 0) / duration : 0,
      playing: !player.paused,
      focused: true,
      show_playhead: true,
    }, { pluginId: 'media_pool' });
  }

  function setPoolSnapshot(d) {
    if (d && typeof d === 'object') {
      handles.liveSnapshot = d;
    }
    return d;
  }

  async function updateClipList(options) {
    const opts = options || {};
    const panel = clipListPanel();
    const api = QNC.components?.get?.('media-pool-clip-list');
    if (!panel || !api?.update) {
      QNC.log('[Media Pool] clip-list nije spreman (panel=' + !!panel + ', api=' + !!api?.update + ')', 'err');
      return false;
    }
    const prev = handles.lastClips || [];
    const payload = clipListPayload(prev, opts.forceFull);
    await api.update(panel, payload, { pluginId: 'media_pool' });
    await mountPoolTimelines(payload);
    handles.lastClips = snapClips().slice();
    updateUi();
    updatePlayerChrome();
    return true;
  }

  function thumbUrl(clipId, seek) {
    return (
      '/api/media-pool/thumbnail?clip_id=' +
      encodeURIComponent(clipId) +
      '&seek=' +
      Number(seek).toFixed(3) +
      '&w=' +
      THUMB_W +
      '&project_id=' +
      encodeURIComponent(poolProjectId()) +
      '&r=' +
      handles.thumbRev
    );
  }

  async function renderRows(options) {
    await updateClipList(options);
  }

  function reconcileClipRows(oldClips, nextClips, nextVirtualShots) {
    applyVirtualShots(nextVirtualShots);
    updateClipList().catch((e) => QNC.setBox('Pool: ' + e.message, 'err'));
  }

  async function loadPool(ctx) {
    const activeCtx = ctx || sdkCtx;
    if (!activeCtx?.store?.reload) {
      throw new Error('[Media Pool] SDK store nije dostupan');
    }
    const oldClips = snapClips(activeCtx);
    const d = await activeCtx.store.reload('media_pool.clips');
    setPoolSnapshot(d);
    if (d.project_id && QNC.setActiveProjectId) QNC.setActiveProjectId(d.project_id);
    const signature = poolSnapshotSignature(d);
    if (signature === handles.lastPoolSignature) {
      return d;
    }
    handles.lastPoolSignature = signature;
    const nextClips = d.clips || [];
    const nextVirtualShots = d.virtual_shots || [];
    handles.lastClips = oldClips.slice();
    reconcileClipRows(oldClips, nextClips, nextVirtualShots);
    requestMissingTimelines();
    maybeEndImportWatch();
    return d;
  }

  function mergePoolUpdates(d) {
    const oldClips = snapClips().slice();
    const changed = Array.isArray(d?.clips) ? d.clips : [];
    const removed = new Set((d?.removed_clip_ids || []).map(String).filter(Boolean));
    if (!changed.length && !removed.size) {
      if (d?.workflow || d?.virtual_shots || d?.summary) {
        setPoolSnapshot({
          ...(snap() || {}),
          project_id: d?.project_id || snap().project_id || '',
          clips: oldClips,
          summary: d?.summary || snapSummary(),
          import_pending_count: Math.max(0, Number(d?.import_pending_count || 0)),
          virtual_shots: d?.virtual_shots || snapVirtualShots(),
          workflow: d?.workflow || snapWorkflow(),
        });
      }
      return false;
    }

    const byId = new Map();
    oldClips.forEach((clip) => {
      const id = String(clip?.clip_id || '').trim();
      if (id && !removed.has(id)) byId.set(id, clip);
    });
    changed.forEach((clip) => {
      const id = String(clip?.clip_id || '').trim();
      if (id && !removed.has(id)) byId.set(id, clip);
    });

    const nextClips = [];
    oldClips.forEach((clip) => {
      const id = String(clip?.clip_id || '').trim();
      if (id && byId.has(id)) {
        nextClips.push(byId.get(id));
        byId.delete(id);
      }
    });
    changed.forEach((clip) => {
      const id = String(clip?.clip_id || '').trim();
      if (id && byId.has(id)) {
        nextClips.push(byId.get(id));
        byId.delete(id);
      }
    });

    setPoolSnapshot({
      ...(snap() || {}),
      project_id: d?.project_id || snap().project_id || '',
      clips: nextClips,
      summary: d?.summary || snapSummary(),
      import_pending_count: Math.max(0, Number(d?.import_pending_count || 0)),
      virtual_shots: d?.virtual_shots || snapVirtualShots(),
      workflow: d?.workflow || snapWorkflow(),
    });
    handles.lastPoolSignature = poolSnapshotSignature(handles.liveSnapshot);
    handles.lastClips = oldClips;
    return true;
  }

  async function pollPoolUpdates() {
    if (handles.pollBusy) return;
    handles.pollBusy = true;
    try {
      const pid = poolProjectId();
      const q = pid ? '?project_id=' + encodeURIComponent(pid) + '&_=' + Date.now() : '?_=' + Date.now();
      const d = await QNC.api('GET', '/api/media-pool/updates' + q);
      if (!mergePoolUpdates(d)) {
        maybeEndImportWatch();
        return;
      }
      await updateClipList({ forceFull: false });
      requestMissingTimelines();
      maybeEndImportWatch();
    } finally {
      handles.pollBusy = false;
    }
  }

  function clipNote(clipId, c) {
    const parts = [];
    if (c.transferred) parts.push('u projektu');
    else if (c.discovered) parts.push('na SD');
    if (c.has_transcript) parts.push('transkript');
    return parts.join(' · ') || '—';
  }

  const REF_BY_LEGACY_ID = {
    'pool-player': 'player',
    'pool-active-transcript': 'active-transcript',
    'chk-pool-select-all': 'select-all',
    'pool-summary': 'summary',
    'btn-pool-refresh': 'refresh',
    'btn-transcribe': 'transcribe',
    'pool-timeline-rows': 'timeline-rows',
    'pool-current-clip': 'current-clip',
    'pool-virtual-shots': 'virtual-shots',
    'pool-time-current': 'time-current',
    'pool-time-total': 'time-total',
    'pool-mark-in-val': 'mark-in-val',
    'pool-mark-in': 'mark-in',
    'pool-mark-out': 'mark-out',
    'pool-mark-out-val': 'mark-out-val',
    'pool-save-inout': 'save-inout',
    'pool-mark-duration': 'mark-duration',
  };

  function $(id) {
    if (id === ROWS_ID || id === 'pool-timeline-rows' || id === 'timeline-rows') {
      return timelineRowsEl();
    }
    return ref(REF_BY_LEGACY_ID[id] || id);
  }

  function formatDuration(seconds) {
    const v = Number(seconds || 0);
    if (!v) return '0:00';
    const m = Math.floor(v / 60);
    const s = Math.floor(v % 60)
      .toString()
      .padStart(2, '0');
    return m + ':' + s;
  }

  function clipDuration(c) {
    const probe = c.media_probe || {};
    if (probe.duration_sec) return Number(probe.duration_sec);
    if (c.timeline_duration_sec) return Number(c.timeline_duration_sec);
    return 0;
  }

  function transcriptStatus(c) {
    if (c.has_transcript || c.transcript_status === 'complete') return 'complete';
    if (c.transcript_status === 'failed') return 'failed';
    if (c.transcript_status === 'pending') return 'pending';
    return 'none';
  }

  function transcriptLabel(c) {
    const st = transcriptStatus(c);
    if (st === 'complete') return 'Transkript OK';
    if (st === 'failed') return 'Transkript greška';
    if (st === 'pending') return 'Transkript…';
    return 'Transkript —';
  }

  function ids() {
    return snapClips().map((c) => c.clip_id).filter(Boolean);
  }

  function selectedIds() {
    return workflowSelectedIds().filter((id) => ids().includes(id));
  }

  function currentTranscriptionRange() {
    const clipId = wfCurrentClipId();
    if (!clipId || !clipById(clipId)) return null;
    const start = wfMarkIn();
    const end = wfMarkOut();
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
    return { clip_id: clipId, start_sec: start, end_sec: end };
  }

  function clipById(id) {
    return snapClips().find((c) => c.clip_id === id) || null;
  }

  function mediaUrl(clipId) {
    const pid = poolProjectId();
    const q =
      'clip_id=' +
      encodeURIComponent(clipId) +
      (pid ? '&project_id=' + encodeURIComponent(pid) : '');
    return '/api/media-pool/media?' + q;
  }

  function syncSelectAll() {
    const chk = $('chk-pool-select-all');
    const all = ids();
    if (!chk) return;
    if (!all.length) {
      chk.checked = false;
      chk.indeterminate = false;
      return;
    }
    const n = selectedIds().length;
    chk.checked = n === all.length;
    chk.indeterminate = n > 0 && n < all.length;
  }

  function poolExtra() {
    const clips = snapClips();
    const t = clips.length;
    const tx = clips.filter((c) => c.has_transcript).length;
    return t ? t + ' u poolu · ' + tx + ' transkript' : '';
  }

  function updateUi() {
    QNC.setShellSelection('pool', selectedIds().length, ids().length, poolExtra());
    syncSelectAll();
    const tr = $('btn-transcribe');
    if (tr) tr.disabled = selectedIds().length === 0;
    const range = ref('transcribe-range');
    if (range) range.disabled = !currentTranscriptionRange();
    const translate = ref('translate');
    if (translate) {
      translate.disabled = !selectedIds().some((id) => !!clipById(id)?.has_transcript);
    }
    const translateRange = ref('translate-range');
    const activeRange = currentTranscriptionRange();
    if (translateRange) {
      translateRange.disabled = !activeRange || !clipById(activeRange.clip_id)?.has_transcript;
    }
  }

  function syncTransport() {
    const player = $('pool-player');
    const cur = $('pool-time-current');
    const tot = $('pool-time-total');
    const markInVal = $('pool-mark-in-val');
    const markOutVal = $('pool-mark-out-val');
    const markDur = $('pool-mark-duration');
    if (!player) return;
    const dur = Number.isFinite(player.duration) ? player.duration : 0;
    const t = Number.isFinite(player.currentTime) ? player.currentTime : 0;
    const clip = activePlayerClip();
    const fps = fpsForClip(clip);
    if (cur) cur.textContent = formatDuration(t);
    if (tot) tot.textContent = formatDuration(dur);
    if (markInVal) {
      markInVal.textContent = wfMarkIn() == null ? '-' : formatDuration(wfMarkIn());
    }
    if (markOutVal) {
      markOutVal.textContent = wfMarkOut() == null ? '-' : formatDuration(wfMarkOut());
    }
    if (markDur) {
      if (wfMarkIn() != null && wfMarkOut() != null && wfMarkOut() > wfMarkIn()) {
        markDur.textContent = formatDuration(wfMarkOut() - wfMarkIn());
      } else {
        markDur.textContent = '-';
      }
    }
    highlightTranscriptAtTime(t);
    syncClipRowPlayback();
  }

  const SENTENCE_END = /[.!?…]["')\]]*$|[.!?…]$/;

  function wordsToSentenceSegments(words) {
    const segs = [];
    if (!words?.length) return segs;
    let bucket = [];
    let start = 0;
    let end = 0;
    function flush() {
      if (!bucket.length) return;
      segs.push({ start, end, text: bucket.join(' ') });
      bucket = [];
    }
    for (const w of words) {
      const word = (w.word || '').trim();
      if (!word) continue;
      if (!bucket.length) start = Number(w.start || 0);
      bucket.push(word);
      end = Number(w.end || start);
      if (SENTENCE_END.test(word)) flush();
    }
    flush();
    return segs;
  }

  function transcriptToSegments(transcript) {
    const raw = transcript?.segments;
    if (raw?.length) {
      return raw
        .map((s) => ({
          start: Number(s.start || 0),
          end: Number(s.end || 0),
          text: String(s.text || '').trim(),
        }))
        .filter((s) => s.text);
    }
    return wordsToSentenceSegments(transcript?.words || []);
  }

  function transcriptBody() {
    return $('pool-active-transcript')?.querySelector('.pool-transcript-body') || null;
  }

  function activeTranscriptChunk() {
    return transcriptBody()?.querySelector('.transcript-chunk-active') || null;
  }

  function highlightTranscriptAtTime(t) {
    const body = transcriptBody();
    if (!body) return;
    const time = Number(t || 0);
    const player = $('pool-player');
    const playing = player && !player.paused;
    body.querySelectorAll('.transcript-chunk').forEach((chunk) => {
      const start = Number(chunk.dataset.start || 0);
      const end = Number(chunk.dataset.end || 0);
      chunk.classList.toggle('transcript-chunk-playing', playing && time >= start && time < end);
    });
  }

  function seekTo(seconds, autoplay) {
    const clipId = $('pool-player')?.dataset?.clipId || wfCurrentClipId();
    const clip = clipId ? clipById(clipId) : null;
    if (!clip) return;
    const pos = positionFromSeconds(clip, seconds);
    if (autoplay === true) {
      startPlaybackNow(clip, pos.seconds).catch((e) => QNC.setBox('Pool: ' + e.message, 'err'));
    }
    else seekPlayerNow(clip, pos.seconds);
    persistPlayhead(clip, pos).catch((e) =>
      QNC.setBox('Pool: ' + e.message, 'err')
    );
  }

  function frameToSeconds(frame, fps) {
    const f = fps > 0 ? fps : 25;
    return Math.max(0, Number(frame || 0)) / f;
  }

  function frameToTc(frame, fps) {
    const f = Math.max(1, Math.round(fps > 0 ? fps : 25));
    const total = Math.max(0, Math.round(Number(frame || 0)));
    const ff = total % f;
    const totalSec = Math.floor(total / f);
    const ss = totalSec % 60;
    const mm = Math.floor(totalSec / 60) % 60;
    const hh = Math.floor(totalSec / 3600);
    const pad = (n) => String(n).padStart(2, '0');
    return pad(hh) + ':' + pad(mm) + ':' + pad(ss) + ':' + pad(ff);
  }

  function positionFromSeconds(clip, seconds) {
    const fps = fpsForClip(clip);
    const frame = Math.max(0, Math.round(Math.max(0, Number(seconds || 0)) * fps));
    return {
      frame,
      seconds: frameToSeconds(frame, fps),
      tc: frameToTc(frame, fps),
      fps,
    };
  }

  function playbackCandidateClip() {
    const player = $('pool-player');
    const clipId = player?.dataset?.clipId || wfCurrentClipId() || selectedIds()[0] || snapClips()[0]?.clip_id || '';
    return clipId ? clipById(clipId) : null;
  }

  function activePlayerClip() {
    const player = $('pool-player');
    const clipId = player?.dataset?.clipId || wfCurrentClipId() || '';
    return clipId ? clipById(clipId) : null;
  }

  function playbackStartSeconds(clip) {
    const player = $('pool-player');
    const wf = wfPlayhead();
    if (!clip?.clip_id) return wf.seconds;
    const sameClip = player?.dataset?.clipId === clip.clip_id;
    const playerTime = sameClip && Number.isFinite(player?.currentTime) ? Number(player.currentTime || 0) : NaN;
    if (player?.src && sameClip && playerTime > 0.001) return playerTime;
    const transportTime =
      handles.transportPositionClipId === clip.clip_id ? Number(handles.transportPositionSec) : NaN;
    if (Number.isFinite(transportTime) && transportTime >= 0) return transportTime;
    const lastSeek = sameClip ? Number(player?.dataset?.qncLastSeekSec) : NaN;
    if (Number.isFinite(lastSeek) && lastSeek >= 0) return lastSeek;
    return wf.seconds;
  }

  function waitForControlReady(player, seq) {
    if (!player) return Promise.resolve(null);
    if (player.readyState >= 2) return Promise.resolve(player);
    return new Promise((resolve) => {
      let done = false;
      let timer = null;
      const finish = () => {
        if (done) return;
        done = true;
        player.removeEventListener('loadedmetadata', finish);
        player.removeEventListener('loadeddata', finish);
        player.removeEventListener('canplay', finish);
        if (timer) window.clearTimeout(timer);
        resolve(seq && player.dataset.qncControlSeq !== seq ? null : player);
      };
      player.addEventListener('loadedmetadata', finish);
      player.addEventListener('loadeddata', finish);
      player.addEventListener('canplay', finish);
      timer = window.setTimeout(finish, 1500);
    });
  }

  function seekControlPlayer(player, seconds, seq) {
    if (!player) return Promise.resolve(null);
    const start = Math.max(0, Number(seconds || 0));
    return new Promise((resolve) => {
      let done = false;
      let timer = null;
      const finish = () => {
        if (done) return;
        done = true;
        player.removeEventListener('seeked', finish);
        if (timer) window.clearTimeout(timer);
        if (seq && player.dataset.qncControlSeq !== seq) {
          resolve(null);
          return;
        }
        player.dataset.qncLastSeekSec = String(start);
        syncTransport();
        resolve(player);
      };
      player.addEventListener('seeked', finish);
      try {
        player.currentTime = start;
        player.dataset.qncLastSeekSec = String(start);
      } catch (_) {
        /* metadata may not be ready on a slow source */
      }
      if (Math.abs(Number(player.currentTime || 0) - start) < 0.02) {
        window.requestAnimationFrame(finish);
      }
      timer = window.setTimeout(finish, 1200);
    });
  }

  function loadClipForControl(clip) {
    const player = $('pool-player');
    if (!player || !clip?.clip_id) return null;
    const clipId = clip.clip_id;
    const changed = player.dataset.clipId !== clipId || !player.src;
    const seq = String(++handles.controlSeq);
    player.dataset.qncControlSeq = seq;
    if (changed) {
      player.dataset.clipId = clipId;
      player.src = mediaUrl(clipId);
      try {
        player.load();
      } catch (_) {
        /* browser may already be loading */
      }
      loadTranscript(clipId);
    }
    highlightActiveRow(clipId);
    updatePlayerChrome();
    renderVirtualShots();
    return { player, ready: waitForControlReady(player, seq), seq };
  }

  function seekPlayerNow(clip, seconds) {
    const start = Math.max(0, Number(seconds || 0));
    handles.transportPositionClipId = clip?.clip_id || '';
    handles.transportPositionSec = start;
    const loaded = loadClipForControl(clip);
    if (loaded?.player) {
      loaded.player.dataset.qncLastSeekSec = String(start);
      loaded.ready
        .then((p) => seekControlPlayer(p, start, loaded.seq))
        .catch((e) => QNC.setBox('Seek: ' + (e?.message || e), 'err'));
    }
    return !!loaded?.player;
  }

  async function startPlaybackNow(clip, seconds) {
    const start = Math.max(0, Number(seconds || 0));
    handles.transportPositionClipId = clip?.clip_id || '';
    handles.transportPositionSec = start;
    const loaded = loadClipForControl(clip);
    if (!loaded?.player) return false;
    const player = loaded.player;
    player.dataset.qncLastSeekSec = String(start);
    const readyPlayer = await loaded.ready;
    if (!readyPlayer || readyPlayer.dataset.qncControlSeq !== loaded.seq) return false;
    await seekControlPlayer(readyPlayer, start, loaded.seq);
    if (readyPlayer.dataset.qncControlSeq !== loaded.seq) return false;
    const playPromise = player.play();
    if (playPromise?.catch) {
      playPromise.catch((e) => QNC.setBox('Play: ' + (e?.message || e || 'blokirano'), 'err'));
    }
    syncTransport();
    return true;
  }

  async function persistPlayhead(clip, pos, opts) {
    if (!clip?.clip_id || !pos) return null;
    const patch = {
      current_clip_id: clip.clip_id,
      playhead_frame: pos.frame,
      playhead_sec: pos.seconds,
      playhead_tc: pos.tc,
      playhead_fps: pos.fps,
    };
    if (opts?.clearMarks) {
      patch.clear_marks = true;
    }
    if (opts?.clearActiveShot) {
      patch.active_virtual_shot_id = '';
    }
    const d = await writeWorkflow(sdkCtx, patch);
    handles.lastPoolSignature = poolSnapshotSignature(d);
    handles.lastClips = snapClips().slice();
    syncTransport();
    highlightActiveRow(clip.clip_id);
    updatePlayerChrome();
    renderVirtualShots();
    await updateClipList();
    if (!opts?.quiet) {
      QNC.setBox?.('Timeline: ' + (d?.workflow?.playhead_tc || pos.tc) + ' · Space play/pause', 'ok');
    }
    return d;
  }

  function positionTranscriptHud(chunk, show) {
    const scroll = $('pool-active-transcript')?.querySelector('.pool-transcript-scroll');
    const hud = scroll?.querySelector('.pool-transcript-hud');
    if (!scroll || !hud || !chunk) return;
    if (show === false) {
      hud.hidden = true;
      return;
    }
    const clip = activePlayerClip();
    const fps = fpsForClip(clip);
    const start = Number(chunk.dataset.start || 0);
    const parts = formatSpanSfParts(start, fps);
    const timeEl = hud.querySelector('.pool-transcript-hud-time');
    const framesEl = hud.querySelector('.pool-transcript-hud-frames');
    const inMark = hud.querySelector('.pool-transcript-hud-mark.in');
    const outMark = hud.querySelector('.pool-transcript-hud-mark.out');
    if (timeEl) timeEl.textContent = parts.sec + ':';
    if (framesEl) framesEl.textContent = parts.frames;
    const chunkStart = Number(chunk.dataset.start || 0);
    const chunkEnd = Number(chunk.dataset.end || chunkStart);
    const hasIn =
      wfMarkIn() != null && chunkStart <= wfMarkIn() && chunkEnd > wfMarkIn();
    const hasOut =
      wfMarkOut() != null && chunkStart < wfMarkOut() && chunkEnd >= wfMarkOut();
    if (inMark) inMark.classList.toggle('is-on', hasIn);
    if (outMark) outMark.classList.toggle('is-on', hasOut);
    const top = chunk.offsetTop - hud.offsetHeight - 6;
    const left = Math.max(0, chunk.offsetLeft);
    hud.style.top = Math.max(0, top) + 'px';
    hud.style.left = left + 'px';
    hud.hidden = false;
  }

  function updateTranscriptChunkMarkers() {
    const body = transcriptBody();
    if (!body) return;
    const inT = wfMarkIn();
    const outT = wfMarkOut();
    body.querySelectorAll('.transcript-chunk').forEach((chunk) => {
      const start = Number(chunk.dataset.start || 0);
      const end = Number(chunk.dataset.end || start);
      chunk.classList.remove(
        'transcript-chunk-mark-in',
        'transcript-chunk-mark-out',
        'transcript-chunk-in-range'
      );
      if (inT != null && start <= inT && end > inT) chunk.classList.add('transcript-chunk-mark-in');
      if (outT != null && start < outT && end >= outT) chunk.classList.add('transcript-chunk-mark-out');
      if (inT != null && outT != null && outT > inT && end > inT && start < outT) {
        chunk.classList.add('transcript-chunk-in-range');
      }
    });
    const active = activeTranscriptChunk();
    if (active) positionTranscriptHud(active);
  }

  function markTranscriptIzrez() {
    const body = transcriptBody();
    if (!body) return;
    body.querySelectorAll('.transcript-chunk-in-range').forEach((chunk) => {
      chunk.classList.add('transcript-chunk-izrez');
      chunk.classList.remove('transcript-chunk-in-range');
    });
  }

  function onTranscriptChunkClick(chunk) {
    const body = transcriptBody();
    if (!body || !chunk) return;
    body.querySelectorAll('.transcript-chunk').forEach((el) => {
      el.classList.remove('transcript-chunk-active', 'transcript-chunk-playing');
    });
    chunk.classList.add('transcript-chunk-active');
    positionTranscriptHud(chunk);
    seekTo(Number(chunk.dataset.start || 0), false);
  }

  function ensureTranscriptShell(box) {
    let scroll = box.querySelector('.pool-transcript-scroll');
    if (scroll) return scroll;
    box.innerHTML = '';
    scroll = document.createElement('div');
    scroll.className = 'pool-transcript-scroll';
    const hud = document.createElement('div');
    hud.className = 'pool-transcript-hud';
    hud.hidden = true;
    hud.innerHTML =
      '<span class="pool-transcript-hud-time"></span>' +
      '<span class="pool-transcript-hud-frames"></span>' +
      '<span class="pool-transcript-hud-mark in">IN</span>' +
      '<span class="pool-transcript-hud-mark out">OUT</span>';
    const body = document.createElement('div');
    body.className = 'pool-transcript-body';
    scroll.append(hud, body);
    box.appendChild(scroll);
    scroll.addEventListener('scroll', () => {
      const active = activeTranscriptChunk();
      const hud = scroll.querySelector('.pool-transcript-hud');
      if (active && hud && !hud.hidden) positionTranscriptHud(active);
    });
    return scroll;
  }

  function createTranscriptChunk(seg) {
    const span = document.createElement('span');
    span.className = 'transcript-chunk';
    span.dataset.start = String(seg.start);
    span.dataset.end = String(seg.end);
    span.textContent = (seg.text || '').trim();
    span.addEventListener('click', () => onTranscriptChunkClick(span));
    return span;
  }

  function transcriptLanguageLabel(code) {
    const key = String(code || '').trim().toLowerCase().split(/[-_]/)[0];
    return {
      hr: 'hrvatski',
      en: 'engleski',
      de: 'njemački',
      it: 'talijanski',
      fr: 'francuski',
      es: 'španjolski',
      sl: 'slovenski',
      sr: 'srpski',
      bs: 'bosanski',
      ru: 'ruski',
      uk: 'ukrajinski',
      ar: 'arapski',
      zh: 'kineski',
      ja: 'japanski',
    }[key] || key || 'nepoznat';
  }

  function renderTranscriptLanguage(box, scroll, transcript) {
    box.querySelector('.pool-transcript-language')?.remove();
    const source = String(transcript?.source_language || '').trim();
    const target = String(transcript?.language || '').trim();
    if (!source && !target) return;
    const meta = document.createElement('div');
    meta.className = 'pool-transcript-language';
    meta.textContent =
      source && target && source !== target
        ? 'Prepoznati jezik: ' + transcriptLanguageLabel(source) +
          ' → prijevod: ' + transcriptLanguageLabel(target) +
          (transcript?.partially_translated ? ' (djelomično)' : '')
        : 'Jezik transkripta: ' + transcriptLanguageLabel(target || source);
    box.insertBefore(meta, scroll);
  }

  function beginLiveTranscript(clipId) {
    handles.liveTranscriptClip = clipId;
    const box = $('pool-active-transcript');
    if (!box) return;
    box.classList.remove('muted');
    box.querySelector('.pool-transcript-language')?.remove();
    const scroll = ensureTranscriptShell(box);
    const body = scroll.querySelector('.pool-transcript-body');
    if (body) body.innerHTML = '';
    const hint = document.createElement('p');
    hint.className = 'transcript-live-hint muted';
    hint.textContent = 'Transkripcija u tijeku…';
    body?.appendChild(hint);
  }

  function appendTranscriptSegment(clipId, seg) {
    const box = $('pool-active-transcript');
    if (!box || handles.liveTranscriptClip !== clipId) return;
    const body = transcriptBody() || ensureTranscriptShell(box).querySelector('.pool-transcript-body');
    if (!body) return;
    const hint = body.querySelector('.transcript-live-hint');
    if (hint) hint.remove();
    body.appendChild(createTranscriptChunk(seg));
    const scroll = box.querySelector('.pool-transcript-scroll');
    if (scroll) scroll.scrollTop = scroll.scrollHeight;
  }

  function finishLiveTranscript(clipId) {
    handles.liveTranscriptClip = null;
    if (wfCurrentClipId() === clipId) {
      loadTranscript(clipId);
    }
  }

  function renderTranscriptPanel(transcript) {
    const box = $('pool-active-transcript');
    if (!box) return;
    if (handles.liveTranscriptClip) return;
    if (!transcript) {
      box.innerHTML = 'Nema transkripta — označi clip i pokreni transkripciju.';
      box.classList.add('muted');
      return;
    }
    box.classList.remove('muted');
    const text = transcript.text || '';
    const segments = transcriptToSegments(transcript);
    if (!segments.length) {
      box.innerHTML = text || 'Transkript prazan.';
      return;
    }
    const scroll = ensureTranscriptShell(box);
    renderTranscriptLanguage(box, scroll, transcript);
    const body = scroll.querySelector('.pool-transcript-body');
    if (!body) return;
    body.innerHTML = '';
    for (const seg of segments) {
      body.appendChild(createTranscriptChunk(seg));
    }
    updateTranscriptChunkMarkers();
    const player = $('pool-player');
    if (player) highlightTranscriptAtTime(player.currentTime || 0);
  }

  async function transcribeClipStream(clipId, pid, range) {
    const request = {
      clip_ids: [clipId],
      language: 'auto',
      project_id: pid,
    };
    if (range) {
      request.start_sec = range.start_sec;
      request.end_sec = range.end_sec;
    }
    const res = await fetch('/api/ai-search/transcribe-stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    });
    if (!res.ok) {
      const text = await res.text();
      let msg = text;
      try {
        const d = JSON.parse(text);
        msg = (d.detail && d.detail.message) || d.message || text;
      } catch {
        /* raw text */
      }
      throw new Error(msg || 'Transkripcija nije uspjela');
    }
    const reader = res.body && res.body.getReader ? res.body.getReader() : null;
    if (!reader) throw new Error('Stream nije dostupan');

    const decoder = new TextDecoder();
    let buffer = '';
    let lastEvent = null;
    const segments = [];
    let text = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const chunks = buffer.split('\n\n');
      buffer = chunks.pop() || '';
      for (const chunk of chunks) {
        const line = chunk.split('\n').find((l) => l.startsWith('data: '));
        if (!line) continue;
        let ev;
        try {
          ev = JSON.parse(line.slice(6));
        } catch {
          continue;
        }
        lastEvent = ev;
        if (ev.type === 'segment' && ev.segment) {
          segments.push(ev.segment);
          text = text ? text + ' ' + (ev.segment.text || '') : ev.segment.text || '';
          appendTranscriptSegment(clipId, ev.segment);
        } else if (ev.type === 'error') {
          throw new Error(ev.error || 'Transkripcija nije uspjela');
        }
      }
    }
    if (lastEvent?.type === 'complete' && lastEvent.transcript) {
      return lastEvent;
    }
    return {
      type: 'complete',
      transcript: { text: text.trim(), segments },
    };
  }

  async function loadTranscript(clipId) {
    if (handles.liveTranscriptClip === clipId) return;
    const pid = poolProjectId();
    if (!sdkCtx?.action) {
      renderTranscriptPanel(null);
      return;
    }
    try {
      const d = await sdkCtx.action('transcript.get', {
        project_id: pid,
        clip_id: clipId,
      });
      renderTranscriptPanel(d.transcript || null);
    } catch {
      renderTranscriptPanel(null);
    }
  }

  function updatePlayerChrome() {
    const label = $('pool-current-clip');
    const c = activePlayerClip();
    if (label) {
      label.textContent = c ? c.clip_id : 'Klikni sličicu za odabir clipa';
    }
    if (c?.has_transcript) {
      loadTranscript(c.clip_id);
    } else {
      renderTranscriptPanel(null);
    }
    syncTransport();
    renderVirtualShots();
  }

  function virtualShotThumbUrl(shotId, kind) {
    const pid = poolProjectId();
    return (
      '/api/media-pool/virtual-shot/' +
      encodeURIComponent(shotId) +
      '/thumb?project_id=' +
      encodeURIComponent(pid) +
      '&kind=' +
      encodeURIComponent(kind || 'in') +
      '&r=' +
      handles.thumbRev
    );
  }

  function virtualShotDuration(shot) {
    const duration = Number(shot.duration_seconds || 0);
    if (duration > 0) return duration;
    const inSec = Number(shot.in_seconds || 0);
    const outSec = Number(shot.out_seconds || 0);
    return outSec > inSec ? outSec - inSec : 0;
  }

  function durationColorClass(shot, prefix) {
    const key = String(shot?.duration_color_key || '').trim().replace(/[^a-z0-9_-]/gi, '');
    return key ? ' ' + prefix + key : '';
  }

  function applyVirtualShots(nextVirtualShots) {
    renderVirtualShots(nextVirtualShots || snapVirtualShots());
  }

  function renderVirtualShots(allVirtualShots) {
    const box = $('pool-virtual-shots');
    if (!box) return;
    const shots = allVirtualShots || snapVirtualShots();
    if (!shots.length) {
      box.innerHTML = '<span class="muted">Nema virtualnih kadrova — IN, OUT, Enter.</span>';
      return;
    }
    const clip = activePlayerClip();
    const fps = fpsForClip(clip);
    box.innerHTML = shots
      .map((shot) => {
        const isCurrentClip = wfCurrentClipId() && String(shot.clip_id || '') === wfCurrentClipId();
        const active = wfActiveVirtualShotId() === shot.id ? ' pool-vshot-active' : '';
        const originClass = shot.source === 'ai' ? ' pool-vshot-ai' : ' pool-vshot-manual';
        const dur = shotDurationParts(shot, fps);
        return (
          '<div class="pool-vshot-item' +
          active +
          originClass +
          durationColorClass(shot, 'pool-vshot-duration-') +
          (isCurrentClip ? ' pool-vshot-current-clip' : '') +
          '" data-shot-id="' +
          QNC.esc(shot.id) +
          '" title="' +
          QNC.esc((shot.source === 'ai' ? 'AI kadar' : 'Ručni kadar') + ' · ' + (shot.clip_id || '')) +
          '">' +
          '<button type="button" class="pool-vshot-thumb' +
          (wfActiveVirtualShotId() === shot.id && handles.activeEditPoint === 'in' ? ' is-editing' : '') +
          '" data-play-shot="' +
          QNC.esc(shot.id) +
          '" data-edit-point="in' +
          '"><img src="' +
          virtualShotThumbUrl(shot.id, 'in') +
          '" alt="" loading="lazy"/></button>' +
          '<span class="pool-vshot-dur">' +
          QNC.esc(dur.sec) +
          ':<span class="pool-vshot-dur-frames">' +
          QNC.esc(dur.frames) +
          '</span><small>' +
          QNC.esc(shot.clip_id || '') +
          '</small></span>' +
          '<button type="button" class="pool-vshot-thumb' +
          (wfActiveVirtualShotId() === shot.id && handles.activeEditPoint === 'out' ? ' is-editing' : '') +
          '" data-play-shot="' +
          QNC.esc(shot.id) +
          '" data-edit-point="out' +
          '"><img src="' +
          virtualShotThumbUrl(shot.id, 'out') +
          '" alt="" loading="lazy"/></button></div>'
        );
      })
      .join('');
    box.querySelectorAll('[data-play-shot]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const shot = shots.find((s) => s.id === btn.dataset.playShot);
        if (shot) playVirtualShot(shot, btn.dataset.editPoint || 'in');
      });
    });
  }

  async function playVirtualShot(shot, editPoint) {
    const clip = clipById(shot.clip_id);
    if (!clip) return;
    handles.activeEditPoint = editPoint === 'out' ? 'out' : 'in';
    const inSec = Number(shot.in_seconds);
    const targetSec = handles.activeEditPoint === 'out' ? Number(shot.out_seconds) : inSec;
    await writeWorkflow(sdkCtx, {
      mark_in_sec: inSec,
      mark_out_sec: Number(shot.out_seconds),
      active_virtual_shot_id: shot.id,
      current_clip_id: clip.clip_id,
    });
    playClip(clip, targetSec, false);
    syncTransport();
    renderVirtualShots();
  }

  function virtualShotsSignature(shots) {
    return (shots || [])
      .map((s) => [s.id, s.clip_id, s.in_seconds, s.out_seconds].join(':'))
      .join('|');
  }

  function poolSnapshotSignature(d) {
    const clips = d?.clips || [];
    const wf = d?.workflow || {};
    return JSON.stringify({
      clips: clips.map((c) => [
        c.clip_id,
        c.transferred,
        c.has_transcript,
        c.transcript_status || '',
        c.filmstrip_status || 'missing',
        c.filmstrip_error || '',
        (c.timeline_seeks || []).join(','),
        (c.filmstrip_frames || [])
          .map((f) => String(f.frame_index ?? f.index ?? '') + '@' + Number(f.seek_sec ?? 0).toFixed(3))
          .join(','),
        c.timeline_duration_sec || 0,
        c.name || '',
      ]),
      virtual: virtualShotsSignature(d?.virtual_shots),
      selected: (wf.selected_clip_ids || []).slice().sort().join(','),
      current: wf.current_clip_id || '',
      playhead_frame: wf.playhead_frame || 0,
      playhead_tc: wf.playhead_tc || '',
      import_pending_count: Math.max(0, Number(d?.import_pending_count || 0)),
    });
  }

  function highlightActiveRow(clipId) {
    document.querySelectorAll('.timeline-row[data-clip-id]').forEach((row) => {
      row.classList.toggle('pool-row-active', row.getAttribute('data-clip-id') === clipId);
    });
  }

  async function playClip(clip, startAt, resetMarks, autoplay) {
    if (!clip?.clip_id) return;
    const pos = positionFromSeconds(clip, startAt || 0);
    if (autoplay !== false) await startPlaybackNow(clip, pos.seconds);
    else seekPlayerNow(clip, pos.seconds);
    await persistPlayhead(clip, pos, {
      clearMarks: resetMarks !== false,
      quiet: true,
    });
  }

  function requestMissingTimelines() {
    if (QNC.getActiveTab?.() !== 'pool') return;
    const currentClipId = wfCurrentClipId();
    if (!currentClipId) return;
    const missing = snapClips()
      .filter((clip) => {
        const status = String(clip.filmstrip_status || 'missing');
        return (
          clip.clip_id === currentClipId &&
          clip.transferred &&
          !(clip.timeline_seeks || []).length &&
          status !== 'building' &&
          status !== 'ready' &&
          status !== 'error'
        );
      })
      .filter((clip) => !handles.buildingTimeline.has(clip.clip_id))
      .slice(0, 1);
    missing.forEach((clip) => {
      const pid = poolProjectId();
      handles.buildingTimeline.add(clip.clip_id);
      const buildReq = sdkCtx
        ? sdkCtx.action('filmstrip.build', {
            clip_id: clip.clip_id,
            frames: maxFilmstripFrames(),
            project_id: pid,
            media_path: clip.proxy_path || '',
          })
        : QNC.api('POST', '/api/media-pool/timeline/build', {
            clip_id: clip.clip_id,
            frames: maxFilmstripFrames(),
            project_id: pid,
            media_path: clip.proxy_path || '',
          });
      buildReq
        .then(() => {
          handles.buildingTimeline.delete(clip.clip_id);
          return loadPool();
        })
        .catch((e) => {
          handles.buildingTimeline.delete(clip.clip_id);
          QNC.log('[Media Pool] film-strip: ' + e.message, 'err');
        });
    });
  }

  function beginImportWatch(count) {
    handles.importWatchUntil = Date.now() + 180000;
    handles.importWatchCount = Math.max(0, Number(count) || 0);
    handles.lastPoolSignature = '';
    handles.lastClips = [];
  }

  function importWatchActive() {
    return handles.importWatchUntil > Date.now();
  }

  function maybeEndImportWatch() {
    if (!importWatchActive()) return;
    const clips = snapClips();
    if (!clips.length) return;
    const pending = clips.some((clip) => {
      const fs = String(clip.filmstrip_status || 'missing');
      return (
        fs === 'building' ||
        (clip.transferred && !(clip.timeline_seeks || []).length && fs !== 'ready' && fs !== 'error')
      );
    });
    if (!pending) {
      handles.importWatchUntil = 0;
      handles.importWatchCount = 0;
    }
  }

  function poolNeedsPoll() {
    if (Math.max(0, Number(snap().import_pending_count || 0)) > 0) return true;
    if (importWatchActive()) return true;
    const currentClipId = wfCurrentClipId();
    if (!currentClipId) return false;
    return snapClips().some((clip) => {
      const status = String(clip.filmstrip_status || 'missing');
      return (
        (clip.clip_id === currentClipId && status === 'building') ||
        (clip.clip_id === currentClipId &&
          clip.transferred &&
          !(clip.timeline_seeks || []).length &&
          status !== 'ready' &&
          status !== 'error')
      );
    });
  }

  function startPoolPolling() {
    if (handles.pollTimer) return;
    handles.pollTimer = setInterval(() => {
      if (QNC.getActiveTab?.() !== 'pool') return;
      if (!poolNeedsPoll()) return;
      pollPoolUpdates().catch((e) => QNC.log('[Media Pool] background update: ' + e.message, 'err'));
    }, 3000);
  }

  function stopPoolPolling() {
    if (!handles.pollTimer) return;
    clearInterval(handles.pollTimer);
    handles.pollTimer = null;
  }

  /** Oslobodi proxy stream prije brisanja projekta (Windows drži lock na open file). */
  function releasePlayerMedia() {
    const player = $('pool-player');
    if (!player) return;
    player.pause();
    player.removeAttribute('src');
    try {
      player.load();
    } catch (_) {
      /* ignore */
    }
  }

  function releaseProjectHold(ctx) {
    stopPoolPolling();
    releasePlayerMedia();
    const activeCtx = ctx || sdkCtx;
    activeCtx?.store?.invalidate?.('media_pool.clips');
    handles.buildingTimeline.clear();
    handles.transcribingClips.clear();
    handles.translatingClips.clear();
    handles.liveSnapshot = null;
    handles.pollBusy = false;
    handles.lastPoolSignature = '';
    handles.lastClips = [];
    handles.importWatchUntil = 0;
    handles.importWatchCount = 0;
  }

  function fpsForClip(clip) {
    const raw = String(clip?.fps || clip?.media_probe?.fps || clip?.fx6_metadata?.fps || '');
    const parsed = parseFloat(raw);
    return parsed > 0 ? parsed : 25;
  }

  function fpsForCurrentClip() {
    return fpsForClip(activePlayerClip());
  }

  function snapToFrame(seconds, clip) {
    const fps = fpsForClip(clip);
    const frame = 1 / fps;
    if (!Number.isFinite(seconds) || frame <= 0) return seconds || 0;
    return Math.max(0, Math.round(seconds / frame) * frame);
  }

  function secondsToTc(seconds, fps) {
    const f = fps > 0 ? fps : 25;
    const total = Math.max(0, Math.round(seconds * f));
    const frames = total % f;
    const totalSec = Math.floor(total / f);
    const ss = totalSec % 60;
    const mm = Math.floor(totalSec / 60) % 60;
    const hh = Math.floor(totalSec / 3600);
    const pad = (n) => String(n).padStart(2, '0');
    return pad(hh) + ':' + pad(mm) + ':' + pad(ss) + ':' + pad(frames);
  }

  /** Trajanje virtualnog kadra: sekunde + kadrovi, npr. 15:23 = 15 s i 23. sličica. */
  function formatSpanSfParts(seconds, fps) {
    const f = fps > 0 ? fps : 25;
    const total = Math.max(0, Math.round(Number(seconds || 0) * f));
    return {
      sec: String(Math.floor(total / f)),
      frames: String(total % f).padStart(2, '0'),
    };
  }

  function shotDurationParts(shot, fps) {
    const label = String(shot?.duration_label || '').trim();
    if (label.includes(':')) {
      const parts = label.split(':');
      return { sec: parts[0] || '0', frames: parts[1] || '00' };
    }
    return formatSpanSfParts(virtualShotDuration(shot), fps);
  }

  function markTimeFromTranscript(kind) {
    const chunk = activeTranscriptChunk();
    if (!chunk) return null;
    const start = Number(chunk.dataset.start || 0);
    const end = Number(chunk.dataset.end || start);
    return kind === 'out' ? end : start;
  }

  async function setMarkIn() {
    const player = $('pool-player');
    const clip = activePlayerClip();
    if (!player?.src || !clip) {
      QNC.setBox('Prvo odaberi clip (klik na sličicu).', 'err');
      return;
    }
    const fromTx = markTimeFromTranscript('in');
    const markIn = snapToFrame(fromTx != null ? fromTx : player.currentTime || 0, clip);
    handles.activeEditPoint = 'in';
    const patch = {
      current_clip_id: clip.clip_id,
      mark_in_sec: markIn,
      active_virtual_shot_id: wfActiveVirtualShotId(),
    };
    if (wfMarkOut() != null && wfMarkOut() <= markIn) {
      patch.mark_out_sec = null;
    }
    await writeWorkflow(sdkCtx, patch);
    syncTransport();
    updateTranscriptChunkMarkers();
    renderVirtualShots();
    await updateClipList();
  }

  async function setMarkOut() {
    const player = $('pool-player');
    const clip = activePlayerClip();
    if (!player?.src || !clip) {
      QNC.setBox('Prvo odaberi clip (klik na sličicu).', 'err');
      return;
    }
    const fromTx = markTimeFromTranscript('out');
    const markOut = snapToFrame(fromTx != null ? fromTx : player.currentTime || 0, clip);
    handles.activeEditPoint = 'out';
    if (wfMarkIn() == null) QNC.setBox('Prvo označi IN (I).', 'err');
    if (markOut <= wfMarkIn()) QNC.setBox('OUT mora biti poslije IN točke.', 'err');
    await writeWorkflow(sdkCtx, {
      current_clip_id: clip.clip_id,
      mark_out_sec: markOut,
      active_virtual_shot_id: wfActiveVirtualShotId(),
    });
    syncTransport();
    updateTranscriptChunkMarkers();
    renderVirtualShots();
    await updateClipList();
  }

  async function saveInOut() {
    const clip = activePlayerClip();
    if (!clip?.clip_id) {
      QNC.setBox('Prvo odaberi clip (klik na sličicu).', 'err');
      return;
    }
    if (wfMarkIn() == null || wfMarkOut() == null || wfMarkOut() <= wfMarkIn()) {
      QNC.setBox('Označi ispravan IN i OUT prije spremanja.', 'err');
      return;
    }
    const fps = fpsForClip(clip);
    const inSec = snapToFrame(wfMarkIn(), clip);
    const outSec = snapToFrame(wfMarkOut(), clip);
    if (outSec <= inSec) {
      QNC.setBox('OUT mora biti poslije IN točke.', 'err');
      return;
    }
    const pid = poolProjectId();
    try {
      QNC.setBox('Spremam virtualni kadar…', 'busy');
      const activeShotId = wfActiveVirtualShotId();
      const actionId = activeShotId ? 'virtual-shot.update' : 'virtual-shot.create';
      const d = await sdkCtx.action(actionId, {
        project_id: pid,
        shot_id: activeShotId || undefined,
        clip_id: clip.clip_id,
        in_seconds: inSec,
        out_seconds: outSec,
        windows_original_path: clip.windows_original_path || null,
      });
      setPoolSnapshot(await sdkCtx.store.reload('media_pool.clips'));
      applyVirtualShots(snapVirtualShots());
      handles.thumbRev++;
      await writeWorkflow(sdkCtx, {
        active_virtual_shot_id: d?.shot?.id || '',
      });
      markTranscriptIzrez();
      updateTranscriptChunkMarkers();
      syncTransport();
      await updateClipList();
      QNC.setBox(
        activeShotId
          ? 'Virtualni kadar ažuriran (trajno u projektu).'
          : 'Virtualni kadar spremljen (trajno u projektu).',
        'ok'
      );
      QNC.log(
        '[Pool] virtual shot ' + clip.clip_id + ' ' + formatDuration(inSec) + '–' + formatDuration(outSec),
        'ok'
      );
    } catch (e) {
      QNC.setBox('Spremanje: ' + e.message, 'err');
    }
  }

  async function persistCurrentPlayerPlayhead() {
    const player = $('pool-player');
    const clip = activePlayerClip();
    if (!player?.src || !clip) return;
    await persistPlayhead(clip, positionFromSeconds(clip, player.currentTime || 0), { quiet: true });
  }

  async function togglePlayback(event) {
    event?.preventDefault?.();
    event?.stopPropagation?.();
    event?.stopImmediatePropagation?.();
    if (event?.repeat || handles.playToggleBusy) return;
    const player = $('pool-player');
    const clip = playbackCandidateClip();
    if (!player || !clip) {
      QNC.setBox('Odaberi clip za play.', 'err');
      return;
    }
    handles.playToggleBusy = true;
    try {
      const playerTime = Number.isFinite(player.currentTime) ? Number(player.currentTime || 0) : 0;
      if (player.src && !player.paused) {
        player.pause();
        await persistPlayhead(clip, positionFromSeconds(clip, playerTime), { quiet: true });
        return;
      }
      const startSeconds = playbackStartSeconds(clip);
      await startPlaybackNow(clip, startSeconds);
      await persistPlayhead(clip, positionFromSeconds(clip, startSeconds), { quiet: true });
    } catch (e) {
      QNC.setBox('Pool: ' + e.message, 'err');
    } finally {
      handles.playToggleBusy = false;
    }
  }

  async function stepPlayerByFrames(frameCount) {
    const player = $('pool-player');
    const clip = activePlayerClip();
    if (!player?.src || !clip) return;
    const fps = fpsForClip(clip);
    const frame = 1 / fps;
    const duration = Number.isFinite(player.duration) ? player.duration : 0;
    const activePoint = handles.activeEditPoint;
    const activeShotId = wfActiveVirtualShotId();
    const currentPoint =
      activePoint === 'in' ? wfMarkIn() : activePoint === 'out' ? wfMarkOut() : null;
    const next = (currentPoint != null ? currentPoint : player.currentTime || 0) + frame * frameCount;
    const pos = positionFromSeconds(clip, Math.max(0, Math.min(next, duration || next)));
    seekPlayerNow(clip, pos.seconds);
    if (activePoint) {
      const inSec = activePoint === 'in' ? pos.seconds : wfMarkIn();
      const outSec = activePoint === 'out' ? pos.seconds : wfMarkOut();
      if (inSec == null || outSec == null || outSec <= inSec) {
        QNC.setBox('IN mora biti najmanje jedan frame prije OUT točke.', 'err');
        return;
      }
      await writeWorkflow(sdkCtx, {
        current_clip_id: clip.clip_id,
        playhead_frame: pos.frame,
        playhead_sec: pos.seconds,
        playhead_tc: pos.tc,
        playhead_fps: fps,
        mark_in_sec: inSec,
        mark_out_sec: outSec,
        active_virtual_shot_id: activeShotId || '',
      });
      syncTransport();
      renderVirtualShots();
      await updateClipList();
      return;
    }
    persistPlayhead(clip, pos, { quiet: true }).catch((e) => QNC.setBox('Pool: ' + e.message, 'err'));
  }

  let unbindPoolShortcuts = null;

  async function bindPoolShortcuts() {
    if (!QNC.keyboardShortcuts?.bind) return;
    if (unbindPoolShortcuts) {
      unbindPoolShortcuts();
      unbindPoolShortcuts = null;
    }
    unbindPoolShortcuts = await QNC.keyboardShortcuts.bind(
      'media_pool',
      {
        play_pause: (event) => togglePlayback(event),
        mark_in: () => setMarkIn(),
        mark_out: () => setMarkOut(),
        save_virtual_shot: () => saveInOut(),
        step_back_frame: () => stepPlayerByFrames(-1),
        step_forward_frame: () => stepPlayerByFrames(1),
        translate_transcript: () => translateTranscript(!!currentTranscriptionRange()),
      },
      {
        isActive: () => QNC.getActiveTab && QNC.getActiveTab() === 'pool',
        ignoreInputIds: [],
        capture: true,
      }
    );
  }

  function bindPlayer() {
    const player = $('pool-player');
    if (!player) return;
    player.addEventListener('timeupdate', syncTransport);
    player.addEventListener('loadedmetadata', syncTransport);
  }

  function installActionBridge(ctx, force) {
    const root = panelRoot();
    if (!actionsInstalled && QNC.installComponentActions) {
      QNC.installComponentActions(root, 'media_pool');
      actionsInstalled = true;
    }
    if (force) {
      QNC.componentBus?.offPlugin?.('media_pool');
      busInstalled = false;
    }
    if (busInstalled || !ctx) return;
    if (root) root.dataset.qncMediaBus = 'installing';
    ctx.on('timeline.seek', (event) => {
      const clipId = event.payload?.clip_id || event.root?.dataset?.clipId;
      const sec = Number(event.payload?.seconds);
      const clip = clipId ? clipById(clipId) : null;
      if (clip && Number.isFinite(sec)) {
        const pos = positionFromSeconds(clip, sec);
        seekPlayerNow(clip, pos.seconds);
        persistPlayhead(clip, pos, { clearActiveShot: true }).catch((e) =>
          ctx.setStatus('Pool: ' + e.message, 'err')
        );
      }
    });
    ctx.on('main_timeline.seek', (event) => {
      const clipId = event.payload?.clip_id || event.payload?.part_id;
      const sec = Number(event.payload?.seconds);
      const clip = clipId ? clipById(clipId) : null;
      if (clip && Number.isFinite(sec)) {
        const pos = positionFromSeconds(clip, sec);
        seekPlayerNow(clip, pos.seconds);
        persistPlayhead(clip, pos, { clearActiveShot: true }).catch((e) =>
          ctx.setStatus('Pool: ' + e.message, 'err')
        );
      }
    });
    ctx.on('mark.in', setMarkIn);
    ctx.on('mark.out', setMarkOut);
    ctx.on('virtual-shot.create', saveInOut);
    ctx.on('clips.refresh', refresh);
    ctx.on('transcription.queue', () => transcribe(false));
    ctx.on('transcription.range', () => transcribe(true));
    ctx.on('translation.queue', () => translateTranscript(false));
    ctx.on('translation.range', () => translateTranscript(true));
    ctx.on('clip.toggle', (event) => {
      const id = String(event.payload?.clip_id || '').trim();
      if (!id) return;
      writeWorkflow(ctx, { toggle_clip_id: id, clip_selected: !!event.payload?.checked })
        .then(() => updateUi())
        .catch((e) => ctx.setStatus('Pool: ' + e.message, 'err'));
    });
    ctx.on('clip.play', (event) => {
      const id = String(event.payload?.clip_id || '').trim();
      const clip = id ? clipById(id) : null;
      if (!clip) return;
      const d = clipDuration(clip);
      const start = event.payload?.edge ? Math.max(0, d - 0.5) : 0;
      playClip(clip, start).catch((e) => ctx.setStatus('Pool: ' + e.message, 'err'));
    });
    ctx.on('clips.select-all', (event) => {
      const checked = !!event?.payload?.checked;
      writeWorkflow(ctx, { selected_clip_ids: checked ? ids() : [] })
        .then(() => renderRows())
        .catch((e) => ctx.setStatus('Pool: ' + e.message, 'err'));
    });
    busInstalled = true;
    if (root) root.dataset.qncMediaBus = 'ready';
  }

  async function refresh() {
    try {
      const d = await loadPool();
      updateUi();
      if (snapClips().length) {
        QNC.setBox('Media pool: ' + snapClips().length + ' clipova', 'ok');
      } else {
        QNC.setBox('Media pool prazan.', 'ok');
      }
      return d;
    } catch (e) {
      QNC.setBox('Pool: ' + e.message, 'err');
    }
  }

  async function transcribe(rangeOnly) {
    const pid = poolProjectId();
    const range = rangeOnly ? currentTranscriptionRange() : null;
    const list = range
      ? [range.clip_id]
      : selectedIds().filter((id) => snapClips().some((c) => c.clip_id === id));
    if (!list.length) {
      QNC.setBox('Označi checkboxom clipove za transkripciju.', 'err');
      return;
    }
    if (rangeOnly && !range) {
      QNC.setBox('Za IN–OUT transkripciju otvori klip i postavi valjane IN/OUT oznake.', 'err');
      return;
    }
    try {
      const asr = await QNC.api('GET', '/api/asr/health');
      if (asr.status !== 'ok') {
        QNC.setBox(asr.message || 'ASR offline', 'err');
        return;
      }
    } catch (e) {
      QNC.setBox('ASR: ' + e.message, 'err');
      return;
    }
    const btn = ref('transcribe');
    if (btn) btn.disabled = true;
    let ok = 0;
    let fail = 0;
    try {
      for (let i = 0; i < list.length; i++) {
        const id = list[i];
        if (handles.transcribingClips.has(id)) continue;
        const clip = clipById(id);
        const rangeLabel = range
          ? ' (' + formatDuration(range.start_sec) + '–' + formatDuration(range.end_sec) + ')'
          : '';
        QNC.setBox('Transkripcija ' + (i + 1) + '/' + list.length + ': ' + id + rangeLabel, 'busy');
        handles.transcribingClips.add(id);
        if (clip) {
          beginLiveTranscript(id);
        }
        try {
          const last = await transcribeClipStream(id, pid, range);
          if (last?.type === 'complete') {
            finishLiveTranscript(id);
            ok++;
          } else {
            finishLiveTranscript(id);
            fail++;
          }
        } catch (e) {
          finishLiveTranscript(id);
          fail++;
          if (QNC.getActiveTab && QNC.getActiveTab() === 'pool') {
            QNC.setBox('Transkripcija: ' + (e.message || 'greška'), 'err');
          }
        }
        handles.transcribingClips.delete(id);
      }
      await loadPool();
      QNC.setBox('Transkripcija: ' + ok + ' OK, ' + fail + ' greška', fail ? 'err' : 'ok');
    } finally {
      handles.liveTranscriptClip = null;
      if (btn) btn.disabled = false;
    }
  }

  async function translateTranscript(rangeOnly) {
    const pid = poolProjectId();
    const range = rangeOnly ? currentTranscriptionRange() : null;
    if (rangeOnly && !range) {
      QNC.setBox('Za djelomični prijevod postavi valjane IN/OUT oznake.', 'err');
      return;
    }
    const list = range
      ? [range.clip_id]
      : selectedIds().filter((id) => !!clipById(id)?.has_transcript);
    if (!list.length) {
      QNC.setBox('Označi klip koji već ima transkript.', 'err');
      return;
    }
    try {
      const health = await QNC.api('GET', '/api/translation/health');
      if (health.status !== 'ok') {
        QNC.setBox(health.message || 'Lokalni prijevod nije spreman.', 'err');
        return;
      }
    } catch (e) {
      QNC.setBox('Prijevod: ' + e.message, 'err');
      return;
    }

    const wholeButton = ref('translate');
    const rangeButton = ref('translate-range');
    if (wholeButton) wholeButton.disabled = true;
    if (rangeButton) rangeButton.disabled = true;
    let ok = 0;
    let fail = 0;
    try {
      for (let i = 0; i < list.length; i++) {
        const clipId = list[i];
        if (handles.translatingClips.has(clipId)) continue;
        handles.translatingClips.add(clipId);
        const scope = range
          ? ' (' + formatDuration(range.start_sec) + '–' + formatDuration(range.end_sec) + ')'
          : '';
        QNC.setBox('Prijevod ' + (i + 1) + '/' + list.length + ': ' + clipId + scope, 'busy');
        try {
          await QNC.api('POST', '/api/ai-search/translate-transcript', {
            project_id: pid,
            clip_id: clipId,
            ...(range
              ? { start_sec: range.start_sec, end_sec: range.end_sec }
              : {}),
          });
          if (wfCurrentClipId() === clipId) await loadTranscript(clipId);
          ok++;
        } catch (e) {
          fail++;
          QNC.setBox('Prijevod: ' + (e.message || 'greška'), 'err');
        } finally {
          handles.translatingClips.delete(clipId);
        }
      }
      await loadPool();
      QNC.setBox('Prijevod: ' + ok + ' OK, ' + fail + ' greška', fail ? 'err' : 'ok');
    } finally {
      updateUi();
    }
  }

  const app = QNC.createPluginApp({
    pluginId: 'media_pool',
    tabId: 'pool',
    apiNamespace: '/api/media-pool',
    snapshots: ['media_pool.clips'],
    snapshotLoaders: {
      'media_pool.clips': { path: '/clips', projectScoped: true },
    },
  });

  app.lifecycle({
    async onInit(ctx) {
      sdkCtx = ctx;
      bindPlayer();
      installActionBridge(ctx);
      await bindPoolShortcuts().catch((e) => {
        QNC.log('[Media Pool] shortcuts: ' + (e?.message || e), 'err');
      });

      ctx.onShell('project:changed', () => {
        ctx.store.invalidate('media_pool.clips');
        releaseProjectHold(ctx);
        loadPool(ctx)
          .then(() => {
            if (snapClips(ctx).length) renderRows();
          })
          .catch((e) => ctx.setStatus('Pool: ' + e.message, 'err'));
      });

      ctx.onShell('project:deleting', () => {
        releaseProjectHold(ctx);
      });

      ctx.onShell('keyboard-shortcuts:changed', () => {
        bindPoolShortcuts().catch(() => {});
      });

      renderRows({ forceFull: true });
      QNC.log('[Media Pool] SDK modul spreman', 'ok');
    },

    async onShow(ctx) {
      sdkCtx = ctx;
      installActionBridge(ctx, true);
      await bindPoolShortcuts().catch((e) => {
        QNC.log('[Media Pool] shortcuts: ' + (e?.message || e), 'err');
      });
      startPoolPolling();
      loadPool(ctx)
        .then(() => {
          if (snapClips(ctx).length && !handles.lastClips.length) {
            updateClipList({ forceFull: true });
          }
        })
        .catch((e) => ctx.setStatus('Pool: ' + e.message, 'err'));
    },

    onHide() {
      stopPoolPolling();
      releasePlayerMedia();
    },

    onDestroy(ctx) {
      stopPoolPolling();
      releasePlayerMedia();
      if (unbindPoolShortcuts) {
        unbindPoolShortcuts();
        unbindPoolShortcuts = null;
      }
      busInstalled = false;
      actionsInstalled = false;
      sdkCtx = null;
      ctx.teardown();
    },
  });

  app.register();
})(window.QNC);
