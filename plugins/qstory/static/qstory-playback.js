/** QStory — virtual timeline playback (video, cover, audio mix). */
window.QNC = window.QNC || {};

(function (QNC) {
  function create(deps) {
    const runtime = deps.runtime;
    const snap = deps.snap;
    const panel = deps.panel;
    const q = deps.q;
    const comp = deps.comp;
    const pluginCtx = deps.pluginCtx;
    const render = deps.render;

    const partSpan = deps.partSpan;
    const partInSec = deps.partInSec;
    const partOutSec = deps.partOutSec;
    const partFps = deps.partFps;
    const isOffPart = deps.isOffPart;

    const buildQStoryPlayPlaylist = deps.buildQStoryPlayPlaylist;
    const playlistDuration = deps.playlistDuration;
    const locateOnVirtualTimeline = deps.locateOnVirtualTimeline;
    const coverAtSegmentLocal = deps.coverAtSegmentLocal;
    const segmentForPart = deps.segmentForPart;

    const applyLocalPlayhead = deps.applyLocalPlayhead;
    const applyLocalPlayheadSegment = deps.applyLocalPlayheadSegment;
    const applyVirtualPlayhead = deps.applyVirtualPlayhead;
    const setPlayhead = deps.setPlayhead;
    const partTimelineWindow = deps.partTimelineWindow;
    const globalPlayheadSec = deps.globalPlayheadSec;

    const coverLoadPromises = new WeakMap();
    const qstoryAudioMix = {
      context: null,
      merger: null,
      nodes: new WeakMap(),
      entries: new Set(),
      mode: 'source',
    };

    function virtualStreamUrl(clipId, projectId, inFrame, outFrame, fps) {
      const rate = Math.max(1, Number(fps) || 25);
      const first = Math.max(0, Math.round(Number(inFrame) || 0));
      const last = Math.max(first + 1, Math.round(Number(outFrame) || first + 1));
      return (
        '/api/qstory/virtual-stream?project_id=' +
        encodeURIComponent(projectId || '') +
        '&clip_id=' +
        encodeURIComponent(clipId || '') +
        '&in_frame=' +
        encodeURIComponent(first) +
        '&out_frame=' +
        encodeURIComponent(last) +
        '&fps=' +
        encodeURIComponent(rate)
      );
    }

    function partStreamKey(part) {
      return [
        String(part?.part_id || ''),
        String(part?.clip_id || ''),
        String(part?.in_frame ?? ''),
        String(part?.out_frame ?? ''),
        String(part?.fps ?? ''),
      ].join('|');
    }

    function partStreamUrl(part, projectId) {
      const fps = partFps(part);
      const inFrame = Number.isFinite(Number(part?.in_frame))
        ? Number(part.in_frame)
        : Math.round(partInSec(part) * fps);
      const outFrame = Number.isFinite(Number(part?.out_frame))
        ? Number(part.out_frame)
        : Math.round(partOutSec(part) * fps);
      return virtualStreamUrl(part?.clip_id, projectId, inFrame, outFrame, fps);
    }

    function coverStreamUrl(cover, projectId) {
      const fps = Math.max(1, Number(cover?.fps) || 25);
      const inFrame = Number.isFinite(Number(cover?.in_frame))
        ? Number(cover.in_frame)
        : Math.round((Number(cover?.in_seconds) || 0) * fps);
      const outFrame = Number.isFinite(Number(cover?.out_frame))
        ? Number(cover.out_frame)
        : Math.max(inFrame + 1, Math.round((Number(cover?.out_seconds) || 0) * fps));
      return virtualStreamUrl(cover?.clip_id, projectId, inFrame, outFrame, fps);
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
      render.renderAll(ctx);
    }

    async function prepareQStoryVideo(ctx, part, token, projectId, opts) {
      const activePlayer = qstoryPlayer();
      if (!activePlayer || !part?.clip_id) return null;
      const pid = String(projectId || snap().project_id || ctx.projectId || '').trim();
      const clipKey = partStreamKey(part);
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
      const url = partStreamUrl(part, pid);
      player.src = url;
      console.log('[QStory] video load →', url);
      try {
        player.load();
      } catch (_) {}
      const ready = await waitPlayerReady(player, token);
      if (ready) {
        console.log(
          '[QStory] video spreman, readyState=' + player.readyState + ', duration=' + player.duration
        );
        if (opts?.preloadOnly) {
          await seekQStoryVideo(part, 0, player);
        }
      } else if (token === runtime.playToken) {
        const code = player.error?.code;
        const msg =
          'QStory play: medij za klip ' +
          String(part.clip_id || '') +
          ' nije moguće otvoriti' +
          (code ? ' (error ' + code + ')' : '') +
          '.';
        console.warn('[QStory] ' + msg, {
          url,
          clip_id: part.clip_id,
          pid,
          readyState: player.readyState,
          error: player.error,
        });
        ctx.setStatus(msg, 'err');
      }
      return ready ? player : null;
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
      try {
        const t = Math.max(0, Math.min(partSpan(part), Number(localSec) || 0));
        if (seek !== false && Math.abs(Number(player.currentTime || 0) - t) > 0.04) {
          player.currentTime = t;
        }
        player.classList.remove('qstory-play-video-hidden');
        if (shouldPlay && player.paused)
          player.play().catch((e) => reportQStoryPlayError(ctx, 'player.play() odbijen', e, player));
        if (!shouldPlay && !player.paused) player.pause();
      } catch (_) {}
    }

    function syncOffSegmentAudio(ctx, part, localSec, shouldPlay, seek) {
      const player = qstoryPlayer();
      if (!player || !part?.clip_id) return;
      player.classList.add('qstory-play-video-hidden');
      try {
        const t = Math.max(0, Math.min(partSpan(part), Number(localSec) || 0));
        if (seek !== false && Math.abs(Number(player.currentTime || 0) - t) > 0.04) {
          player.currentTime = t;
        }
        if (shouldPlay && player.paused)
          player.play().catch((e) => reportQStoryPlayError(ctx, 'Off audio play odbijen', e, player));
        else if (!shouldPlay && !player.paused) player.pause();
      } catch (_) {}
    }

    function syncOffSegmentPlayback(ctx, segment, localSec, shouldPlay, token, opts) {
      if (!segment?.part || !isOffPart(segment.part)) return;
      const part = segment.part;
      const seekMedia = opts?.seekMedia !== false;
      const blank = qstoryOffBlank();
      const activeCover = coverAtSegmentLocal(segment, localSec);

      if (opts?.syncCover !== false) {
        syncCoverPlayback(ctx, segment, token, localSec, { seek: seekMedia });
      }

      if (activeCover?.clip_id) {
        if (blank) blank.hidden = true;
      } else {
        if (seekMedia) stopCoverPlayback(false);
        if (blank) blank.hidden = false;
      }

      if (part.clip_id) {
        const player = qstoryPlayer();
        const clipKey = partStreamKey(part);
        if (player && runtime.qstoryVideoKey !== clipKey) {
          void prepareQStoryVideo(ctx, part, token, segment.project_id).then((ok) => {
            if (ok && token === runtime.playToken)
              syncOffSegmentAudio(ctx, part, localSec, shouldPlay, true);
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
        'QStory play · ' +
        (isOffPart(part) ? 'Off' : part.clip_id || '') +
        ' · ' +
        (part.duration_label || '');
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
      const previewPanel = q('[data-qnc-panel="qstory-preview-overlay"]');
      if (previewPanel) previewPanel.hidden = false;
      const labelEl = previewPanel?.querySelector?.('[data-qnc-slot="preview-label"]');
      if (labelEl) labelEl.textContent = runtime.previewLabel || '—';
    }

    function ensurePlaybackReady(ctx) {
      render.ensureMounted();
      const preview = q('[data-qnc-panel="qstory-preview-overlay"]');
      if (preview && comp('qstory-preview-overlay')?.mount) {
        comp('qstory-preview-overlay').mount(preview, pluginCtx);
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
        const clipKey = partStreamKey(part);
        if (runtime.qstoryVideoKey !== clipKey) {
          const ok = await prepareQStoryVideo(ctx, part, token, segment.project_id);
          if (!ok || token !== runtime.playToken) return false;
        }
        if (shouldPlay) return startPreparedQStoryMedia(ctx, part, localSec, true);
        syncOffSegmentAudio(ctx, part, localSec, false, seek);
        return true;
      }
      if (!part.clip_id) return true;
      const clipKey = partStreamKey(part);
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
      await ensureQStoryAudioMix('story');
      QNC.qstoryVirtualRender?.setSnapshot?.(db, ctx.projectId);
      void Promise.resolve(QNC.qstoryVirtualRender?.prepareFromSnapshot?.(db, ctx.projectId)).catch(
        (e) => {
          QNC.log?.('[QStory virtual playlist] ' + (e?.message || e), 'warn');
        }
      );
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
      render.updatePlaybackChrome(ctx, db);

      const mediaReady = await syncSegmentMedia(ctx, segment, localSec, token, {
        play: true,
        seek: true,
      });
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
      const playheadUiFps = 25;

      const tick = (ts) => {
        if (token !== runtime.playToken || !runtime.playing) return;

        if (!runtime.paused) {
          if (lastTs == null) lastTs = ts;
          virtualSec += (ts - lastTs) / 1000;
          lastTs = ts;

          if (virtualSec >= duration - 0.001) {
            applyVirtualPlayhead(playlist, duration);
            render.renderTimelinePlayheads(ctx, snap());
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
            void prepareQStoryVideo(ctx, nextSegment.part, token, nextSegment.project_id, {
              preloadOnly: true,
            });
          }

          const partId = String(part.part_id || '');
          if (partId !== lastSyncPartId) {
            lastSyncPartId = partId;
            lastCoverId = '';
            onQStoryPartBoundary(ctx, segment, token);
            void syncSegmentMedia(ctx, segment, localSec, token, { play: true, seek: true });
          } else if (isOffPart(part)) {
            syncOffSegmentPlayback(ctx, segment, localSec, true, token, {
              seekMedia: false,
              syncCover: false,
            });
          } else if (part.clip_id) {
            const activeKey = qstoryPlayer()?.dataset.qstoryVideoKey || '';
            const expectedKey = partStreamKey(part);
            if (activeKey === expectedKey) {
              syncQStoryVideo(ctx, part, localSec, true, false);
            }
          }

          applyVirtualPlayhead(playlist, virtualSec);
          const renderedFrame = Math.floor(virtualSec * playheadUiFps + 0.0001);
          if (renderedFrame !== lastRenderedFrame) {
            lastRenderedFrame = renderedFrame;
            render.renderTimelinePlayheads(ctx, snap(), { onlyPartId: partId });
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
      const wrap = player.closest?.('.qstory-play-video-wrap');
      if (wrap && player.videoWidth > 0 && player.videoHeight > 0) {
        wrap.style.aspectRatio = player.videoWidth + ' / ' + player.videoHeight;
      }
      runtime.preparedQStoryPlayer = player;
    }

    function qstoryCoverPlayers() {
      return Array.from(
        (panel() || document).querySelectorAll(
          '[data-qnc-ref="cover-player"], [data-qnc-ref="cover-player-buffer"]'
        )
      );
    }

    function qstoryCoverPlayer() {
      const players = qstoryCoverPlayers();
      return (
        players.find((player) => player.dataset.qncQStoryCoverActive === '1') ||
        players[0] ||
        null
      );
    }

    function standbyQStoryCoverPlayer() {
      const active = qstoryCoverPlayer();
      return qstoryCoverPlayers().find((player) => player !== active) || active;
    }

    function applyQStoryAudioMode(mode) {
      qstoryAudioMix.mode = mode === 'story' ? 'story' : 'source';
      qstoryAudioMix.entries.forEach((entry) => {
        const main = entry.role === 'main';
        const story = qstoryAudioMix.mode === 'story';
        entry.gainA1.gain.value = main ? 1 : 0;
        entry.gainA2.gain.value = story ? (main ? 0 : 1) : main ? 1 : 0;
      });
    }

    function routeQStoryAudioElement(element, role) {
      const context = qstoryAudioMix.context;
      const merger = qstoryAudioMix.merger;
      if (!context || !merger || !element || qstoryAudioMix.nodes.has(element)) return;
      try {
        const source = context.createMediaElementSource(element);
        const splitter = context.createChannelSplitter(2);
        const gainA1 = context.createGain();
        const gainA2 = context.createGain();
        source.connect(splitter);
        splitter.connect(gainA1, 0);
        splitter.connect(gainA2, 1);
        gainA1.connect(merger, 0, 0);
        gainA2.connect(merger, 0, 1);
        const entry = { element, role, source, splitter, gainA1, gainA2 };
        qstoryAudioMix.nodes.set(element, entry);
        qstoryAudioMix.entries.add(entry);
        element.muted = false;
      } catch (_) {
        if (role === 'cover') element.muted = true;
      }
    }

    async function ensureQStoryAudioMix(mode) {
      const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextCtor) return false;
      if (!qstoryAudioMix.context || qstoryAudioMix.context.state === 'closed') {
        const context = new AudioContextCtor();
        const merger = context.createChannelMerger(2);
        merger.channelInterpretation = 'discrete';
        merger.connect(context.destination);
        qstoryAudioMix.context = context;
        qstoryAudioMix.merger = merger;
        qstoryAudioMix.nodes = new WeakMap();
        qstoryAudioMix.entries = new Set();
      }
      qstoryPlayers().forEach((player) => routeQStoryAudioElement(player, 'main'));
      qstoryCoverPlayers().forEach((player) => routeQStoryAudioElement(player, 'cover'));
      applyQStoryAudioMode(mode);
      if (qstoryAudioMix.context.state === 'suspended') {
        try {
          await qstoryAudioMix.context.resume();
        } catch (_) {}
      }
      return qstoryAudioMix.context.state === 'running';
    }

    function releaseQStoryAudioMix() {
      qstoryAudioMix.entries.forEach((entry) => {
        try {
          entry.source.disconnect();
          entry.splitter.disconnect();
          entry.gainA1.disconnect();
          entry.gainA2.disconnect();
        } catch (_) {}
      });
      try {
        qstoryAudioMix.merger?.disconnect();
        void qstoryAudioMix.context?.close();
      } catch (_) {}
      qstoryAudioMix.context = null;
      qstoryAudioMix.merger = null;
      qstoryAudioMix.nodes = new WeakMap();
      qstoryAudioMix.entries = new Set();
      qstoryAudioMix.mode = 'source';
    }

    function coverSourceKey(cover) {
      return [
        String(cover?.cover_id || ''),
        String(cover?.clip_id || ''),
        String(cover?.virtual_shot_id || ''),
        String(cover?.in_frame ?? cover?.in_seconds ?? ''),
        String(cover?.out_frame ?? cover?.out_seconds ?? ''),
      ].join('|');
    }

    function liveSegmentLocal(segment, fallback) {
      const ratio = Number(runtime.playheadByPart?.[segment?.part_id]);
      if (Number.isFinite(ratio)) {
        return Math.max(0, Math.min(segment.span, ratio * segment.span));
      }
      return Math.max(0, Number(fallback) || 0);
    }

    function nextCoverForPreload(segment, localSec, leadSec) {
      const t = Math.max(0, Number(localSec) || 0);
      const lead = Math.max(0, Number(leadSec) || 0);
      return (
        (segment?.covers || [])
          .filter(
            (cover) =>
              cover.clip_id && cover.local_start > t + 0.001 && cover.local_start <= t + lead
          )
          .sort((a, b) => a.local_start - b.local_start)[0] || null
      );
    }

    function activateQStoryCoverPlayer(player) {
      if (!player) return;
      qstoryCoverPlayers().forEach((candidate) => {
        const active = candidate === player;
        candidate.dataset.qncQStoryCoverActive = active ? '1' : '0';
        candidate.hidden = !active;
        if (!active && !candidate.paused) candidate.pause();
      });
      const wrap = player.closest?.('.qstory-play-video-wrap');
      if (wrap) wrap.classList.add('qstory-cover-active');
    }

    function stopCoverPlayback(clearSource) {
      const wrap = qstoryCoverPlayers()[0]?.closest?.('.qstory-play-video-wrap');
      if (wrap) wrap.classList.remove('qstory-cover-active');
      qstoryCoverPlayers().forEach((coverPlayer, index) => {
        coverPlayer.pause();
        coverPlayer.hidden = true;
        coverPlayer.dataset.qncQStoryCoverActive = index === 0 ? '1' : '0';
        if (clearSource) {
          coverPlayer.removeAttribute('src');
          coverPlayer.dataset.coverId = '';
          coverPlayer.dataset.coverSourceKey = '';
          try {
            coverPlayer.load();
          } catch (_) {}
        }
      });
    }

    function prepareCoverPlayer(player, cover, segment, token) {
      if (!player || !cover?.clip_id) return Promise.resolve(null);
      const key = coverSourceKey(cover);
      if (
        player.dataset.coverSourceKey === key &&
        player.readyState >= 2 &&
        !player.error
      ) {
        return Promise.resolve(player);
      }
      const existing = coverLoadPromises.get(player);
      if (player.dataset.coverSourceKey === key && existing) return existing;

      const loading = (async () => {
        player.pause();
        player.hidden = true;
        player.dataset.coverId = String(cover.cover_id || '');
        player.dataset.coverSourceKey = key;
        player.src = coverStreamUrl(cover, segment.project_id);
        try {
          player.load();
        } catch (_) {}
        const ready = await waitPlayerReady(player, token);
        if (!ready || player.dataset.coverSourceKey !== key) return null;
        try {
          player.currentTime = 0;
        } catch (_) {}
        return player;
      })();
      coverLoadPromises.set(player, loading);
      void loading.finally(() => {
        if (coverLoadPromises.get(player) === loading) {
          coverLoadPromises.delete(player);
        }
      });
      return loading;
    }

    function syncReadyCoverPlayer(ctx, player, cover, segment, localSec, allowSeek) {
      if (!player || !cover) return;
      const fps = Math.max(1, Number(cover.fps) || 25);
      const sourceStart = 0;
      const frameSpan = Math.max(
        0,
        (Number(cover.out_frame) || 0) - (Number(cover.in_frame) || 0)
      );
      const secondsSpan = Math.max(
        0,
        (Number(cover.out_seconds) || 0) - (Number(cover.in_seconds) || 0)
      );
      const sourceSpan = Math.max(1 / fps, frameSpan > 0 ? frameSpan / fps : secondsSpan);
      const sourceEnd = sourceSpan;
      const sourceOffset = Math.max(0, Number(cover.source_offset) || 0);
      const elapsed = sourceOffset + Math.max(0, localSec - cover.local_start);
      const desiredSec = elapsed % sourceSpan;
      const currentSec = Number(player.currentTime || 0);
      const tolerance = Math.max(0.08, 2 / fps);
      const reachedVirtualOut =
        player.ended ||
        currentSec >= sourceEnd - 0.5 / fps ||
        currentSec < sourceStart - tolerance;
      if (
        (allowSeek || reachedVirtualOut) &&
        Math.abs(currentSec - desiredSec) > tolerance
      ) {
        try {
          player.currentTime = desiredSec;
        } catch (_) {}
      }
      activateQStoryCoverPlayer(player);
      if (!runtime.paused && (player.paused || player.ended)) {
        player
          .play()
          .catch((e) => ctx.setStatus('QStory pokrivanje: ' + (e?.message || e), 'err'));
      }
    }

    function preloadUpcomingCover(segment, localSec, token) {
      const upcoming = nextCoverForPreload(segment, localSec, 1.25);
      if (!upcoming) return;
      const key = coverSourceKey(upcoming);
      const loaded = qstoryCoverPlayers().find(
        (player) => player.dataset.coverSourceKey === key && player.readyState >= 2
      );
      if (loaded) return;
      const standby = standbyQStoryCoverPlayer();
      if (!standby || !standby.hidden) return;
      void prepareCoverPlayer(standby, upcoming, segment, token);
    }

    function syncCoverPlayback(ctx, segment, token, localSec, opts) {
      if (!segment?.part || !qstoryCoverPlayers().length) return;
      const allowSeek = opts?.seek !== false;
      const resolvedLocal = Math.max(0, Number(localSec) || 0);
      const desiredCover = coverAtSegmentLocal(segment, resolvedLocal);
      if (!desiredCover?.clip_id) {
        stopCoverPlayback(false);
        const upcoming = nextCoverForPreload(segment, resolvedLocal, 1.25);
        if (upcoming) {
          void prepareCoverPlayer(standbyQStoryCoverPlayer(), upcoming, segment, token);
        }
        return;
      }

      const desiredKey = coverSourceKey(desiredCover);
      const readyPlayer = qstoryCoverPlayers().find(
        (player) =>
          player.dataset.coverSourceKey === desiredKey &&
          player.readyState >= 2 &&
          !player.error
      );
      if (readyPlayer) {
        syncReadyCoverPlayer(ctx, readyPlayer, desiredCover, segment, resolvedLocal, allowSeek);
        preloadUpcomingCover(segment, resolvedLocal, token);
        return;
      }

      const target =
        qstoryCoverPlayers().find((player) => player.dataset.coverSourceKey === desiredKey) ||
        standbyQStoryCoverPlayer();
      void prepareCoverPlayer(target, desiredCover, segment, token).then((prepared) => {
        if (!prepared || token !== runtime.playToken || !runtime.playing) return;
        const liveLocal = liveSegmentLocal(segment, resolvedLocal);
        const liveCover = coverAtSegmentLocal(segment, liveLocal);
        if (coverSourceKey(liveCover) !== desiredKey) return;
        syncReadyCoverPlayer(ctx, prepared, desiredCover, segment, liveLocal, true);
        preloadUpcomingCover(segment, liveLocal, token);
      });
    }

    function clearPlayTimer() {
      if (runtime.playTimer) {
        cancelAnimationFrame(runtime.playTimer);
        clearInterval(runtime.playTimer);
        runtime.playTimer = null;
      }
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
      applyQStoryAudioMode('source');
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
        void render.renderAll(ctx);
      } else {
        render.updatePlaybackChrome(ctx, snap());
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
        const timer = setTimeout(() => done(player.readyState >= 2), 30000);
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
              syncOffSegmentPlayback(ctx, segment, localSec, true, runtime.playToken, {
                seekMedia: true,
              });
            }
          } else if (part && !isOffPart(part) && part.clip_id) {
            const localSec = (runtime.playheadByPart[part.part_id] || 0) * partSpan(part);
            await seekQStoryVideo(part, localSec);
            syncQStoryVideo(ctx, part, localSec, true, false);
            const coverPlayer = qstoryCoverPlayer();
            if (coverPlayer && !coverPlayer.hidden) {
              await coverPlayer
                .play()
                .catch((e) => ctx.setStatus('QStory pokrivanje: ' + (e?.message || e), 'err'));
            }
          }
          if (part) updatePlaybackUi(ctx, part, runtime.playheadByPart[part.part_id] || 0);
          else render.updatePlaybackChrome(ctx, db);
          ctx.setStatus('QStory play · Space pauza/nastavak', 'ok');
          return;
        }
        runtime.paused = true;
        player?.pause();
        qstoryCoverPlayer()?.pause();
        ctx.setStatus('QStory pauza · Space nastavak', 'muted');
        render.updatePlaybackChrome(ctx, snap());
        return;
      }
      await startPlayback(ctx);
    }

    function updatePlaybackUi(ctx, part, ratio) {
      const db = snap();
      if (part?.part_id && Number.isFinite(ratio)) {
        setPlayhead(part.part_id, ratio, db);
      }
      render.updatePlaybackChrome(ctx, db);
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
      const target = Math.max(0, Math.min(partSpan(part), Number(localSec) || 0));
      try {
        player.pause();
        player.currentTime = target;
      } catch (_) {
        return false;
      }
      return waitVideoAt(player, target);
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
      try {
        player.currentTime = Math.max(0, Math.min(partSpan(part), Number(localSec) || 0));
      } catch (_) {}
    }

    return Object.freeze({
      qstoryPlayer,
      qstoryPlayers,
      activateQStoryPlayer,
      ensurePlaybackReady,
      stopCoverPlayback,
      setPreviewVideoMode,
      openPreviewForPlay,
      ensureQStoryAudioMix,
      releaseQStoryAudioMix,
      seekPreviewPlayer,
      seekQStoryVideo,
      startPlayback,
      togglePlayback,
      stopPlayback,
      updatePlaybackUi,
    });
  }

  QNC.qstoryPlayback = Object.freeze({ create });
})(window.QNC);
