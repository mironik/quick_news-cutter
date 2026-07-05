/* QStory orkestrator — samo wiring: lifecycle, eventi, render koordinacija. Logika u qstory-*.js modulima. */
window.QNC = window.QNC || {};

(function (QNC) {
  if (!QNC.createPluginApp) {
    console.error('[QStory] QNC.createPluginApp nije učitan (qnc-plugin-sdk.js)');
    return;
  }
  if (!QNC.qstoryPartMath || !QNC.qstoryPlaylist || !QNC.qstoryPlayhead) {
    console.error('[QStory] qstory moduli (plugin.json module_js) nisu učitani prije orkestratora');
    return;
  }

  const PM = QNC.qstoryPartMath;
  const PL = QNC.qstoryPlaylist;

  const runtime = {
    mounted: false,
    busy: false,
    rendering: false,
    renderPending: false,
    playing: false,
    paused: false,
    playPartId: '',
    playMode: '',
    qstoryVideoKey: '',
    preparedQStoryPlayer: null,
    playTimer: null,
    playToken: 0,
    playheadByPart: {},
    globalPlayheadSec: 0,
    playlist: null,
    previewOpen: false,
    previewLabel: '',
    selectedMarkerId: '',
    sourceMode: 'all',
    sourceClipId: '',
    sourceDraft: null,
    sourcePreviewActive: false,
    sourceAssetTimer: null,
    sourceAssetAttempt: 0,
    state: {},
  };
  const PH = QNC.qstoryPlayhead.create(runtime, PM);
  const PLUGIN_CTX = { pluginId: 'qstory' };
  const TIMELINE_STRUCTURE_V = '1.6.6';
  const SOURCE_TIMELINE_ID = '__qstory_source_clip__';
  let unbindQStoryShortcuts = null;
  let unbindVirtualShotPointer = null;
  let unbindSourceEditorPointer = null;

  function panel() {
    return document.getElementById('panel-qstoryboard');
  }

  function q(selector) {
    return (panel() || document).querySelector(selector);
  }

  function comp(id) {
    return QNC.components?.get?.(id);
  }

  function qstoryRoots() {
    return {
      layout: q('[data-qnc-panel="qstory-tab-layout"]'),
      toolbar: q('[data-qnc-panel="qstory-toolbar"]'),
      preview: q('[data-qnc-panel="qstory-preview-overlay"]'),
      shots: q('[data-qnc-panel="qstory-virtual-shots"]'),
      wrapTimeline: q('[data-qnc-panel="qstory-wrap-timeline"]'),
      virtualTimelineCol: q('[data-qnc-slot="qstory-virtual-timeline"]'),
    };
  }

  function mountedRoot(root) {
    return !!root && root.dataset.qncComponentMounted === '1';
  }

  function qstoryTimelinesReady() {
    const roots = qstoryRoots();
    return !!roots.layout && !!roots.wrapTimeline && !!roots.virtualTimelineCol;
  }

  function qstoryComponentsMounted() {
    const roots = qstoryRoots();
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
    return comp('qstory-main-timeline')?.sdk?.secondsToTimecode?.(seconds, fps);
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
    qstoryDuration,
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

  function qstoryFilmstripFrames(db, source, slots) {
    return filmstripFramesForSource(db, source, slots);
  }

  const {
    buildQStoryPlayPlaylist,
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
    const player = qstoryPlayer();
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

  function qstoryOffBlank() {
    return q('[data-qnc-ref="play-off-blank"]');
  }

  function setPreviewVideoMode(mode) {
    const player = qstoryPlayer();
    const blank = qstoryOffBlank();
    if (mode === 'off') {
      if (player) {
        player.pause();
        player.classList.add('qstory-play-video-hidden');
      }
      if (blank) blank.hidden = false;
      return;
    }
    if (player) player.classList.remove('qstory-play-video-hidden');
    if (blank) blank.hidden = true;
  }

  function finishQStoryPlayback(ctx, part) {
    if (part?.part_id) {
      const seg = runtime.playlist?.find((item) => item.part_id === part.part_id);
      if (seg) applyLocalPlayheadSegment(seg, seg.span);
      else setPlayhead(part.part_id, 1, snap());
    }
    clearPlayTimer();
    qstoryPlayer()?.pause();
    runtime.playing = false;
    runtime.paused = false;
    runtime.playPartId = '';
    runtime.playMode = '';
    runtime.playlist = null;
    ctx.setStatus('QStory play: kraj timelinea.', 'muted');
    renderAll(ctx);
  }

  async function prepareQStoryVideo(ctx, part, token, projectId, opts) {
    const activePlayer = qstoryPlayer();
    if (!activePlayer || !part?.clip_id) return null;
    const pid = String(projectId || snap().project_id || ctx.projectId || '').trim();
    const clipKey = String(part.part_id || '') + '|' + String(part.clip_id || '');
    if (
      activePlayer.dataset.qstoryVideoKey === clipKey &&
      activePlayer.readyState >= 2 &&
      !activePlayer.error
    ) {
      if (!opts?.preloadOnly) {
        runtime.qstoryVideoKey = clipKey;
        runtime.preparedQStoryPlayer = activePlayer;
      }
      return activePlayer;
    }
    const standby = standbyQStoryPlayer();
    const player = activePlayer.currentSrc ? standby : activePlayer;
    if (!player) return null;
    if (
      player.dataset.qstoryVideoKey === clipKey &&
      player.readyState >= 2 &&
      !player.error
    ) {
      if (opts?.preloadOnly) {
        await seekQStoryVideo(part, 0, player);
      }
      if (!opts?.preloadOnly) {
        runtime.qstoryVideoKey = clipKey;
        runtime.preparedQStoryPlayer = player;
      }
      return player;
    }
    if (!opts?.preloadOnly) {
      runtime.qstoryVideoKey = clipKey;
      runtime.preparedQStoryPlayer = player;
    }
    player.dataset.clipId = part.clip_id || '';
    player.dataset.qstoryVideoKey = clipKey;
    if (player !== activePlayer) player.hidden = true;
    const url = mediaUrl(part.clip_id, pid);
    player.src = url;
    console.log('[QStory] video load →', url);
    try {
      player.load();
    } catch (_) {}
    const ready = await waitPlayerReady(player, token);
    if (ready) {
      console.log('[QStory] video spreman, readyState=' + player.readyState + ', duration=' + player.duration);
      if (opts?.preloadOnly) {
        await seekQStoryVideo(part, 0, player);
      }
    } else if (token === runtime.playToken) {
      const code = player.error?.code;
      const msg = 'QStory play: medij nije učitan' + (code ? ' (error ' + code + ')' : '') + ' — provjeri Media pool.';
      console.warn('[QStory] ' + msg, { url, clip_id: part.clip_id, pid, readyState: player.readyState, error: player.error });
      ctx.setStatus(msg, 'err');
    }
    return ready ? player : null;
  }

  function persistPartSelect(ctx, partId) {
    if (runtime.playing) return;
    const id = String(partId || '').trim();
    if (!id) return;
    const db = snap();
    if (id !== String(db.selected_part_id || '').trim()) {
      void runMutation(ctx, 'qstory.part.select', { part_id: id });
    }
  }

  function reportQStoryPlayError(ctx, label, error, player) {
    const detail = error?.message || error?.name || 'browser je odbio play';
    console.warn('[QStory] ' + label + ':', detail, {
      src: player?.src || '',
      readyState: player?.readyState,
      networkState: player?.networkState,
      error: player?.error,
    });
    ctx?.setStatus?.('QStory play: ' + detail, 'err');
  }

  async function startPreparedQStoryMedia(ctx, part, localSec, hidden) {
    const player = runtime.preparedQStoryPlayer || qstoryPlayer();
    if (!player || !part?.clip_id) return false;
    const sought = await seekQStoryVideo(part, localSec, player);
    if (!sought || player.error) {
      reportQStoryPlayError(ctx, 'seek nije uspio', player.error, player);
      return false;
    }
    player.classList.toggle('qstory-play-video-hidden', !!hidden);
    try {
      const playResult = player.play();
      if (playResult?.then) await playResult;
      activateQStoryPlayer(player, !!hidden);
      return !player.paused;
    } catch (error) {
      reportQStoryPlayError(ctx, 'player.play() odbijen', error, player);
      return false;
    }
  }

  function syncQStoryVideo(ctx, part, localSec, shouldPlay, seek) {
    const player = qstoryPlayer();
    if (!player || !part?.clip_id || isOffPart(part)) return;
    const end = partOutSec(part);
    try {
      const t = Math.max(partInSec(part), Math.min(end, sourceSecFromLocal(part, localSec)));
      if (seek !== false && Math.abs(Number(player.currentTime || 0) - t) > 0.04) {
        player.currentTime = t;
      }
      player.classList.remove('qstory-play-video-hidden');
      if (shouldPlay && player.paused) player.play().catch((e) => reportQStoryPlayError(ctx, 'player.play() odbijen', e, player));
      if (!shouldPlay && !player.paused) player.pause();
    } catch (_) {}
  }

  function syncOffSegmentAudio(ctx, part, localSec, shouldPlay, seek) {
    const player = qstoryPlayer();
    if (!player || !part?.clip_id) return;
    player.classList.add('qstory-play-video-hidden');
    const end = partOutSec(part);
    try {
      const t = Math.max(partInSec(part), Math.min(end, sourceSecFromLocal(part, localSec)));
      if (seek !== false && Math.abs(Number(player.currentTime || 0) - t) > 0.04) {
        player.currentTime = t;
      }
      if (shouldPlay && player.paused) player.play().catch((e) => reportQStoryPlayError(ctx, 'Off audio play odbijen', e, player));
      else if (!shouldPlay && !player.paused) player.pause();
    } catch (_) {}
  }

  function syncOffSegmentPlayback(ctx, segment, localSec, shouldPlay, token, opts) {
    if (!segment?.part || !isOffPart(segment.part)) return;
    const part = segment.part;
    const seekMedia = opts?.seekMedia !== false;
    const blank = qstoryOffBlank();
    const activeCover = coverAtSegmentLocal(segment, localSec);

    syncCoverPlayback(ctx, segment, token, localSec, { seek: seekMedia });

    if (activeCover?.clip_id) {
      if (blank) blank.hidden = true;
    } else {
      if (seekMedia) stopCoverPlayback(false);
      if (blank) blank.hidden = false;
    }

    if (part.clip_id) {
      const player = qstoryPlayer();
      const clipKey = String(part.part_id || '') + '|' + String(part.clip_id || '');
      if (player && runtime.qstoryVideoKey !== clipKey) {
        void prepareQStoryVideo(ctx, part, token, segment.project_id).then((ok) => {
          if (ok && token === runtime.playToken) syncOffSegmentAudio(ctx, part, localSec, shouldPlay, true);
        });
      } else {
        syncOffSegmentAudio(ctx, part, localSec, shouldPlay, seekMedia);
      }
    } else if (!activeCover?.clip_id && seekMedia) {
      qstoryPlayer()?.pause();
    }
  }

  function onQStoryPartBoundary(ctx, segment, token) {
    const part = segment?.part;
    if (!part) return;
    runtime.playCoverId = '';
    runtime.playPartId = part.part_id;
    runtime.playMode = isOffPart(part) ? 'off' : 'video';
    runtime.previewLabel =
      'QStory play · ' + (isOffPart(part) ? 'Off' : part.clip_id || '') + ' · ' + (part.duration_label || '');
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
    const panel = q('[data-qnc-panel="qstory-preview-overlay"]');
    if (panel) panel.hidden = false;
    const labelEl = panel?.querySelector?.('[data-qnc-slot="preview-label"]');
    if (labelEl) labelEl.textContent = runtime.previewLabel || '—';
  }

  function ensurePlaybackReady(ctx) {
    ensureMounted();
    const preview = q('[data-qnc-panel="qstory-preview-overlay"]');
    if (preview && comp('qstory-preview-overlay')?.mount) {
      comp('qstory-preview-overlay').mount(preview, PLUGIN_CTX);
    }
    return !!qstoryPlayer();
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
      if (runtime.qstoryVideoKey !== clipKey) {
        const ok = await prepareQStoryVideo(ctx, part, token, segment.project_id);
        if (!ok || token !== runtime.playToken) return false;
      }
      if (shouldPlay) return startPreparedQStoryMedia(ctx, part, localSec, true);
      syncOffSegmentAudio(ctx, part, localSec, false, seek);
      return true;
    }
    if (!part.clip_id) return true;
    const clipKey = String(part.part_id || '') + '|' + String(part.clip_id || '');
    if (runtime.qstoryVideoKey !== clipKey) {
      const ok = await prepareQStoryVideo(ctx, part, token, segment.project_id);
      if (!ok || token !== runtime.playToken) return false;
    }
    if (shouldPlay && seek) return startPreparedQStoryMedia(ctx, part, localSec, false);
    syncQStoryVideo(ctx, part, localSec, shouldPlay, seek);
    return true;
  }

  async function startPlayback(ctx) {
    runtime.sourcePreviewActive = false;
    if (!ensurePlaybackReady(ctx)) {
      ctx.setStatus('QStory play: preview player nije u DOM-u.', 'err');
      return;
    }
    const db = snap();
    if (!Array.isArray(db.parts) || !db.parts.length) {
      ctx.setStatus('QStory: nema segmenta za play.', 'err');
      return;
    }
    QNC.qstoryVirtualRender?.setSnapshot?.(db, ctx.projectId);
    void Promise.resolve(QNC.qstoryVirtualRender?.prepareFromSnapshot?.(db, ctx.projectId)).catch((e) => {
      QNC.log?.('[QStory virtual playlist] ' + (e?.message || e), 'warn');
    });
    await playQStoryTimeline(ctx, db, globalPlayheadSec(db));
  }

  /** Play = virtual timeline: wall-clock vodi playhead, video/cover samo prate poziciju. */
  async function playQStoryTimeline(ctx, db, startGlobalSec) {
    const playlist = buildQStoryPlayPlaylist(db, ctx);
    if (!playlist.length) {
      ctx.setStatus('QStory: nema segmenta za play.', 'err');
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
    onQStoryPartBoundary(ctx, segment, token);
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
    let preloadedPartId = '';

    const tick = (ts) => {
      if (token !== runtime.playToken || !runtime.playing) return;

      if (!runtime.paused) {
        if (lastTs == null) lastTs = ts;
        virtualSec += (ts - lastTs) / 1000;
        lastTs = ts;

        if (virtualSec >= duration - 0.001) {
          applyVirtualPlayhead(playlist, duration);
          renderTimelinePlayheads(ctx, snap());
          finishQStoryPlayback(ctx, part);
          return;
        }

        located = locateOnVirtualTimeline(playlist, virtualSec);
        segment = located.segment;
        part = located.part;
        localSec = located.localSec;

        const remaining = Math.max(0, segment.span - localSec);
        const nextSegment = playlist[located.partIdx + 1];
        if (
          remaining <= 2 &&
          nextSegment?.part?.clip_id &&
          nextSegment.part_id !== preloadedPartId
        ) {
          preloadedPartId = nextSegment.part_id;
          void prepareQStoryVideo(
            ctx,
            nextSegment.part,
            token,
            nextSegment.project_id,
            { preloadOnly: true }
          );
        }

        const partId = String(part.part_id || '');
        if (partId !== lastSyncPartId) {
          lastSyncPartId = partId;
          lastCoverId = '';
          onQStoryPartBoundary(ctx, segment, token);
          void syncSegmentMedia(ctx, segment, localSec, token, { play: true, seek: true });
        } else if (isOffPart(part)) {
          syncOffSegmentPlayback(ctx, segment, localSec, true, token, { seekMedia: false });
        } else if (part.clip_id) {
          const activeKey = qstoryPlayer()?.dataset.qstoryVideoKey || '';
          const expectedKey = String(part.part_id || '') + '|' + String(part.clip_id || '');
          if (activeKey === expectedKey) {
            syncQStoryVideo(ctx, part, localSec, true, false);
          }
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
          const blank = qstoryOffBlank();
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
    ctx.setStatus('QStory play · Space pauza/nastavak', 'ok');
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

  function nextQStoryPart(db, partId) {
    const parts = Array.isArray(db.parts) ? db.parts : [];
    const index = parts.findIndex((part) => part.part_id === partId);
    return index >= 0 ? parts[index + 1] || null : null;
  }

  function qstoryPlayers() {
    return Array.from(
      (panel() || document).querySelectorAll(
        '[data-qnc-ref="overlay-player"], [data-qnc-ref="overlay-player-buffer"]'
      )
    );
  }

  function qstoryPlayer() {
    const players = qstoryPlayers();
    return players.find((player) => player.dataset.qncQStoryActive === '1') || players[0] || null;
  }

  function standbyQStoryPlayer() {
    const active = qstoryPlayer();
    return qstoryPlayers().find((player) => player !== active) || active;
  }

  function activateQStoryPlayer(player, hiddenVideo) {
    if (!player) return;
    qstoryPlayers().forEach((candidate) => {
      const active = candidate === player;
      candidate.dataset.qncQStoryActive = active ? '1' : '0';
      candidate.hidden = !active;
      candidate.classList.toggle('qstory-play-video-hidden', active && !!hiddenVideo);
      if (!active) {
        candidate.pause();
        candidate.classList.remove('qstory-play-video-hidden');
      }
    });
    runtime.preparedQStoryPlayer = player;
  }

  function qstoryCoverPlayer() {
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
    const coverPlayer = qstoryCoverPlayer();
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
    const coverPlayer = qstoryCoverPlayer();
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
        coverPlayer.play().catch((e) => ctx.setStatus('QStory pokrivanje: ' + (e?.message || e), 'err'));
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
    runtime.qstoryVideoKey = '';
    runtime.sourcePreviewActive = false;
    runtime.preparedQStoryPlayer = null;
    runtime.playlist = null;
    clearPlayTimer();
    qstoryPlayers().forEach((player, index) => {
      player.pause();
      player.removeAttribute('src');
      player.classList.remove('qstory-play-video-hidden');
      player.hidden = index !== 0;
      player.dataset.qncQStoryActive = index === 0 ? '1' : '0';
      player.dataset.qstoryVideoKey = '';
      try {
        player.load();
      } catch (_) {}
    });
    const blank = qstoryOffBlank();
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
    if (player.readyState >= 2) return Promise.resolve(true);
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
      const timer = setTimeout(() => done(player.readyState >= 2), 4000);
      player.addEventListener('loadeddata', onReady, { once: true });
      player.addEventListener('canplay', onReady, { once: true });
      player.addEventListener('error', onError, { once: true });
    });
  }

  async function togglePlayback(ctx) {
    const player = qstoryPlayer();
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
          await seekQStoryVideo(part, localSec);
          syncQStoryVideo(ctx, part, localSec, true, false);
          const coverPlayer = qstoryCoverPlayer();
          if (coverPlayer && !coverPlayer.hidden) {
            await coverPlayer.play().catch((e) => ctx.setStatus('QStory pokrivanje: ' + (e?.message || e), 'err'));
          }
        }
        if (part) updatePlaybackUi(ctx, part, runtime.playheadByPart[part.part_id] || 0);
        else updatePlaybackChrome(ctx, db);
        ctx.setStatus('QStory play · Space pauza/nastavak', 'ok');
        return;
      }
      runtime.paused = true;
      player?.pause();
      qstoryCoverPlayer()?.pause();
      ctx.setStatus('QStory pauza · Space nastavak', 'muted');
      updatePlaybackChrome(ctx, snap());
      return;
    }
    await startPlayback(ctx);
  }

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

  function qstoryModel(ctx, state) {
    const db = state || snap();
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
    return qstoryFilmstripFrames(db, source, slots);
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
          selected: String(marker.marker_id || '') === runtime.selectedMarkerId,
        };
      })
      .filter(Boolean);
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

  function qstoryPartFrames(ctx, db, part, slots) {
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
    const model = qstoryModel(ctx, state);
    comp('qstory-toolbar')?.update?.(q('[data-qnc-panel="qstory-toolbar"]'), model, PLUGIN_CTX);
    comp('qstory-preview-overlay')?.update?.(q('[data-qnc-panel="qstory-preview-overlay"]'), model, PLUGIN_CTX);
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

  async function seekQStoryVideo(part, localSec, targetPlayer) {
    const player = targetPlayer || qstoryPlayer();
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
    const roots = qstoryRoots();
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
      comp('qstory-wrap-timeline')?.updatePlayheadOverlay?.(
        roots.wrapTimeline,
        { byPart, onlyPartId },
        PLUGIN_CTX
      );
    }

    /* Virtual timeline — direktan update jer nije u wrap timelineu */
    if (roots.virtualTimelineCol && runtime.sourceMode === 'virtual') {
      const virtualTimeline = roots.virtualTimelineCol.querySelector('[data-qnc-panel="qstory-main-timeline"]');
      if (virtualTimeline) {
        const duration = qstoryDuration(db);
        comp('qstory-main-timeline')?.updatePlayheadOverlay?.(virtualTimeline, {
          playhead_ratio: duration > 0 ? globalPlayheadSec(db) / duration : 0,
          show_playhead: duration > 0,
        }, PLUGIN_CTX);
      }
    }
  }

  function wrapTimelineModel(ctx, db) {
    const parts = Array.isArray(db.parts) ? db.parts : [];
    const shortcuts = qstoryShortcutLabels('qstoryboard');
    return {
      segments: parts.map((part, index) => partTimelineModel(ctx, db, part, index)),
    };
  }

  function renderSegmentPanels(ctx, db) {
    const wrapRoot = qstoryRoots().wrapTimeline;
    if (!wrapRoot) return;
    const qswt = comp('qstory-wrap-timeline');
    if (!qswt) { QNC.log('[QStory] qstory-wrap-timeline nije registriran', 'err'); return; }
    qswt.mount?.(wrapRoot, PLUGIN_CTX);
    qswt.update?.(wrapRoot, wrapTimelineModel(ctx, db), PLUGIN_CTX);
  }

  function renderVirtualTimeline(ctx, model) {
    const col = qstoryRoots().virtualTimelineCol;
    if (!col) return;
    if (col.dataset.sourceMode === 'all' || col.querySelector('[data-qstory-source-editor]')) {
      col.replaceChildren();
      delete col.dataset.sourceMode;
    }
    const timelineModel = virtualTimelineModel(ctx, model);
    if (!timelineModel) {
      col.replaceChildren();
      col.removeAttribute('data-timeline-structure-v');
      return;
    }
    const mainTimeline = comp('qstory-main-timeline');
    if (!mainTimeline) return;
    if (!col.isConnected) return;
    mainTimeline.mount?.(col, PLUGIN_CTX);
    mainTimeline.update?.(col, virtualTimelineModel(ctx, snap()) || timelineModel, PLUGIN_CTX);
    col.dataset.timelineStructureV = TIMELINE_STRUCTURE_V;
  }

  function sourceClipDuration(clip) {
    return Math.max(
      0,
      Number(clip?.duration_sec || clip?.timeline_duration_sec || clip?.media_probe?.duration_sec || 0)
    );
  }

  function sourceClipById(db, clipId) {
    const id = String(clipId || '').trim();
    return (db?.all_clips || []).find((clip) => String(clip?.clip_id || '') === id) || null;
  }

  function snapSourceSecond(seconds, fps, duration) {
    const rate = Math.max(1, Number(fps || 25));
    const limit = Math.max(0, Number(duration || 0));
    return Math.max(0, Math.min(limit, Math.round(Number(seconds || 0) * rate) / rate));
  }

  function ensureSourceDraft(clip, reset) {
    const clipId = String(clip?.clip_id || '').trim();
    if (!clipId) return null;
    const fps = Math.max(1, Number(clip?.fps || 25));
    const duration = Math.max(1 / fps, sourceClipDuration(clip));
    if (reset || !runtime.sourceDraft || runtime.sourceDraft.clip_id !== clipId) {
      runtime.sourceDraft = {
        clip_id: clipId,
        fps,
        duration,
        in_seconds: 0,
        out_seconds: duration,
        playhead_sec: 0,
        active_point: 'in',
      };
    } else {
      runtime.sourceDraft.fps = fps;
      runtime.sourceDraft.duration = duration;
      runtime.sourceDraft.in_seconds = snapSourceSecond(runtime.sourceDraft.in_seconds, fps, duration);
      runtime.sourceDraft.out_seconds = snapSourceSecond(runtime.sourceDraft.out_seconds, fps, duration);
      runtime.sourceDraft.playhead_sec = snapSourceSecond(runtime.sourceDraft.playhead_sec, fps, duration);
    }
    return runtime.sourceDraft;
  }

  function sourceEditorElements() {
    const root = q('[data-qstory-source-editor]');
    return {
      root,
      player: root ? qstoryPlayer() : null,
      timelineHost: root?.querySelector?.('[data-qstory-source-timeline]'),
      clipLabel: root?.querySelector?.('[data-qstory-source-clip]'),
      playheadLabel: root?.querySelector?.('[data-qstory-source-playhead]'),
      inLabel: root?.querySelector?.('[data-qstory-source-in]'),
      outLabel: root?.querySelector?.('[data-qstory-source-out]'),
      durationLabel: root?.querySelector?.('[data-qstory-source-duration]'),
      playButton: root?.querySelector?.('[data-qstory-source-action="play"]'),
    };
  }

  function bindSourcePlayer(player) {
    if (!player || player.dataset.qstorySourceBound === '1') return;
    player.dataset.qstorySourceBound = '1';
    player.addEventListener('timeupdate', () => {
      const draft = runtime.sourceDraft;
      if (
        !draft ||
        runtime.sourceMode !== 'all' ||
        player.dataset.qstorySourceClipId !== draft.clip_id
      ) {
        return;
      }
      draft.playhead_sec = snapSourceSecond(player.currentTime, draft.fps, draft.duration);
      updateSourcePlaybackChrome();
    });
    player.addEventListener('play', updateSourcePlaybackChrome);
    player.addEventListener('pause', updateSourcePlaybackChrome);
    player.addEventListener('ended', updateSourcePlaybackChrome);
    player.addEventListener('loadedmetadata', () => {
      const draft = runtime.sourceDraft;
      if (
        !draft ||
        runtime.sourceMode !== 'all' ||
        player.dataset.qstorySourceClipId !== draft.clip_id ||
        !Number.isFinite(player.duration) ||
        player.duration <= 0
      ) {
        return;
      }
      const oldDuration = draft.duration;
      draft.duration = player.duration;
      if (draft.out_seconds >= oldDuration - 0.001) draft.out_seconds = player.duration;
      try {
        player.currentTime = draft.playhead_sec;
      } catch (_) {}
      renderSourceTimeline(sdkCtx, snap());
    });
  }

  function prepareSourcePlayer(ctx, draft) {
    if (!ctx || !draft || !ensurePlaybackReady(ctx)) return null;
    const player = qstoryPlayer();
    if (!player) return null;
    bindSourcePlayer(player);
    const sourceKey = 'source|' + draft.clip_id;
    if (player.dataset.qstoryVideoKey !== sourceKey || !player.currentSrc) {
      player.pause();
      activateQStoryPlayer(player, false);
      stopCoverPlayback(false);
      setPreviewVideoMode('video');
      player.dataset.clipId = draft.clip_id;
      player.dataset.qstorySourceClipId = draft.clip_id;
      player.dataset.qstoryVideoKey = sourceKey;
      runtime.qstoryVideoKey = sourceKey;
      player.src =
        '/api/media-pool/media?project_id=' +
        encodeURIComponent(ctx.projectId) +
        '&clip_id=' +
        encodeURIComponent(draft.clip_id);
      try {
        player.load();
        if (player.readyState >= 1) player.currentTime = draft.playhead_sec;
      } catch (_) {}
    }
    return player;
  }

  function sourceTimelineModel(ctx, db, clip) {
    const draft = ensureSourceDraft(clip, false);
    if (!draft) return null;
    const duration = draft.duration;
    const fps = draft.fps;
    const filmstrip = db?.filmstrip_clips?.[draft.clip_id] || {};
    const frames = Array.isArray(clip?.filmstrip_frames) && clip.filmstrip_frames.length
      ? clip.filmstrip_frames
      : Array.isArray(filmstrip?.filmstrip_frames)
        ? filmstrip.filmstrip_frames
        : [];
    const inLabel = secondsToTc(draft.in_seconds, fps);
    const outLabel = secondsToTc(draft.out_seconds, fps);
    const shortcuts = qstoryShortcutLabels('qstoryboard');
    return {
      part_id: SOURCE_TIMELINE_ID,
      clip_id: draft.clip_id,
      project_id: db?.project_id || ctx.projectId || '',
      mode: 'source-clip',
      type: 'tonovi',
      focused: true,
      playing: false,
      duration_sec: duration,
      in_seconds: 0,
      out_seconds: duration,
      fps,
      playhead_ratio: duration > 0 ? draft.playhead_sec / duration : 0,
      playhead_tc: secondsToTc(draft.playhead_sec, fps),
      show_playhead: true,
      tracks: { 'audio-1': 'on-visible', video: 'on-visible', 'audio-2': 'on-visible' },
      filmstrip_frames: frames,
      waveform: clip?.waveform || {},
      in_out_ranges: [{
        id: draft.clip_id + ':source-selection',
        kind: 'active',
        left_pct: duration > 0 ? (draft.in_seconds / duration) * 100 : 0,
        width_pct: duration > 0 ? ((draft.out_seconds - draft.in_seconds) / duration) * 100 : 0,
        in_label: inLabel,
        out_label: outLabel,
      }],
      labels: {
        empty: draft.clip_id,
        audio_1: 'Audio 1',
        audio_2: 'Audio 2',
        in_shortcut: shortcuts.in,
        out_shortcut: shortcuts.out,
      },
    };
  }

  function ensureSourceEditorDom(col) {
    let editor = col.querySelector('[data-qstory-source-editor]');
    if (editor) return editor;
    col.replaceChildren();
    editor = document.createElement('section');
    editor.className = 'qstory-source-editor';
    editor.dataset.qstorySourceEditor = '1';
    editor.innerHTML =
      '<div class="qstory-source-editor-workspace">' +
        '<header class="qstory-source-editor-header">' +
          '<strong data-qstory-source-clip>Odaberi klip</strong>' +
          '<span data-qstory-source-playhead>00:00:00:00</span>' +
          '<button type="button" data-qstory-source-action="play">Play</button>' +
          '<button type="button" data-qstory-source-action="mark-in">IN</button>' +
          '<button type="button" data-qstory-source-action="mark-out">OUT</button>' +
        '</header>' +
        '<div class="qstory-source-editor-timeline" data-qstory-source-timeline></div>' +
        '<footer class="qstory-source-editor-footer">' +
          '<span>IN <b data-qstory-source-in>00:00:00:00</b></span>' +
          '<span>OUT <b data-qstory-source-out>00:00:00:00</b></span>' +
          '<span>Trajanje <b data-qstory-source-duration>00:00:00:00</b></span>' +
          '<button type="button" data-qstory-source-action="save">Spremi virtualni kadar</button>' +
          '<button type="button" class="is-primary" data-qstory-source-action="save-add">Spremi + dodaj segment</button>' +
        '</footer>' +
      '</div>';
    col.appendChild(editor);

    return editor;
  }

  function bindSourceEditorPointer(ctx) {
    if (unbindSourceEditorPointer) return;
    const host = panel();
    if (!host) return;
    const onClick = (event) => {
      const button = event.target.closest?.('[data-qstory-source-action]');
      if (!button?.closest?.('[data-qstory-source-editor]')) return;
      event.preventDefault();
      const action = String(button.dataset.qstorySourceAction || '');
      if (action === 'play') void toggleSourcePlayback(ctx);
      else if (action === 'mark-in') setSourcePoint(ctx, 'in');
      else if (action === 'mark-out') setSourcePoint(ctx, 'out');
      else if (action === 'save') void saveSourceSelection(ctx, false);
      else if (action === 'save-add') void saveSourceSelection(ctx, true);
    };
    host.addEventListener('click', onClick);
    unbindSourceEditorPointer = () => {
      host.removeEventListener('click', onClick);
      unbindSourceEditorPointer = null;
    };
  }

  function updateSourcePlaybackChrome() {
    const draft = runtime.sourceDraft;
    const controls = sourceEditorElements();
    if (!draft || !controls.root) return;
    const player = controls.player;
    const playhead = player ? Number(player.currentTime || draft.playhead_sec) : draft.playhead_sec;
    draft.playhead_sec = snapSourceSecond(playhead, draft.fps, draft.duration);
    if (controls.playheadLabel) {
      controls.playheadLabel.textContent = secondsToTc(draft.playhead_sec, draft.fps);
    }
    if (controls.playButton) controls.playButton.textContent = player && !player.paused ? 'Pauza' : 'Play';
    const timeline = controls.timelineHost?.querySelector?.('[data-qnc-panel="qstory-main-timeline"]');
    comp('qstory-main-timeline')?.updatePlayback?.(timeline, {
      part_id: SOURCE_TIMELINE_ID,
      playhead_ratio: draft.duration > 0 ? draft.playhead_sec / draft.duration : 0,
      playhead_sec: draft.playhead_sec,
      playhead_tc: secondsToTc(draft.playhead_sec, draft.fps),
      playing: !!(player && !player.paused),
      focused: true,
      show_playhead: true,
    }, PLUGIN_CTX);
  }

  function renderSourceTimeline(ctx, db) {
    const col = qstoryRoots().virtualTimelineCol;
    if (!col || runtime.sourceMode !== 'all') return;
    const clip = sourceClipById(db, runtime.sourceClipId);
    if (!clip) {
      col.innerHTML =
        '<div class="qstory-source-empty">All je aktivan — odaberi klip za IN/OUT i brzo dodavanje u QStory.</div>';
      col.dataset.sourceMode = 'all';
      return;
    }
    const draft = ensureSourceDraft(clip, false);
    const editor = ensureSourceEditorDom(col);
    const player = prepareSourcePlayer(ctx, draft);
    const controls = sourceEditorElements();
    col.dataset.sourceMode = 'all';
    if (controls.clipLabel) controls.clipLabel.textContent = draft.clip_id;
    if (controls.inLabel) controls.inLabel.textContent = secondsToTc(draft.in_seconds, draft.fps);
    if (controls.outLabel) controls.outLabel.textContent = secondsToTc(draft.out_seconds, draft.fps);
    if (controls.durationLabel) {
      controls.durationLabel.textContent = secondsToTc(
        Math.max(0, draft.out_seconds - draft.in_seconds),
        draft.fps
      );
    }
    if (player && player.dataset.qstorySourceClipId !== draft.clip_id) {
      player.dataset.qstorySourceClipId = draft.clip_id;
    }
    const mainTimeline = comp('qstory-main-timeline');
    if (mainTimeline && controls.timelineHost) {
      mainTimeline.mount?.(controls.timelineHost, PLUGIN_CTX);
      mainTimeline.update?.(controls.timelineHost, sourceTimelineModel(ctx, db, clip), PLUGIN_CTX);
    }
    editor.hidden = false;
    updateSourcePlaybackChrome();
  }

  function stopSourceAssetPolling() {
    if (runtime.sourceAssetTimer) {
      clearTimeout(runtime.sourceAssetTimer);
      runtime.sourceAssetTimer = null;
    }
    runtime.sourceAssetAttempt = 0;
  }

  async function refreshSourceAssets(ctx, clipId) {
    if (
      runtime.sourceMode !== 'all' ||
      runtime.sourceClipId !== clipId ||
      QNC.getActiveTab?.() !== 'qstoryboard'
    ) {
      stopSourceAssetPolling();
      return;
    }
    let frames = [];
    let filmstripStatus = 'missing';
    let waveform = {};
    try {
      const [filmstrip, wave] = await Promise.all([
        QNC.api(
          'GET',
          '/api/media-pool/filmstrip?project_id=' + encodeURIComponent(ctx.projectId) +
            '&clip_id=' + encodeURIComponent(clipId)
        ),
        QNC.api(
          'GET',
          '/api/media-pool/waveform/status?project_id=' + encodeURIComponent(ctx.projectId) +
            '&clip_id=' + encodeURIComponent(clipId)
        ),
      ]);
      frames = Array.isArray(filmstrip?.frames) ? filmstrip.frames : [];
      filmstripStatus = String(filmstrip?.filmstrip?.status || (frames.length ? 'ready' : 'missing'));
      waveform = wave?.waveform || {};
      const clip = sourceClipById(runtime.state, clipId);
      if (clip) {
        clip.filmstrip_frames = frames;
        clip.filmstrip_status = filmstripStatus;
        clip.waveform = waveform;
      }
      runtime.state.filmstrip_clips = runtime.state.filmstrip_clips || {};
      runtime.state.filmstrip_clips[clipId] = {
        filmstrip_status: filmstripStatus,
        filmstrip_frames: frames,
      };
      renderSourceTimeline(ctx, runtime.state);
    } catch (_) {}
    const ready =
      (filmstripStatus === 'ready' || frames.length > 0) &&
      (waveform?.a1_ready === true || waveform?.status === 'failed');
    runtime.sourceAssetAttempt += 1;
    if (!ready && runtime.sourceAssetAttempt < 90) {
      runtime.sourceAssetTimer = setTimeout(() => void refreshSourceAssets(ctx, clipId), 2000);
    } else {
      stopSourceAssetPolling();
    }
  }

  async function selectSourceClip(ctx, clip) {
    const clipId = String(clip?.clip_id || '').trim();
    if (!clipId) return;
    stopSourceAssetPolling();
    qstoryPlayer()?.pause?.();
    runtime.sourcePreviewActive = false;
    runtime.previewOpen = false;
    runtime.sourceMode = 'all';
    runtime.sourceClipId = clipId;
    ensureSourceDraft(clip, true);
    await renderAll(ctx, snap());
    ctx.setStatus('All: ' + clipId + ' — postavi IN/OUT.', 'ok');
    try {
      await QNC.api('POST', '/api/media-pool/timeline/build', {
        project_id: ctx.projectId,
        clip_id: clipId,
        frames: 10,
      });
    } catch (error) {
      ctx.setStatus('Timeline klipa: ' + (error?.message || error), 'err');
    }
    void refreshSourceAssets(ctx, clipId);
  }

  function setSourceMode(ctx, mode) {
    runtime.sourceMode = mode === 'all' ? 'all' : 'virtual';
    if (runtime.sourceMode === 'virtual') {
      stopSourceAssetPolling();
      sourceEditorElements().player?.pause?.();
      if (runtime.sourcePreviewActive) {
        runtime.sourcePreviewActive = false;
        runtime.previewOpen = false;
      }
    }
    renderAll(ctx, snap());
  }

  function setSourcePoint(ctx, edge) {
    const draft = runtime.sourceDraft;
    if (!draft || runtime.sourceMode !== 'all') return;
    const player = sourceEditorElements().player;
    const current = snapSourceSecond(
      player ? player.currentTime : draft.playhead_sec,
      draft.fps,
      draft.duration
    );
    draft.active_point = edge === 'out' ? 'out' : 'in';
    if (draft.active_point === 'out') draft.out_seconds = current;
    else draft.in_seconds = current;
    renderSourceTimeline(ctx, snap());
  }

  function nudgeSourcePoint(ctx, direction) {
    const draft = runtime.sourceDraft;
    if (!draft || runtime.sourceMode !== 'all') return;
    const key = draft.active_point === 'out' ? 'out_seconds' : 'in_seconds';
    draft[key] = snapSourceSecond(
      draft[key] + Number(direction || 0) / draft.fps,
      draft.fps,
      draft.duration
    );
    draft.playhead_sec = draft[key];
    const player = sourceEditorElements().player;
    if (player) {
      player.pause();
      player.currentTime = draft.playhead_sec;
    }
    renderSourceTimeline(ctx, snap());
  }

  async function toggleSourcePlayback(ctx) {
    const draft = runtime.sourceDraft;
    if (!draft || runtime.sourceMode !== 'all') {
      ctx?.setStatus?.('QStory All: prvo odaberi klip.', 'muted');
      return;
    }
    const player = prepareSourcePlayer(ctx, draft);
    if (!player) {
      ctx?.setStatus?.('QStory All: player nije dostupan.', 'err');
      return;
    }
    if (!player.paused) {
      player.pause();
      updateSourcePlaybackChrome();
      return;
    }
    runtime.sourcePreviewActive = true;
    runtime.previewLabel = 'QStory All · ' + draft.clip_id;
    runtime.previewOpen = true;
    setPreviewVideoMode('video');
    stopCoverPlayback(false);
    openPreviewForPlay();
    try {
      await player.play();
      ctx?.setStatus?.('QStory All play · Space pauza/nastavak', 'ok');
    } catch (error) {
      ctx?.setStatus?.('QStory All play: ' + (error?.message || error), 'err');
    }
    updateSourcePlaybackChrome();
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
      const result = await QNC.api('POST', '/api/media-pool/virtual-shot', {
        project_id: ctx.projectId,
        clip_id: draft.clip_id,
        in_seconds: draft.in_seconds,
        out_seconds: draft.out_seconds,
      });
      const shotId = String(result?.shot?.shot_id || result?.shot?.id || '').trim();
      if (!shotId) throw new Error('baza nije vratila virtualni kadar');
      let state;
      if (addToTimeline) {
        state = await writeAndReload(ctx, 'qstory.part.create', {
          kind: 'tonovi',
          virtual_shot_id: shotId,
        });
      } else {
        state = await readQStoryState(ctx);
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

  async function readQStoryState(ctx) {
    if (!hasProject(ctx)) {
      runtime.state = {};
      return runtime.state;
    }
    const state = await ctx.api.get('/state', { project_id: ctx.projectId });
    const poolSnapshot = await QNC.api(
      'GET',
      '/api/media-pool/clips?project_id=' + encodeURIComponent(ctx.projectId)
    );
    state.all_clips = Array.isArray(poolSnapshot?.clips) ? poolSnapshot.clips : [];
    state.filmstrip_clips = state.filmstrip_clips || {};
    const missing = collectClipIds(state).filter(
      (id) => !state.filmstrip_clips[id]?.filmstrip_frames?.length
    );
    if (missing.length) {
      await Promise.all(missing.map((id) => loadFilmstripForClip(ctx, state, id)));
    }
    runtime.state = state;
    QNC.qstoryVirtualRender?.setSnapshot?.(state, ctx.projectId);
    return runtime.state;
  }

  async function writeAndReload(ctx, actionId, body) {
    const next = await ctx.action(actionId, { project_id: ctx.projectId, ...(body || {}) });
    if (next && typeof next === 'object' && Array.isArray(next.parts)) {
      if (!Array.isArray(next.all_clips)) {
        next.all_clips = Array.isArray(runtime.state?.all_clips)
          ? runtime.state.all_clips
          : [];
      }
      next.filmstrip_clips = {
        ...(runtime.state?.filmstrip_clips || {}),
        ...(next.filmstrip_clips || {}),
      };
      const missing = collectClipIds(next).filter(
        (id) => !next.filmstrip_clips[id]?.filmstrip_frames?.length
      );
      if (missing.length) {
        await Promise.all(missing.map((id) => loadFilmstripForClip(ctx, next, id)));
      }
      runtime.state = next;
      return runtime.state;
    }
    return readQStoryState(ctx);
  }

  function mountComponents() {
    const roots = qstoryRoots();
    if (!roots.layout) {
      runtime.mounted = false;
      return false;
    }
    comp('qstory-tab-layout')?.mount?.(roots.layout, PLUGIN_CTX);
    comp('qstory-toolbar')?.mount?.(roots.toolbar, PLUGIN_CTX);
    comp('qstory-preview-overlay')?.mount?.(roots.preview, PLUGIN_CTX);
    comp('qstory-virtual-shots')?.mount?.(roots.shots, PLUGIN_CTX);
    runtime.mounted = qstoryComponentsMounted();
    if (!runtime.mounted) QNC.log('[QStory] komponente nisu potpuno montirane', 'err');
    return runtime.mounted;
  }

  function ensureMounted() {
    if (!q('[data-qnc-panel="qstory-tab-layout"]')) {
      runtime.mounted = false;
      return false;
    }
    if (runtime.mounted && qstoryComponentsMounted()) return true;
    return mountComponents();
  }

  async function selectVirtualShot(ctx, shotId) {
    const id = String(shotId || '').trim();
    if (!id || !hasProject(ctx)) return;
    try {
      const db = await writeAndReload(ctx, 'qstory.shot.select', { virtual_shot_id: id });
      const selectedId = String(db?.selected_shot_id || '').trim();
      if (selectedId !== id) {
        throw new Error('baza nije potvrdila odabrani virtualni kadar');
      }
      const shotsPanel = q('[data-qnc-panel="qstory-virtual-shots"]');
      comp('qstory-virtual-shots')?.update?.(shotsPanel, qstoryModel(ctx, db), {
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
    if (!qstoryTimelinesReady()) {
      QNC.log('[QStory] timeline slotovi nisu u DOM-u — preskacem render', 'err');
      return;
    }
    if (!fullyMounted) {
      QNC.log('[QStory] djelomican mount (toolbar/preview/shots) — timeline render nastavlja', 'warn');
    }
    const db = state != null ? state : await readQStoryState(ctx);
    if (
      runtime.selectedMarkerId &&
      !(db.markers || []).some(
        (marker) => String(marker.marker_id || '') === runtime.selectedMarkerId
      )
    ) {
      runtime.selectedMarkerId = '';
    }
    const model = qstoryModel(ctx, db);
    const virtualShotsPanel = q('[data-qnc-panel="qstory-virtual-shots"]');
    comp('qstory-tab-layout')?.update?.(q('[data-qnc-panel="qstory-tab-layout"]'), model, PLUGIN_CTX);
    comp('qstory-toolbar')?.update?.(q('[data-qnc-panel="qstory-toolbar"]'), model, PLUGIN_CTX);
    comp('qstory-preview-overlay')?.update?.(q('[data-qnc-panel="qstory-preview-overlay"]'), model, PLUGIN_CTX);
    await renderSegmentPanels(ctx, db);
    if (runtime.sourceMode === 'all') renderSourceTimeline(ctx, db);
    else renderVirtualTimeline(ctx, model);
    if (virtualShotsPanel) {
      comp('qstory-virtual-shots')?.update?.(virtualShotsPanel, model, {
        ...PLUGIN_CTX,
        onSelect: (shotId) => selectVirtualShot(ctx, shotId),
        onModeChange: (mode) => setSourceMode(ctx, mode),
        onSelectClip: (clip) => selectSourceClip(ctx, clip),
      });
    } else if (model.virtual_shots.length) {
      QNC.log('[QStory] qstory-virtual-shots panel nije pronadjen za ' + model.virtual_shots.length + ' kadrova', 'err');
    }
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
      const db = await writeAndReload(ctx, actionId, body);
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

  async function bindQStoryShortcuts(ctx) {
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
        add_marker: () => addMarkerAtPlayhead(ctx),
        add_marker_continue: () => addMarkerAtPlayhead(ctx),
        mark_in: () =>
          runtime.sourceMode === 'all' ? setSourcePoint(ctx, 'in') : markSegmentIo(ctx, 'in'),
        mark_out: () =>
          runtime.sourceMode === 'all' ? setSourcePoint(ctx, 'out') : markSegmentIo(ctx, 'out'),
        save_virtual_shot: () => {
          if (runtime.sourceMode === 'all') void saveSourceSelection(ctx, false);
        },
        overwrite_cover: () => createCoverFromSelectedSlot(ctx),
        add_off_segment: () => runMutation(ctx, 'qstory.part.create', { kind: 'offovi' }),
        add_ton_segment: () => runMutation(ctx, 'qstory.part.create', { kind: 'tonovi' }),
        play_pause: () =>
          runtime.sourceMode === 'all' ? toggleSourcePlayback(ctx) : togglePlayback(ctx),
        step_back_frame: () =>
          runtime.sourceMode === 'all' ? nudgeSourcePoint(ctx, -1) : nudgeSelectedMarker(ctx, -1),
        step_forward_frame: () =>
          runtime.sourceMode === 'all' ? nudgeSourcePoint(ctx, 1) : nudgeSelectedMarker(ctx, 1),
        delete_part: () => deleteSelectedPart(ctx),
        step_prev_part: () => selectRelativePart(ctx, -1),
        step_next_part: () => selectRelativePart(ctx, 1),
        close_player: () => {
          stopPlayback(ctx, false);
        },
      },
      {
        isActive: () => QNC.getActiveTab && QNC.getActiveTab() === 'qstoryboard',
        ignoreInputIds: [],
      }
    );
  }

  const app = QNC.createPluginApp({
    pluginId: 'qstory',
    tabId: 'qstoryboard',
    apiNamespace: '/api/qstory',
    snapshots: [],
    snapshotLoaders: {},
    listens: ['project:changed', 'keyboard-shortcuts:changed'],
  });

  app.lifecycle({
    onInit(ctx) {
      mountComponents();
      bindVirtualShotPointer(ctx);
      bindSourceEditorPointer(ctx);

      ctx.onShell('project:changed', () => {
        runtime.playheadByPart = {};
        runtime.globalPlayheadSec = 0;
        runtime.qstoryVideoKey = '';
        runtime.selectedMarkerId = '';
        runtime.sourceMode = 'all';
        runtime.sourceClipId = '';
        runtime.sourceDraft = null;
        runtime.sourcePreviewActive = false;
        stopSourceAssetPolling();
        stopPlayback(ctx, false);
        QNC.qstoryVirtualRender?.release?.();
        runtime.previewOpen = false;
        runtime.state = {};
      });

      ctx.onShell('keyboard-shortcuts:changed', async () => {
        await bindQStoryShortcuts(ctx);
        if (QNC.getActiveTab?.() === 'qstoryboard') {
          await renderAll(ctx);
        }
      });

      ctx.on('qstory.refresh', async () => {
        if (!hasProject(ctx)) return;
        try {
          const state = await readQStoryState(ctx);
          await renderAll(ctx, state);
        } catch (e) {
          ctx.setStatus('QStory: ' + e.message, 'err');
        }
      });

      ctx.on('qstory.part.create', async (ev) => {
        const kind = String(ev.payload?.kind || 'tonovi').trim();
        await runMutation(ctx, 'qstory.part.create', { kind });
      });

      ctx.on('qstory.part.delete', async (ev) => {
        const db = snap();
        const partId = String(ev.payload?.part_id || db.selected_part_id || '').trim();
        if (!partId) return;
        delete runtime.playheadByPart[partId];
        await runMutation(ctx, 'qstory.part.delete', { part_id: partId });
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
              syncPlayheadToSelectedPart(db, partId, 0);
            }
          }
        }
        await runMutation(ctx, 'qstory.part.select', { part_id: partId });
        renderAll(ctx);
      });

      ctx.on('qstory.shot.select', async (ev) => {
        const shotId = String(ev.payload?.virtual_shot_id || '').trim();
        if (!shotId) return;
        await selectVirtualShot(ctx, shotId);
      });

      ctx.on('qstory.marker_slot.select', async (ev) => {
        const slotId = String(ev.payload?.slot_id || '').trim();
        if (!slotId) return;
        await runMutation(ctx, 'qstory.marker_slot.select', { slot_id: slotId });
      });

      ctx.on('qstory.marker.delete', async (ev) => {
        const markerId = String(ev.payload?.marker_id || '').trim();
        if (!markerId) return;
        await runMutation(ctx, 'qstory.marker.delete', { marker_id: markerId });
      });

      ctx.on('qstory.marker.move', async (ev) => {
        const markerId = String(ev.payload?.marker_id || '').trim();
        const direction = String(ev.payload?.direction || '').trim();
        if (!markerId || !direction) return;
        await runMutation(ctx, 'qstory.marker.move', { marker_id: markerId, direction });
      });

      ctx.on('qstory.marker.update', async (ev) => {
        const markerId = String(ev.payload?.marker_id || '').trim();
        const timelineSec = Number(ev.payload?.timeline_sec);
        if (!markerId || !Number.isFinite(timelineSec)) return;
        await runMutation(ctx, 'qstory.marker.update', {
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
        await runMutation(ctx, 'qstory.cover.create', {
          slot_id: slotId,
          virtual_shot_id: shotId,
        });
      });

      ctx.on('qstory.cover.select', async (ev) => {
        const coverId = String(ev.payload?.cover_id || '').trim();
        if (!coverId) return;
        await runMutation(ctx, 'qstory.cover.select', { cover_id: coverId });
      });

      ctx.on('qstory.cover.delete', async (ev) => {
        const coverId = String(ev.payload?.cover_id || '').trim();
        if (!coverId) return;
        await runMutation(ctx, 'qstory.cover.delete', { cover_id: coverId });
      });

      ctx.on('qstory.play_toggle', () => {
        if (runtime.sourceMode === 'all') void toggleSourcePlayback(ctx);
        else void togglePlayback(ctx);
      });

      ctx.on('qstory.test', () => {
        if (runtime.sourceMode === 'all') void toggleSourcePlayback(ctx);
        else void togglePlayback(ctx);
      });

      ctx.on('qstory.commit', async () => {
        await runMutation(ctx, 'qstory.commit');
        ctx.setStatus('QStory GOTOVO: spremljeno u projekt.', 'ok');
      });

      ctx.on('qstory.preview.close', () => {
        if (runtime.sourcePreviewActive) {
          qstoryPlayer()?.pause?.();
          runtime.sourcePreviewActive = false;
          runtime.previewOpen = false;
          void renderAll(ctx);
          return;
        }
        stopPlayback(ctx, false);
      });

      ctx.on('qstory_main_timeline.seek', async (ev) => {
        const eventPartId = String(ev.payload?.part_id || '').trim();
        if (eventPartId === SOURCE_TIMELINE_ID && runtime.sourceMode === 'all') {
          const draft = runtime.sourceDraft;
          if (!draft) return;
          draft.playhead_sec = snapSourceSecond(
            ev.payload?.seconds != null
              ? Number(ev.payload.seconds)
              : Number(ev.payload?.ratio || 0) * draft.duration,
            draft.fps,
            draft.duration
          );
          const player = sourceEditorElements().player;
          if (player) {
            player.pause();
            player.currentTime = draft.playhead_sec;
          }
          updateSourcePlaybackChrome();
          return;
        }
        const db = snap();
        runtime.selectedMarkerId = '';
        const ratio = Math.max(0, Math.min(1, Number(ev.payload?.ratio) || 0));
        const partId = eventPartId;
        if (runtime.playing) stopPlayback(ctx, true);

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

      ctx.on('qstory_main_timeline.slot.select', async (ev) => {
        const slotId = String(ev.payload?.slot_id || '').trim();
        if (!slotId) return;
        await runMutation(ctx, 'qstory.marker_slot.select', { slot_id: slotId });
      });

      ctx.on('qstory_main_timeline.cover.select', async (ev) => {
        const coverId = String(ev.payload?.cover_id || '').trim();
        if (!coverId) return;
        await runMutation(ctx, 'qstory.cover.select', { cover_id: coverId });
      });

      ctx.on('qstory_main_timeline.marker.select', async (ev) => {
        const db = snap();
        const markerId = String(ev.payload?.marker_id || '').trim();
        const marker = (db.markers || []).find((item) => String(item.marker_id || '') === markerId);
        if (!marker) return;
        if (Number(marker.timeline_sec || 0) < 0.001) {
          runtime.selectedMarkerId = '';
          ctx.setStatus('Početni M marker je zaključan.', 'err');
        } else {
          runtime.selectedMarkerId = markerId;
          ctx.setStatus('M marker odabran — pomakni ga tipkama ← i →.', 'ok');
        }
        await selectTimelineSecond(ctx, db, Number(marker.timeline_sec || 0));
      });

      ctx.on('qstory_main_timeline.segment.select', async (ev) => {
        const partId = String(ev.payload?.part_id || '').trim();
        if (!partId || partId === '__qstory_virtual__') return;
        const db = snap();
        syncPlayheadToSelectedPart(db, partId, 0);
        if (partId !== db.selected_part_id) {
          await runMutation(ctx, 'qstory.part.select', { part_id: partId });
        } else {
          renderAll(ctx);
        }
      });

      ctx.on('qstory_main_timeline.delete', async (ev) => {
        const db = snap();
        const partId = String(ev.payload?.id || ev.payload?.part_id || db.selected_part_id || '').trim();
        if (!partId || partId === '__qstory_virtual__') return;
        delete runtime.playheadByPart[partId];
        await runMutation(ctx, 'qstory.part.delete', { part_id: partId });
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
            renderAll(ctx);
            return;
          }
          cursor += span;
        }
      });

      bindQStoryShortcuts(ctx);

      QNC.log('[QStory] DB-first timeline v' + TIMELINE_STRUCTURE_V, 'ok');
    },

    async onShow(ctx) {
      bindVirtualShotPointer(ctx);
      bindSourceEditorPointer(ctx);
      if (!hasProject(ctx)) {
        ctx.setStatus('Prvo otvori projekt na Project tabu.', 'err');
        await renderAll(ctx);
        return;
      }
      runtime.busy = false;
      ensureMounted();
      const toolbar = q('[data-qnc-panel="qstory-toolbar"]');
      comp('qstory-toolbar')?.mount?.(toolbar, PLUGIN_CTX);
      await bindQStoryShortcuts(ctx);
      try {
        const state = await readQStoryState(ctx);
        await renderAll(ctx, state);
      } catch (e) {
        ctx.setStatus('QStory: ' + e.message, 'err');
      }
    },

    onDestroy(ctx) {
      runtime.mounted = false;
      stopPlayback(ctx, false);
      stopSourceAssetPolling();
      const sourcePlayer = sourceEditorElements().player;
      if (sourcePlayer) {
        sourcePlayer.pause();
        sourcePlayer.removeAttribute('src');
        try {
          sourcePlayer.load();
        } catch (_) {}
      }
      if (unbindVirtualShotPointer) unbindVirtualShotPointer();
      if (unbindSourceEditorPointer) unbindSourceEditorPointer();
      if (unbindQStoryShortcuts) {
        unbindQStoryShortcuts();
        unbindQStoryShortcuts = null;
      }
      ctx.teardown();
    },
  });

  app.register();
})(window.QNC);
