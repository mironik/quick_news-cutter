/* Story orkestrator — samo wiring: lifecycle, eventi, render koordinacija. Logika u story-*.js modulima. */
window.QNC = window.QNC || {};

(function (QNC) {
  if (!QNC.createPluginApp) {
    console.error('[Story] QNC.createPluginApp nije učitan (qnc-plugin-sdk.js)');
    return;
  }
  if (!QNC.storyPartMath || !QNC.storyPlaylist || !QNC.storyPlayhead) {
    console.error('[Story] story moduli (plugin.json module_js) nisu učitani prije orkestratora');
    return;
  }

  const PM = QNC.storyPartMath;
  const PL = QNC.storyPlaylist;

  const runtime = {
    mounted: false,
    busy: false,
    rendering: false,
    renderPending: false,
    playing: false,
    paused: false,
    playPartId: '',
    playMode: '',
    storyVideoKey: '',
    playTimer: null,
    playToken: 0,
    playheadByPart: {},
    globalPlayheadSec: 0,
    playlist: null,
    previewOpen: false,
    previewLabel: '',
    state: {},
  };
  const PH = QNC.storyPlayhead.create(runtime, PM);
  const PLUGIN_CTX = { pluginId: 'story' };
  const TIMELINE_STRUCTURE_V = '1.6.5';
  let unbindStoryShortcuts = null;
  let unbindVirtualShotPointer = null;

  function panel() {
    return document.getElementById('panel-storyboard');
  }

  function q(selector) {
    return (panel() || document).querySelector(selector);
  }

  function comp(id) {
    return QNC.components?.get?.(id);
  }

  function storyRoots() {
    return {
      layout: q('[data-qnc-panel="story-tab-layout"]'),
      toolbar: q('[data-qnc-panel="story-toolbar"]'),
      preview: q('[data-qnc-panel="story-preview-overlay"]'),
      shots: q('[data-qnc-panel="story-virtual-shots"]'),
      wrapTimeline: q('[data-qnc-panel="story-wrap-timeline"]'),
      virtualTimelineCol: q('[data-qnc-slot="story-virtual-timeline"]'),
    };
  }

  function mountedRoot(root) {
    return !!root && root.dataset.qncComponentMounted === '1';
  }

  function storyTimelinesReady() {
    const roots = storyRoots();
    return !!roots.layout && !!roots.wrapTimeline && !!roots.virtualTimelineCol;
  }

  function storyComponentsMounted() {
    const roots = storyRoots();
    return (
      mountedRoot(roots.layout) &&
      mountedRoot(roots.toolbar) &&
      mountedRoot(roots.preview) &&
      mountedRoot(roots.shots)
    );
  }

  function snap() {
    return runtime.state || {};
  }

  function hasProject(ctx) {
    return !!String(ctx.projectId || '').trim();
  }

  function tcFormat(seconds, fps) {
    return comp('main-timeline')?.sdk?.secondsToTimecode?.(seconds, fps);
  }

  const {
    partSpan,
    partInSec,
    partOutSec,
    partFps,
    segmentFrameCount,
    partDurationFrames,
    localSecFromFrame,
    snapLocalFrame,
    localSecFromSource,
    sourceSecFromLocal,
    storyDuration,
    timelineWindows,
    partTimelineWindow,
    partTimelineStart,
    partAtGlobalSec,
    isOffPart,
    mediaUrl,
    pct,
    rangeHit,
    coverFps,
    filmstripFramesForSource,
  } = PM;

  function storyFilmstripFrames(db, source, slots) {
    return filmstripFramesForSource(db, source, slots);
  }

  const {
    buildStoryPlayPlaylist,
    playlistDuration,
    locateOnVirtualTimeline,
    coverAtSegmentLocal,
    coverForPreloadSegment,
  } = PL;

  function secondsToTc(seconds, fps) {
    return PM.secondsToTc(seconds, fps, tcFormat);
  }

  function segmentLocalTc(localSec, part) {
    return PM.segmentLocalTc(localSec, part, tcFormat);
  }

  function segmentDurationTc(part) {
    return PM.segmentDurationTc(part, tcFormat);
  }

  function applyLocalPlayhead(partId, localSec, db) {
    return PH.applyLocalPlayhead(partId, localSec, db || snap());
  }

  function globalPlayheadSec(db) {
    return PH.globalPlayheadSec(db);
  }

  function setGlobalPlayheadSec(db, sec) {
    PH.setGlobalPlayheadSec(db, sec);
  }

  function playheadModelForWindow(db, win) {
    return PH.playheadModelForWindow(db, win, tcFormat);
  }

  function applyLocalPlayheadSegment(segment, localSec) {
    return PH.applyLocalPlayheadSegment(segment, localSec);
  }

  function applyVirtualPlayhead(playlist, globalSec) {
    return PH.applyVirtualPlayhead(playlist, globalSec, locateOnVirtualTimeline);
  }

  function segmentForPart(ctx, db, partId) {
    return PL.segmentForPart(db, ctx, runtime, partId);
  }

  function setPlayhead(partId, ratio, db) {
    PH.setPlayhead(partId, ratio, db || snap());
  }

  function setPlayheadLocalSec(partId, localSec, db) {
    PH.setPlayheadLocalSec(partId, localSec, db || snap());
  }

  function seekPreviewPlayer(ctx, part, localSec) {
    if (!part) return;
    const segment = segmentForPart(ctx, snap(), part.part_id);
    if (isOffPart(part)) {
      if (ctx && segment) {
        syncOffSegmentPlayback(
          ctx,
          segment,
          localSec,
          runtime.playing && !runtime.paused,
          runtime.playToken,
          { seekMedia: true }
        );
      }
      return;
    }
    const player = storyPlayer();
    if (!player || !part?.clip_id) return;
    const sourceSec = sourceSecFromLocal(part, localSec);
    const end = partOutSec(part);
    try {
      player.currentTime = Math.max(partInSec(part), Math.min(end, sourceSec));
    } catch (_) {}
  }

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
        if (runtime.playing) renderTimelinePlayheads(ctx, db);
        else {
          renderAll(ctx);
          persistPartSelect(ctx, part.part_id);
        }
        return true;
      }
      cursor += span;
    }
    renderAll(ctx);
    return false;
  }

  function selectedPlayablePart(db) {
    const target = partForPlayback(db);
    return target.part;
  }

  function partForPlayback(db) {
    const parts = Array.isArray(db?.parts) ? db.parts : [];
    if (!parts.length) return { part: null, ratio: 0 };
    const global = globalPlayheadSec(db);
    let cursor = 0;
    for (const part of parts) {
      const span = partSpan(part);
      if (global >= cursor - 0.001 && global <= cursor + span + 0.001) {
        return {
          part,
          ratio: span > 0 ? Math.max(0, Math.min(1, (global - cursor) / span)) : 0,
        };
      }
      cursor += span;
    }
    const selectedId = String(db.selected_part_id || '').trim();
    const selected = parts.find((part) => part.part_id === selectedId) || parts[0];
    return {
      part: selected,
      ratio: Number(runtime.playheadByPart[selected.part_id] || 0),
    };
  }

  function storyOffBlank() {
    return q('[data-qnc-ref="play-off-blank"]');
  }

  function setPreviewVideoMode(mode) {
    const player = storyPlayer();
    const blank = storyOffBlank();
    if (mode === 'off') {
      if (player) {
        player.pause();
        player.classList.add('story-play-video-hidden');
      }
      if (blank) blank.hidden = false;
      return;
    }
    if (player) player.classList.remove('story-play-video-hidden');
    if (blank) blank.hidden = true;
  }

  function finishStoryPlayback(ctx, part) {
    if (part?.part_id) {
      const seg = runtime.playlist?.find((item) => item.part_id === part.part_id);
      if (seg) applyLocalPlayheadSegment(seg, seg.span);
      else setPlayhead(part.part_id, 1, snap());
    }
    clearPlayTimer();
    storyPlayer()?.pause();
    runtime.playing = false;
    runtime.paused = false;
    runtime.playPartId = '';
    runtime.playMode = '';
    runtime.playlist = null;
    ctx.setStatus('Story play: kraj timelinea.', 'muted');
    renderAll(ctx);
  }

  async function prepareStoryVideo(ctx, part, token, projectId) {
    const player = storyPlayer();
    if (!player || !part?.clip_id) return false;
    const pid = String(projectId || snap().project_id || ctx.projectId || '').trim();
    const clipKey = String(part.part_id || '') + '|' + String(part.clip_id || '');
    if (runtime.storyVideoKey === clipKey && player.readyState >= 1 && !player.error) return true;
    runtime.storyVideoKey = clipKey;
    player.dataset.clipId = part.clip_id || '';
    const url = mediaUrl(part.clip_id, pid);
    player.src = url;
    console.log('[Story] video load →', url);
    try {
      player.load();
    } catch (_) {}
    const ready = await waitPlayerReady(player, token);
    if (ready) {
      console.log('[Story] video spreman, readyState=' + player.readyState + ', duration=' + player.duration);
    } else if (token === runtime.playToken) {
      const code = player.error?.code;
      const msg = 'Story play: medij nije učitan' + (code ? ' (error ' + code + ')' : '') + ' — provjeri Media pool.';
      console.warn('[Story] ' + msg, { url, clip_id: part.clip_id, pid, readyState: player.readyState, error: player.error });
      ctx.setStatus(msg, 'err');
    }
    return ready;
  }

  function persistPartSelect(ctx, partId) {
    if (runtime.playing) return;
    const id = String(partId || '').trim();
    if (!id) return;
    const db = snap();
    if (id !== String(db.selected_part_id || '').trim()) {
      void runMutation(ctx, 'story.part.select', { part_id: id });
    }
  }

  function reportStoryPlayError(ctx, label, error, player) {
    const detail = error?.message || error?.name || 'browser je odbio play';
    console.warn('[Story] ' + label + ':', detail, {
      src: player?.src || '',
      readyState: player?.readyState,
      networkState: player?.networkState,
      error: player?.error,
    });
    ctx?.setStatus?.('Story play: ' + detail, 'err');
  }

  async function startPreparedStoryMedia(ctx, part, localSec, hidden) {
    const player = storyPlayer();
    if (!player || !part?.clip_id) return false;
    const sought = await seekStoryVideo(part, localSec);
    if (!sought || player.error) {
      reportStoryPlayError(ctx, 'seek nije uspio', player.error, player);
      return false;
    }
    player.classList.toggle('story-play-video-hidden', !!hidden);
    try {
      const playResult = player.play();
      if (playResult?.then) await playResult;
      return !player.paused;
    } catch (error) {
      reportStoryPlayError(ctx, 'player.play() odbijen', error, player);
      return false;
    }
  }

  function syncStoryVideo(ctx, part, localSec, shouldPlay, seek) {
    const player = storyPlayer();
    if (!player || !part?.clip_id || isOffPart(part)) return;
    const end = partOutSec(part);
    try {
      const t = Math.max(partInSec(part), Math.min(end, sourceSecFromLocal(part, localSec)));
      if (seek !== false && Math.abs(Number(player.currentTime || 0) - t) > 0.04) {
        player.currentTime = t;
      }
      player.classList.remove('story-play-video-hidden');
      if (shouldPlay && player.paused) player.play().catch((e) => reportStoryPlayError(ctx, 'player.play() odbijen', e, player));
      if (!shouldPlay && !player.paused) player.pause();
    } catch (_) {}
  }

  function syncOffSegmentAudio(ctx, part, localSec, shouldPlay, seek) {
    const player = storyPlayer();
    if (!player || !part?.clip_id) return;
    player.classList.add('story-play-video-hidden');
    const end = partOutSec(part);
    try {
      const t = Math.max(partInSec(part), Math.min(end, sourceSecFromLocal(part, localSec)));
      if (seek !== false && Math.abs(Number(player.currentTime || 0) - t) > 0.04) {
        player.currentTime = t;
      }
      if (shouldPlay && player.paused) player.play().catch((e) => reportStoryPlayError(ctx, 'Off audio play odbijen', e, player));
      else if (!shouldPlay && !player.paused) player.pause();
    } catch (_) {}
  }

  function syncOffSegmentPlayback(ctx, segment, localSec, shouldPlay, token, opts) {
    if (!segment?.part || !isOffPart(segment.part)) return;
    const part = segment.part;
    const seekMedia = opts?.seekMedia !== false;
    const blank = storyOffBlank();
    const activeCover = coverAtSegmentLocal(segment, localSec);

    syncCoverPlayback(ctx, segment, token, localSec, { seek: seekMedia });

    if (activeCover?.clip_id) {
      if (blank) blank.hidden = true;
    } else {
      if (seekMedia) stopCoverPlayback(false);
      if (blank) blank.hidden = false;
    }

    if (part.clip_id) {
      const player = storyPlayer();
      const clipKey = String(part.part_id || '') + '|' + String(part.clip_id || '');
      if (player && runtime.storyVideoKey !== clipKey) {
        void prepareStoryVideo(ctx, part, token, segment.project_id).then((ok) => {
          if (ok && token === runtime.playToken) syncOffSegmentAudio(ctx, part, localSec, shouldPlay, true);
        });
      } else {
        syncOffSegmentAudio(ctx, part, localSec, shouldPlay, seekMedia);
      }
    } else if (!activeCover?.clip_id && seekMedia) {
      storyPlayer()?.pause();
    }
  }

  function onStoryPartBoundary(ctx, segment, token) {
    const part = segment?.part;
    if (!part) return;
    runtime.playCoverId = '';
    runtime.playPartId = part.part_id;
    runtime.playMode = isOffPart(part) ? 'off' : 'video';
    runtime.previewLabel =
      'Story play · ' + (isOffPart(part) ? 'Off' : part.clip_id || '') + ' · ' + (part.duration_label || '');
    if (isOffPart(part)) {
      return;
    }
    if (!part.clip_id) {
      setPreviewVideoMode('off');
      return;
    }
    setPreviewVideoMode('video');
  }

  function openPreviewForPlay() {
    runtime.previewOpen = true;
    const panel = q('[data-qnc-panel="story-preview-overlay"]');
    if (panel) panel.hidden = false;
    const labelEl = panel?.querySelector?.('[data-qnc-slot="preview-label"]');
    if (labelEl) labelEl.textContent = runtime.previewLabel || '—';
  }

  function ensurePlaybackReady(ctx) {
    ensureMounted();
    const preview = q('[data-qnc-panel="story-preview-overlay"]');
    if (preview && comp('story-preview-overlay')?.mount) {
      comp('story-preview-overlay').mount(preview, PLUGIN_CTX);
    }
    return !!storyPlayer();
  }

  async function syncSegmentMedia(ctx, segment, localSec, token, opts) {
    const part = segment?.part;
    if (!part || token !== runtime.playToken || !runtime.playing) return true;
    const shouldPlay = opts?.play !== false && !runtime.paused;
    const seek = opts?.seek !== false;
    if (isOffPart(part)) {
      syncCoverPlayback(ctx, segment, token, localSec, { seek });
      if (!part.clip_id) return true;
      const clipKey = String(part.part_id || '') + '|' + String(part.clip_id || '');
      if (runtime.storyVideoKey !== clipKey) {
        const ok = await prepareStoryVideo(ctx, part, token, segment.project_id);
        if (!ok || token !== runtime.playToken) return false;
      }
      if (shouldPlay) return startPreparedStoryMedia(ctx, part, localSec, true);
      syncOffSegmentAudio(ctx, part, localSec, false, seek);
      return true;
    }
    if (!part.clip_id) return true;
    const clipKey = String(part.part_id || '') + '|' + String(part.clip_id || '');
    if (runtime.storyVideoKey !== clipKey) {
      const ok = await prepareStoryVideo(ctx, part, token, segment.project_id);
      if (!ok || token !== runtime.playToken) return false;
    }
    if (shouldPlay && seek) return startPreparedStoryMedia(ctx, part, localSec, false);
    syncStoryVideo(ctx, part, localSec, shouldPlay, seek);
    return true;
  }

  async function startPlayback(ctx) {
    if (!ensurePlaybackReady(ctx)) {
      ctx.setStatus('Story play: preview player nije u DOM-u.', 'err');
      return;
    }
    const db = snap();
    if (!Array.isArray(db.parts) || !db.parts.length) {
      ctx.setStatus('Story: nema segmenta za play.', 'err');
      return;
    }
    await playStoryTimeline(ctx, db, globalPlayheadSec(db));
  }

  /** Play = virtual timeline: wall-clock vodi playhead, video/cover samo prate poziciju. */
  async function playStoryTimeline(ctx, db, startGlobalSec) {
    const playlist = buildStoryPlayPlaylist(db, ctx);
    if (!playlist.length) {
      ctx.setStatus('Story: nema segmenta za play.', 'err');
      return;
    }
    runtime.playlist = playlist;

    const duration = playlistDuration(playlist);
    let virtualSec = Math.max(0, Math.min(duration, Number(startGlobalSec) || 0));
    if (duration > 0 && virtualSec >= duration - 1 / 25) {
      virtualSec = 0;
    }

    let located = locateOnVirtualTimeline(playlist, virtualSec);
    let { segment, part, localSec } = located;

    runtime.playing = true;
    runtime.paused = false;
    const token = (runtime.playToken += 1);
    clearPlayTimer();
    onStoryPartBoundary(ctx, segment, token);
    openPreviewForPlay();
    applyVirtualPlayhead(playlist, virtualSec);
    updatePlaybackChrome(ctx, db);

    const mediaReady = await syncSegmentMedia(ctx, segment, localSec, token, { play: true, seek: true });
    if (token !== runtime.playToken || !runtime.playing) return;
    if (mediaReady === false) {
      stopPlayback(ctx, false);
      return;
    }

    let lastTs = null;
    let lastCoverId = '';
    let lastSyncPartId = String(part.part_id || '');
    let lastRenderedFrame = -1;

    const tick = (ts) => {
      if (token !== runtime.playToken || !runtime.playing) return;

      if (!runtime.paused) {
        if (lastTs == null) lastTs = ts;
        virtualSec += (ts - lastTs) / 1000;
        lastTs = ts;

        if (virtualSec >= duration - 0.001) {
          applyVirtualPlayhead(playlist, duration);
          renderTimelinePlayheads(ctx, snap());
          finishStoryPlayback(ctx, part);
          return;
        }

        located = locateOnVirtualTimeline(playlist, virtualSec);
        segment = located.segment;
        part = located.part;
        localSec = located.localSec;

        const partId = String(part.part_id || '');
        if (partId !== lastSyncPartId) {
          lastSyncPartId = partId;
          lastCoverId = '';
          onStoryPartBoundary(ctx, segment, token);
          void syncSegmentMedia(ctx, segment, localSec, token, { play: true, seek: true });
        } else if (isOffPart(part)) {
          syncOffSegmentPlayback(ctx, segment, localSec, true, token, { seekMedia: false });
        } else if (part.clip_id) {
          syncStoryVideo(ctx, part, localSec, true, false);
        }

        applyVirtualPlayhead(playlist, virtualSec);
        const uiFps = Math.max(1, Number(part.fps) || 25);
        const renderedFrame = Math.floor(virtualSec * uiFps + 0.0001);
        if (renderedFrame !== lastRenderedFrame) {
          lastRenderedFrame = renderedFrame;
          renderTimelinePlayheads(ctx, snap(), { onlyPartId: partId });
        }

        const cover = coverAtSegmentLocal(segment, localSec);
        const coverId = String(cover?.cover_id || '');
        if (isOffPart(part)) {
          const blank = storyOffBlank();
          if (cover?.clip_id) {
            if (blank) blank.hidden = true;
          } else if (blank) {
            blank.hidden = false;
          }
        }
        if (isOffPart(part) || part.clip_id) {
          if (coverId !== lastCoverId) {
            lastCoverId = coverId;
            syncCoverPlayback(ctx, segment, token, localSec, { seek: true });
          } else if (coverId) {
            syncCoverPlayback(ctx, segment, token, localSec, { seek: false });
          } else {
            stopCoverPlayback(false);
          }
        }
      } else {
        lastTs = ts;
      }

      runtime.playTimer = requestAnimationFrame(tick);
    };
    runtime.playTimer = requestAnimationFrame(tick);
    ctx.setStatus('Story play · Space pauza/nastavak', 'ok');
  }


  function resolveStartRatio(part, requestedRatio) {
    const span = partSpan(part);
    let ratio =
      requestedRatio == null ? Number(runtime.playheadByPart[part.part_id] || 0) : Number(requestedRatio);
    if (!Number.isFinite(ratio) || ratio >= 0.999) ratio = 0;
    return { ratio: Math.max(0, Math.min(1, ratio)), span: Math.max(0.05, span) };
  }

  function segmentPlaybackAtEnd(part, localSec) {
    const span = partSpan(part);
    const fps = partFps(part);
    return Number(localSec) >= span - 0.5 / fps - 0.001;
  }

  function nextStoryPart(db, partId) {
    const parts = Array.isArray(db.parts) ? db.parts : [];
    const index = parts.findIndex((part) => part.part_id === partId);
    return index >= 0 ? parts[index + 1] || null : null;
  }

  function storyPlayer() {
    return q('[data-qnc-ref="overlay-player"]');
  }

  function storyCoverPlayer() {
    return q('[data-qnc-ref="cover-player"]');
  }

  function coverAtTimelineSecond(db, timelineSec) {
    const t = Number(timelineSec || 0);
    return (db.covers || []).find((cover) => {
      const start = Number(cover.timeline_start_sec || 0);
      const end = Number(cover.timeline_end_sec || 0);
      return t >= start && t < end;
    }) || null;
  }

  function coverForPreload(db, timelineSec, leadSec) {
    const active = coverAtTimelineSecond(db, timelineSec);
    if (active) return active;
    const t = Number(timelineSec || 0);
    const lead = Math.max(0, Number(leadSec || 0));
    return (db.covers || [])
      .filter((cover) => {
        const start = Number(cover.timeline_start_sec || 0);
        return start > t && start <= t + lead;
      })
      .sort((a, b) => Number(a.timeline_start_sec || 0) - Number(b.timeline_start_sec || 0))[0] || null;
  }

  function stopCoverPlayback(clearSource) {
    const coverPlayer = storyCoverPlayer();
    if (!coverPlayer) return;
    coverPlayer.pause();
    coverPlayer.hidden = true;
    if (clearSource) {
      coverPlayer.removeAttribute('src');
      coverPlayer.dataset.coverId = '';
      coverPlayer.dataset.coverSourceKey = '';
      try {
        coverPlayer.load();
      } catch (_) {}
    }
  }

  function syncCoverPlayback(ctx, segment, token, localSec, opts) {
    const coverPlayer = storyCoverPlayer();
    if (!coverPlayer || !segment?.part) return;
    const part = segment.part;
    const allowSeek = opts?.seek !== false;
    const resolvedLocal = Math.max(0, Number(localSec) || 0);
    const activeCover = coverAtSegmentLocal(segment, resolvedLocal);
    const cover = activeCover || coverForPreloadSegment(segment, resolvedLocal, 0.75);
    if (!cover?.clip_id) {
      stopCoverPlayback(false);
      return;
    }
    const coverId = String(cover.cover_id || '');
    const coverSourceKey = [
      coverId,
      String(cover.clip_id || ''),
      String(cover.virtual_shot_id || ''),
      String(cover.in_seconds ?? ''),
    ].join('|');
    const sourceStart = Math.max(0, Number(cover.in_seconds) || 0);
    const activate = () => {
      if (token !== runtime.playToken || !runtime.playing) return;
      if (coverPlayer.readyState < 1) return;
      const liveLocal = Math.max(0, Number(localSec) || resolvedLocal);
      const currentActive = coverAtSegmentLocal(segment, liveLocal);
      const isActive = String(currentActive?.cover_id || '') === coverId;
      const liveTargetSec = sourceStart + Math.max(0, liveLocal - cover.local_start);
      const desiredSec = isActive ? liveTargetSec : sourceStart;
      const tolerance = Math.max(0.15, 2 / (cover.fps || 25));
      if (allowSeek && Math.abs(Number(coverPlayer.currentTime || 0) - desiredSec) > tolerance) {
        coverPlayer.currentTime = desiredSec;
      }
      coverPlayer.hidden = !isActive;
      if (isActive && !runtime.paused && coverPlayer.paused) {
        coverPlayer.play().catch((e) => ctx.setStatus('Story pokrivanje: ' + (e?.message || e), 'err'));
      } else if (!isActive && !coverPlayer.paused) {
        coverPlayer.pause();
      }
    };
    if (coverPlayer.dataset.coverSourceKey !== coverSourceKey) {
      coverPlayer.pause();
      coverPlayer.hidden = true;
      coverPlayer.dataset.coverId = coverId;
      coverPlayer.dataset.coverSourceKey = coverSourceKey;
      coverPlayer.src = mediaUrl(cover.clip_id, segment.project_id);
      try {
        coverPlayer.load();
      } catch (_) {}
      waitPlayerReady(coverPlayer, token).then((ready) => {
        if (ready) activate();
      });
      return;
    }
    activate();
  }

  function clearPlayTimer() {
    if (runtime.playTimer) {
      cancelAnimationFrame(runtime.playTimer);
      clearInterval(runtime.playTimer);
      runtime.playTimer = null;
    }
  }

  function syncPlaybackPosition(ctx, part, player) {
    if (!part || !player) return;
    const localSec = localSecFromSource(part, Number(player.currentTime || 0));
    const ratio = applyLocalPlayhead(part.part_id, localSec, snap());
    updatePlaybackUi(ctx, part, ratio);
  }

  function stopPlayback(ctx, keepOverlay) {
    runtime.playToken += 1;
    runtime.playing = false;
    runtime.paused = false;
    runtime.playPartId = '';
    runtime.playMode = '';
    runtime.storyVideoKey = '';
    runtime.playlist = null;
    clearPlayTimer();
    const player = storyPlayer();
    if (player) {
      player.pause();
      player.removeAttribute('src');
      player.classList.remove('story-play-video-hidden');
      try {
        player.load();
      } catch (_) {}
    }
    const blank = storyOffBlank();
    if (blank) blank.hidden = true;
    stopCoverPlayback(true);
    if (!keepOverlay) {
      runtime.previewOpen = false;
      void renderAll(ctx);
    } else {
      updatePlaybackChrome(ctx, snap());
    }
  }

  function waitPlayerReady(player, token) {
    if (!player) return Promise.resolve(false);
    if (player.readyState >= 1) return Promise.resolve(true);
    return new Promise((resolve) => {
      const done = (ok) => {
        player.removeEventListener('loadedmetadata', onReady);
        player.removeEventListener('loadeddata', onReady);
        player.removeEventListener('canplay', onReady);
        player.removeEventListener('error', onError);
        clearTimeout(timer);
        resolve(ok && token === runtime.playToken);
      };
      const onReady = () => done(true);
      const onError = () => done(false);
      const timer = setTimeout(() => done(player.readyState >= 1), 2500);
      player.addEventListener('loadedmetadata', onReady, { once: true });
      player.addEventListener('loadeddata', onReady, { once: true });
      player.addEventListener('canplay', onReady, { once: true });
      player.addEventListener('error', onError, { once: true });
    });
  }

  async function togglePlayback(ctx) {
    const player = storyPlayer();
    if (runtime.playing) {
      if (runtime.paused) {
        runtime.paused = false;
        const db = snap();
        const part = db.parts?.find?.((item) => item.part_id === runtime.playPartId);
        if (part && isOffPart(part)) {
          const segment = segmentForPart(ctx, db, part.part_id);
          const win = partTimelineWindow(db, part.part_id);
          const localSec = win ? (runtime.playheadByPart[part.part_id] || 0) * win.span : 0;
          if (segment) {
            syncOffSegmentPlayback(ctx, segment, localSec, true, runtime.playToken, { seekMedia: true });
          }
        } else if (part && !isOffPart(part) && part.clip_id) {
          const localSec = (runtime.playheadByPart[part.part_id] || 0) * partSpan(part);
          await seekStoryVideo(part, localSec);
          syncStoryVideo(ctx, part, localSec, true, false);
          const coverPlayer = storyCoverPlayer();
          if (coverPlayer && !coverPlayer.hidden) {
            await coverPlayer.play().catch((e) => ctx.setStatus('Story pokrivanje: ' + (e?.message || e), 'err'));
          }
        }
        if (part) updatePlaybackUi(ctx, part, runtime.playheadByPart[part.part_id] || 0);
        else updatePlaybackChrome(ctx, db);
        ctx.setStatus('Story play · Space pauza/nastavak', 'ok');
        return;
      }
      runtime.paused = true;
      player?.pause();
      storyCoverPlayer()?.pause();
      ctx.setStatus('Story pauza · Space nastavak', 'muted');
      updatePlaybackChrome(ctx, snap());
      return;
    }
    await startPlayback(ctx);
  }

  function actionShortcutLabel(scopeId, actionId) {
    const scope = String(scopeId || 'storyboard').trim() || 'storyboard';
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

  function storyShortcutLabels(scopeId) {
    const scope = String(scopeId || 'storyboard').trim() || 'storyboard';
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

  function storyModel(ctx, state) {
    const db = state || snap();
    const virtualShots = Array.isArray(db.virtual_shots) ? db.virtual_shots : Array.of();
    const shortcuts = storyShortcutLabels('storyboard');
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
    return storyFilmstripFrames(db, source, slots);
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

  function partSegmentIo(part, shortcutLabels) {
    const labels = shortcutLabels || storyShortcutLabels('storyboard');
    const inTcLocal = '00:00:00:00';
    const outTcLocal = segmentDurationTc(part);
    const inKey = String(labels.in || actionShortcutLabel('storyboard', 'mark_in'));
    const outKey = String(labels.out || actionShortcutLabel('storyboard', 'mark_out'));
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
        },
        {
          id: (part.part_id || 'part') + ':out',
          kind: 'out',
          left_pct: 100,
          label: outKey,
          key: outKey,
          tc: outTcLocal,
        },
      ],
    };
  }

  function localMarkers(db, win) {
    const part = win.part;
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
        };
      })
      .filter(Boolean);
  }

  function partTimelineModel(ctx, db, part, partIndex) {
    const parts = Array.isArray(db.parts) ? db.parts : [];
    const selectedId = String(db.selected_part_id || '').trim();
    const shortcuts = storyShortcutLabels('storyboard');
    const markerShortcut = db.marker_shortcut_label || shortcuts.marker;
    const inShortcut = db.in_shortcut_label || shortcuts.in;
    const outShortcut = db.out_shortcut_label || shortcuts.out;
    if (!part) {
      return {
        part_id: '',
        mode: 'story-segment',
        labels: {
          empty: 'Nema story segmenta',
          marker_shortcut: markerShortcut,
          in_shortcut: inShortcut,
          out_shortcut: outShortcut,
        },
        tracks: { 'audio-1': 'off', video: 'on-visible', 'audio-2': 'off' },
      };
    }
    const win = timelineWindows(parts).find((item) => item.part.part_id === part.part_id) || { part, start: 0, end: partSpan(part), span: partSpan(part) };
    const covers = localCovers(ctx, db, win);
    const isStatement = String(part.kind || 'tonovi') === 'tonovi';
    const isOff = isOffPart(part);
    const playhead = playheadModelForWindow(db, win);
    const markers = localMarkers(db, win);
    const span = win.span;
    const fps = partFps(part);
    const io = partSegmentIo(part, { marker: markerShortcut, in: inShortcut, out: outShortcut });
    const markerPins = markers.map((marker) => ({
      id: marker.marker_id,
      kind: 'marker',
      left_pct: marker.left_pct,
      label: marker.tc,
      tc: marker.tc,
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
      mode: 'story-segment',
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
        ? storyPartFrames(ctx, db, part, 12)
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
        empty: part.clip_id || part.title || 'Story segment',
        audio_1: 'A1 - Kostur',
        audio_2: 'A2 - Pokrivanje',
        marker_shortcut: markerShortcut,
        in_shortcut: inShortcut,
        out_shortcut: outShortcut,
      },
    };
  }

  function storyPartFrames(ctx, db, part, slots) {
    if (String(part?.kind || '') === 'offovi') return [];
    return sourceFrames(db, part, slots);
  }

  function virtualTimelineModel(ctx, db) {
    const parts = Array.isArray(db.parts) ? db.parts : [];
    const windows = timelineWindows(parts);
    const duration = windows.length ? windows[windows.length - 1].end : 0;
    if (!parts.length || duration <= 0) return null;
    const selectedId = String(db.selected_part_id || '').trim();
    const globalRatio = duration > 0 ? globalPlayheadSec(db) / duration : 0;
    const markerShortcut = db.marker_shortcut_label || storyShortcutLabels('storyboard').marker;
    const shortcuts = storyShortcutLabels('storyboard');
    const inShortcut = db.in_shortcut_label || shortcuts.in;
    const outShortcut = db.out_shortcut_label || shortcuts.out;
    return {
      part_id: '__story_virtual__',
      project_id: db.project_id || ctx.projectId || '',
      mode: 'virtual',
      type: 'story',
      focused: true,
      playing: runtime.playing && !runtime.paused,
      duration_sec: duration,
      fps: 25,
      playhead_ratio: globalRatio,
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
            ? storyPartFrames(ctx, db, win.part, 24)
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
        empty: 'Virtualni story timeline',
        audio_1: 'A1 - Kostur',
        audio_2: 'A2 - Pokrivanje',
        marker_shortcut: markerShortcut,
        in_shortcut: inShortcut,
        out_shortcut: outShortcut,
      },
    };
  }


  function updatePlaybackUi(ctx, part, ratio) {
    const db = snap();
    if (part?.part_id && Number.isFinite(ratio)) {
      setPlayhead(part.part_id, ratio, db);
    }
    updatePlaybackChrome(ctx, db);
  }

  function updatePlaybackChrome(ctx, db) {
    ensureMounted();
    const state = db || snap();
    const model = storyModel(ctx, state);
    comp('story-toolbar')?.update?.(q('[data-qnc-panel="story-toolbar"]'), model, PLUGIN_CTX);
    comp('story-preview-overlay')?.update?.(q('[data-qnc-panel="story-preview-overlay"]'), model, PLUGIN_CTX);
    renderTimelinePlayheads(ctx, state);
  }

  function waitVideoAt(player, targetSec, timeoutMs) {
    if (!player) return Promise.resolve(false);
    const target = Number(targetSec) || 0;
    if (Math.abs(Number(player.currentTime || 0) - target) < 0.04) return Promise.resolve(true);
    return new Promise((resolve) => {
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        player.removeEventListener('seeked', onSeeked);
        clearTimeout(timer);
        resolve(ok);
      };
      const onSeeked = () => finish(true);
      const timer = setTimeout(
        () => finish(Math.abs(Number(player.currentTime || 0) - target) < 0.25),
        timeoutMs || 600
      );
      player.addEventListener('seeked', onSeeked, { once: true });
    });
  }

  async function seekStoryVideo(part, localSec) {
    const player = storyPlayer();
    if (!player || !part?.clip_id) return false;
    const target = Math.max(partInSec(part), Math.min(partOutSec(part), sourceSecFromLocal(part, localSec)));
    try {
      player.pause();
      player.currentTime = target;
    } catch (_) {
      return false;
    }
    return waitVideoAt(player, target);
  }

  function renderTimelinePlayheads(ctx, db, opts) {
    const roots = storyRoots();
    const parts = Array.isArray(db.parts) ? db.parts : [];
    const onlyPartId = String(opts?.onlyPartId || '').trim();

    /* Wrap timeline — delegira DOM update na komponentu */
    if (roots.wrapTimeline) {
      const byPart = {};
      const isPlaying = runtime.playing && !runtime.paused;
      parts.forEach((part) => {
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
      comp('story-wrap-timeline')?.updatePlayheadOverlay?.(
        roots.wrapTimeline,
        { byPart, onlyPartId },
        PLUGIN_CTX
      );
    }

    /* Virtual timeline — direktan update jer nije u wrap timelineu */
    if (roots.virtualTimelineCol) {
      const virtualTimeline = roots.virtualTimelineCol.querySelector('[data-qnc-panel="main-timeline"]');
      if (virtualTimeline) {
        const duration = storyDuration(db);
        comp('main-timeline')?.updatePlayheadOverlay?.(virtualTimeline, {
          playhead_ratio: duration > 0 ? globalPlayheadSec(db) / duration : 0,
          show_playhead: duration > 0,
        }, PLUGIN_CTX);
      }
    }
  }

  function wrapTimelineModel(ctx, db) {
    const parts = Array.isArray(db.parts) ? db.parts : [];
    const shortcuts = storyShortcutLabels('storyboard');
    return {
      segments: parts.map((part, index) => partTimelineModel(ctx, db, part, index)),
    };
  }

  function renderSegmentPanels(ctx, db) {
    const wrapRoot = storyRoots().wrapTimeline;
    if (!wrapRoot) return;
    const swt = comp('story-wrap-timeline');
    if (!swt) { QNC.log('[Story] story-wrap-timeline nije registriran', 'err'); return; }
    swt.mount?.(wrapRoot, PLUGIN_CTX);
    swt.update?.(wrapRoot, wrapTimelineModel(ctx, db), PLUGIN_CTX);
  }

  function renderVirtualTimeline(ctx, model) {
    const col = storyRoots().virtualTimelineCol;
    if (!col) return;
    const timelineModel = virtualTimelineModel(ctx, model);
    if (!timelineModel) {
      col.replaceChildren();
      col.removeAttribute('data-timeline-structure-v');
      return;
    }
    const mainTimeline = comp('main-timeline');
    if (!mainTimeline) return;
    if (!col.isConnected) return;
    mainTimeline.mount?.(col, PLUGIN_CTX);
    mainTimeline.update?.(col, virtualTimelineModel(ctx, snap()) || timelineModel, PLUGIN_CTX);
    col.dataset.timelineStructureV = TIMELINE_STRUCTURE_V;
  }

  async function loadFilmstripForClip(ctx, state, clipId) {
    try {
      const res = await QNC.api(
        'GET',
        '/api/media-pool/filmstrip?clip_id=' + encodeURIComponent(clipId) +
          '&project_id=' + encodeURIComponent(ctx.projectId)
      );
      const frames = Array.isArray(res?.frames) ? res.frames : [];
      state.filmstrip_clips[clipId] = {
        filmstrip_status: frames.length ? 'ready' : 'missing',
        filmstrip_frames: frames,
      };
    } catch (_) {}
  }

  function collectClipIds(state) {
    const ids = new Set();
    (state.parts || []).forEach((p) => { if (p.clip_id) ids.add(p.clip_id); });
    (state.covers || []).forEach((c) => { if (c.clip_id) ids.add(c.clip_id); });
    return [...ids];
  }

  async function readStoryState(ctx) {
    if (!hasProject(ctx)) {
      runtime.state = {};
      return runtime.state;
    }
    const state = await ctx.api.get('/state', { project_id: ctx.projectId });
    state.filmstrip_clips = state.filmstrip_clips || {};
    const missing = collectClipIds(state).filter(
      (id) => !state.filmstrip_clips[id]?.filmstrip_frames?.length
    );
    if (missing.length) {
      await Promise.all(missing.map((id) => loadFilmstripForClip(ctx, state, id)));
    }
    runtime.state = state;
    return runtime.state;
  }

  async function writeAndReload(ctx, actionId, body) {
    const next = await ctx.action(actionId, { project_id: ctx.projectId, ...(body || {}) });
    if (next && typeof next === 'object' && Array.isArray(next.parts)) {
      next.filmstrip_clips = next.filmstrip_clips || {};
      const missing = collectClipIds(next).filter(
        (id) => !next.filmstrip_clips[id]?.filmstrip_frames?.length
      );
      if (missing.length) {
        await Promise.all(missing.map((id) => loadFilmstripForClip(ctx, next, id)));
      }
      runtime.state = next;
      return runtime.state;
    }
    return readStoryState(ctx);
  }

  function mountComponents() {
    const roots = storyRoots();
    if (!roots.layout) {
      runtime.mounted = false;
      return false;
    }
    comp('story-tab-layout')?.mount?.(roots.layout, PLUGIN_CTX);
    comp('story-toolbar')?.mount?.(roots.toolbar, PLUGIN_CTX);
    comp('story-preview-overlay')?.mount?.(roots.preview, PLUGIN_CTX);
    comp('story-virtual-shots')?.mount?.(roots.shots, PLUGIN_CTX);
    runtime.mounted = storyComponentsMounted();
    if (!runtime.mounted) QNC.log('[Story] komponente nisu potpuno montirane', 'err');
    return runtime.mounted;
  }

  function ensureMounted() {
    if (!q('[data-qnc-panel="story-tab-layout"]')) {
      runtime.mounted = false;
      return false;
    }
    if (runtime.mounted && storyComponentsMounted()) return true;
    return mountComponents();
  }

  async function selectVirtualShot(ctx, shotId) {
    const id = String(shotId || '').trim();
    if (!id || !hasProject(ctx)) return;
    try {
      const db = await writeAndReload(ctx, 'story.shot.select', { virtual_shot_id: id });
      const selectedId = String(db?.selected_shot_id || '').trim();
      if (selectedId !== id) {
        throw new Error('baza nije potvrdila odabrani virtualni kadar');
      }
      const shotsPanel = q('[data-qnc-panel="story-virtual-shots"]');
      comp('story-virtual-shots')?.update?.(shotsPanel, storyModel(ctx, db), {
        ...PLUGIN_CTX,
        onSelect: (nextShotId) => selectVirtualShot(ctx, nextShotId),
      });
      ctx.setStatus('Odabran virtualni kadar: ' + id, 'ok');
    } catch (e) {
      ctx.setStatus('Odabir virtualnog kadra: ' + (e?.message || e), 'err');
    }
  }

  function bindVirtualShotPointer(ctx) {
    if (unbindVirtualShotPointer) return;
    const onPointerDown = (ev) => {
      if (QNC.getActiveTab?.() !== 'storyboard') return;
      const direct = ev.target?.closest?.(
        '#panel-storyboard [data-qnc-panel="story-virtual-shots"] .story-shot-card[data-shot-id]'
      );
      const card =
        direct ||
        document
          .elementsFromPoint(ev.clientX, ev.clientY)
          .map((node) => node.closest?.('.story-shot-card[data-shot-id]'))
          .find((node) => node?.closest?.('#panel-storyboard [data-qnc-panel="story-virtual-shots"]'));
      const shotId = String(card?.getAttribute?.('data-shot-id') || '').trim();
      if (!shotId) return;
      ev.preventDefault();
      void selectVirtualShot(ctx, shotId);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    unbindVirtualShotPointer = () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      unbindVirtualShotPointer = null;
    };
  }

  async function renderAll(ctx, state) {
    if (runtime.rendering) {
      runtime.renderPending = true;
      return;
    }
    runtime.rendering = true;
    try {
      await _renderAllInner(ctx, state);
      if (runtime.renderPending) {
        runtime.renderPending = false;
        await _renderAllInner(ctx, null);
      }
    } finally {
      runtime.rendering = false;
    }
  }

  async function _renderAllInner(ctx, state) {
    const fullyMounted = ensureMounted();
    if (!storyTimelinesReady()) {
      QNC.log('[Story] timeline slotovi nisu u DOM-u — preskacem render', 'err');
      return;
    }
    if (!fullyMounted) {
      QNC.log('[Story] djelomican mount (toolbar/preview/shots) — timeline render nastavlja', 'warn');
    }
    const db = state != null ? state : await readStoryState(ctx);
    const model = storyModel(ctx, db);
    const virtualShotsPanel = q('[data-qnc-panel="story-virtual-shots"]');
    comp('story-tab-layout')?.update?.(q('[data-qnc-panel="story-tab-layout"]'), model, PLUGIN_CTX);
    comp('story-toolbar')?.update?.(q('[data-qnc-panel="story-toolbar"]'), model, PLUGIN_CTX);
    comp('story-preview-overlay')?.update?.(q('[data-qnc-panel="story-preview-overlay"]'), model, PLUGIN_CTX);
    await Promise.all([renderSegmentPanels(ctx, db), renderVirtualTimeline(ctx, model)]);
    if (virtualShotsPanel) {
      comp('story-virtual-shots')?.update?.(virtualShotsPanel, model, {
        ...PLUGIN_CTX,
        onSelect: (shotId) => selectVirtualShot(ctx, shotId),
      });
    } else if (model.virtual_shots.length) {
      QNC.log('[Story] story-virtual-shots panel nije pronadjen za ' + model.virtual_shots.length + ' kadrova', 'err');
    }
  }

  async function runMutation(ctx, actionId, body) {
    if (!hasProject(ctx)) {
      ctx.setStatus('Story: prvo otvori projekt.', 'err');
      return;
    }
    if (runtime.playing && actionId === 'story.part.select') return;
    if (runtime.busy) return;
    runtime.busy = true;
    try {
      const db = await writeAndReload(ctx, actionId, body);
      await renderAll(ctx, db);
    } catch (e) {
      ctx.setStatus('Story: ' + e.message, 'err');
      await renderAll(ctx);
    } finally {
      runtime.busy = false;
    }
  }

  function markSegmentIo(ctx, edge) {
    const db = snap();
    const partId = String(db.selected_part_id || '').trim();
    if (!partId) {
      ctx.setStatus('Story: odaberi segment.', 'err');
      return;
    }
    const win = partTimelineWindow(db, partId);
    if (!win) {
      ctx.setStatus('Story: odaberi segment.', 'err');
      return;
    }
    const global = globalPlayheadSec(db);
    if (global < win.start - 0.001 || global > win.end + 0.001) {
      ctx.setStatus('Story: postavi playhead unutar odabranog segmenta.', 'err');
      return;
    }
    const localSec = global - win.start;
    const snapped = localSecFromFrame(snapLocalFrame(localSec, win.part), win.part);
    const actionId = edge === 'out' ? 'story.part.mark_out' : 'story.part.mark_in';
    return runMutation(ctx, actionId, { part_id: partId, local_sec: snapped });
  }

  async function addMarkerAtPlayhead(ctx) {
    const db = snap();
    const global = globalPlayheadSec(db);
    const hit = partAtGlobalSec(db, global);
    if (!hit?.part) {
      ctx.setStatus('Story: klikni na timeline da postaviš playhead.', 'err');
      return;
    }
    const snapped = localSecFromFrame(snapLocalFrame(hit.localSec, hit.part), hit.part);
    const timelineSec = hit.start + snapped;
    const globalTc = secondsToTc(timelineSec, 25);
    await runMutation(ctx, 'story.marker.create', {
      part_id: hit.part.part_id,
      local_sec: snapped,
      timeline_sec: timelineSec,
      label: globalTc,
    });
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
      ctx.setStatus('Story: odaberi odsječak ili postavi playhead u odsječak.', 'err');
      return;
    }
    if (!shotId) {
      ctx.setStatus('Story: odaberi virtualni kadar za overwrite.', 'err');
      return;
    }
    await runMutation(ctx, 'story.cover.create', {
      slot_id: slotId,
      virtual_shot_id: shotId,
    });
    ctx.setStatus('Story: overwrite videa i A2 spremljen.', 'ok');
  }

  async function deleteSelectedPart(ctx) {
    const db = snap();
    const partId = String(db.selected_part_id || '').trim();
    if (!partId) return;
    delete runtime.playheadByPart[partId];
    await runMutation(ctx, 'story.part.delete', { part_id: partId });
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
    await runMutation(ctx, 'story.part.select', { part_id: partId });
  }

  async function bindStoryShortcuts(ctx) {
    if (!QNC.keyboardShortcuts?.bind) {
      QNC.log('[Story] QNC.keyboardShortcuts nije ucitan — M/V marker shortcut ne radi', 'warn');
      return;
    }
    if (typeof QNC.keyboardShortcuts.load === 'function') {
      await QNC.keyboardShortcuts.load().catch(() => {});
    }
    if (typeof QNC.keyboardShortcuts.applyForActiveProject === 'function') {
      await QNC.keyboardShortcuts.applyForActiveProject().catch(() => {});
    }
    if (unbindStoryShortcuts) {
      unbindStoryShortcuts();
      unbindStoryShortcuts = null;
    }
    unbindStoryShortcuts = await QNC.keyboardShortcuts.bind(
      'storyboard',
      {
        add_marker: () => addMarkerAtPlayhead(ctx),
        add_marker_continue: () => addMarkerAtPlayhead(ctx),
        mark_in: () => markSegmentIo(ctx, 'in'),
        mark_out: () => markSegmentIo(ctx, 'out'),
        overwrite_cover: () => createCoverFromSelectedSlot(ctx),
        add_off_segment: () => runMutation(ctx, 'story.part.create', { kind: 'offovi' }),
        add_ton_segment: () => runMutation(ctx, 'story.part.create', { kind: 'tonovi' }),
        play_pause: () => togglePlayback(ctx),
        delete_part: () => deleteSelectedPart(ctx),
        step_prev_part: () => selectRelativePart(ctx, -1),
        step_next_part: () => selectRelativePart(ctx, 1),
        close_player: () => {
          stopPlayback(ctx, false);
        },
      },
      {
        isActive: () => QNC.getActiveTab && QNC.getActiveTab() === 'storyboard',
        ignoreInputIds: [],
      }
    );
  }

  const app = QNC.createPluginApp({
    pluginId: 'story',
    tabId: 'storyboard',
    apiNamespace: '/api/story',
    snapshots: [],
    snapshotLoaders: {},
    listens: ['project:changed', 'keyboard-shortcuts:changed'],
  });

  app.lifecycle({
    onInit(ctx) {
      mountComponents();
      bindVirtualShotPointer(ctx);

      ctx.onShell('project:changed', () => {
        runtime.playheadByPart = {};
        runtime.globalPlayheadSec = 0;
        runtime.storyVideoKey = '';
        stopPlayback(ctx, false);
        runtime.previewOpen = false;
        runtime.state = {};
      });

      ctx.onShell('keyboard-shortcuts:changed', async () => {
        await bindStoryShortcuts(ctx);
        await renderAll(ctx);
      });

      ctx.on('story.refresh', async () => {
        if (!hasProject(ctx)) return;
        try {
          const state = await readStoryState(ctx);
          await renderAll(ctx, state);
        } catch (e) {
          ctx.setStatus('Story: ' + e.message, 'err');
        }
      });

      ctx.on('story.part.create', async (ev) => {
        const kind = String(ev.payload?.kind || 'tonovi').trim();
        await runMutation(ctx, 'story.part.create', { kind });
      });

      ctx.on('story.part.delete', async (ev) => {
        const db = snap();
        const partId = String(ev.payload?.part_id || db.selected_part_id || '').trim();
        if (!partId) return;
        delete runtime.playheadByPart[partId];
        await runMutation(ctx, 'story.part.delete', { part_id: partId });
      });

      ctx.on('story.part.select', async (ev) => {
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
              syncPlayheadToSelectedPart(db, partId, 0);
            }
          }
        }
        await runMutation(ctx, 'story.part.select', { part_id: partId });
        renderAll(ctx);
      });

      ctx.on('story.shot.select', async (ev) => {
        const shotId = String(ev.payload?.virtual_shot_id || '').trim();
        if (!shotId) return;
        await selectVirtualShot(ctx, shotId);
      });

      ctx.on('story.marker_slot.select', async (ev) => {
        const slotId = String(ev.payload?.slot_id || '').trim();
        if (!slotId) return;
        await runMutation(ctx, 'story.marker_slot.select', { slot_id: slotId });
      });

      ctx.on('story.marker.delete', async (ev) => {
        const markerId = String(ev.payload?.marker_id || '').trim();
        if (!markerId) return;
        await runMutation(ctx, 'story.marker.delete', { marker_id: markerId });
      });

      ctx.on('story.marker.move', async (ev) => {
        const markerId = String(ev.payload?.marker_id || '').trim();
        const direction = String(ev.payload?.direction || '').trim();
        if (!markerId || !direction) return;
        await runMutation(ctx, 'story.marker.move', { marker_id: markerId, direction });
      });

      ctx.on('story.cover.create', async (ev) => {
        const db = snap();
        const slotId = String(ev.payload?.slot_id || db.selected_slot_id || '').trim();
        const shotId = String(ev.payload?.virtual_shot_id || db.selected_shot_id || '').trim();
        if (!slotId) {
          ctx.setStatus('Story: odaberi odsječak na timelineu.', 'err');
          return;
        }
        if (!shotId) {
          ctx.setStatus('Story: odaberi virtualni kadar za overwrite.', 'err');
          return;
        }
        await runMutation(ctx, 'story.cover.create', {
          slot_id: slotId,
          virtual_shot_id: shotId,
        });
      });

      ctx.on('story.cover.select', async (ev) => {
        const coverId = String(ev.payload?.cover_id || '').trim();
        if (!coverId) return;
        await runMutation(ctx, 'story.cover.select', { cover_id: coverId });
      });

      ctx.on('story.cover.delete', async (ev) => {
        const coverId = String(ev.payload?.cover_id || '').trim();
        if (!coverId) return;
        await runMutation(ctx, 'story.cover.delete', { cover_id: coverId });
      });

      ctx.on('story.play_toggle', () => {
        togglePlayback(ctx);
      });

      ctx.on('story.test', () => {
        togglePlayback(ctx);
      });

      ctx.on('story.commit', async () => {
        await runMutation(ctx, 'story.commit');
        ctx.setStatus('Story GOTOVO: spremljeno u projekt.', 'ok');
      });

      ctx.on('story.preview.close', () => {
        stopPlayback(ctx, false);
      });

      ctx.on('main_timeline.seek', async (ev) => {
        const db = snap();
        const ratio = Math.max(0, Math.min(1, Number(ev.payload?.ratio) || 0));
        const partId = String(ev.payload?.part_id || '').trim();
        if (runtime.playing) stopPlayback(ctx, true);

        let focusPartId = partId;

        if (partId === '__story_virtual__') {
          const parts = Array.isArray(db.parts) ? db.parts : [];
          const dur = storyDuration(db);
          const target = ratio * Math.max(0, dur);
          let cursor = 0;
          for (const part of parts) {
            const span = partSpan(part);
            if (target <= cursor + span + 0.001) {
              const localSec = span > 0 ? target - cursor : 0;
              setPlayheadLocalSec(part.part_id, localSec, db);
              seekPreviewPlayer(ctx, part, localSec);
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
          if (part) seekPreviewPlayer(ctx, part, localSec);
        }

        renderAll(ctx);
        persistPartSelect(ctx, focusPartId);
      });

      ctx.on('main_timeline.slot.select', async (ev) => {
        const slotId = String(ev.payload?.slot_id || '').trim();
        if (!slotId) return;
        await runMutation(ctx, 'story.marker_slot.select', { slot_id: slotId });
      });

      ctx.on('main_timeline.cover.select', async (ev) => {
        const coverId = String(ev.payload?.cover_id || '').trim();
        if (!coverId) return;
        await runMutation(ctx, 'story.cover.select', { cover_id: coverId });
      });

      ctx.on('main_timeline.marker.select', async (ev) => {
        const db = snap();
        const markerId = String(ev.payload?.marker_id || '').trim();
        const marker = (db.markers || []).find((item) => String(item.marker_id || '') === markerId);
        if (!marker) return;
        await selectTimelineSecond(ctx, db, Number(marker.timeline_sec || 0));
      });

      ctx.on('main_timeline.segment.select', async (ev) => {
        const partId = String(ev.payload?.part_id || '').trim();
        if (!partId || partId === '__story_virtual__') return;
        const db = snap();
        syncPlayheadToSelectedPart(db, partId, 0);
        if (partId !== db.selected_part_id) {
          await runMutation(ctx, 'story.part.select', { part_id: partId });
        } else {
          renderAll(ctx);
        }
      });

      ctx.on('main_timeline.delete', async (ev) => {
        const db = snap();
        const partId = String(ev.payload?.id || ev.payload?.part_id || db.selected_part_id || '').trim();
        if (!partId || partId === '__story_virtual__') return;
        delete runtime.playheadByPart[partId];
        await runMutation(ctx, 'story.part.delete', { part_id: partId });
      });

      ctx.on('story.timeline.scrub', (ev) => {
        const db = snap();
        const ratio = Number(ev.payload?.ratio);
        if (!Number.isFinite(ratio)) return;
        const parts = db.parts || [];
        const dur = storyDuration(db);
        const target = ratio * dur;
        let cursor = 0;
        for (const part of parts) {
          const span = partSpan(part);
          if (target <= cursor + span + 0.001) {
            setPlayhead(part.part_id, span > 0 ? (target - cursor) / span : 0, db);
            persistPartSelect(ctx, part.part_id);
            renderAll(ctx);
            return;
          }
          cursor += span;
        }
      });

      bindStoryShortcuts(ctx);

      QNC.log('[Story] DB-first timeline v' + TIMELINE_STRUCTURE_V, 'ok');
    },

    async onShow(ctx) {
      bindVirtualShotPointer(ctx);
      if (!hasProject(ctx)) {
        ctx.setStatus('Prvo otvori projekt na Project tabu.', 'err');
        await renderAll(ctx);
        return;
      }
      runtime.busy = false;
      ensureMounted();
      const toolbar = q('[data-qnc-panel="story-toolbar"]');
      comp('story-toolbar')?.mount?.(toolbar, PLUGIN_CTX);
      await bindStoryShortcuts(ctx);
      try {
        const state = await readStoryState(ctx);
        await renderAll(ctx, state);
      } catch (e) {
        ctx.setStatus('Story: ' + e.message, 'err');
      }
    },

    onDestroy(ctx) {
      runtime.mounted = false;
      stopPlayback(ctx, false);
      if (unbindVirtualShotPointer) unbindVirtualShotPointer();
      if (unbindStoryShortcuts) {
        unbindStoryShortcuts();
        unbindStoryShortcuts = null;
      }
      ctx.teardown();
    },
  });

  app.register();
})(window.QNC);
