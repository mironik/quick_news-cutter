/** QStory — All source editor: draft IN/OUT, timeline render, asset polling, preview play. */
window.QNC = window.QNC || {};

(function (QNC) {
  function create(deps) {
    const runtime = deps.runtime;
    const snap = deps.snap;
    const q = deps.q;
    const comp = deps.comp;
    const qstoryRoots = deps.qstoryRoots;
    const pluginCtx = deps.pluginCtx;
    const viewModels = deps.viewModels;
    const secondsToTc = deps.secondsToTc;
    const sourceTimelineId = deps.sourceTimelineId;

    const renderAll = deps.renderAll;
    const updateTransportPlayState = deps.updateTransportPlayState;

    const qstoryPlayer = deps.qstoryPlayer;
    const qstoryPlayers = deps.qstoryPlayers;
    const activateQStoryPlayer = deps.activateQStoryPlayer;
    const ensurePlaybackReady = deps.ensurePlaybackReady;
    const stopCoverPlayback = deps.stopCoverPlayback;
    const setPreviewVideoMode = deps.setPreviewVideoMode;
    const openPreviewForPlay = deps.openPreviewForPlay;
    const ensureQStoryAudioMix = deps.ensureQStoryAudioMix;

    if (!viewModels || !renderAll || !qstoryPlayer) {
      console.error('[QStory] qstorySourceMode: obavezni deps nedostaju');
      return null;
    }

    function sourceClipDuration(clip) {
      return Math.max(
        0,
        Number(
          clip?.duration_sec ||
            clip?.duration_seconds ||
            clip?.timeline_duration_sec ||
            clip?.media_probe?.duration_sec ||
            0
        )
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
          active_point: '',
        };
      } else {
        runtime.sourceDraft.fps = fps;
        runtime.sourceDraft.duration = duration;
        runtime.sourceDraft.in_seconds = snapSourceSecond(
          runtime.sourceDraft.in_seconds,
          fps,
          duration
        );
        runtime.sourceDraft.out_seconds = snapSourceSecond(
          runtime.sourceDraft.out_seconds,
          fps,
          duration
        );
        runtime.sourceDraft.playhead_sec = snapSourceSecond(
          runtime.sourceDraft.playhead_sec,
          fps,
          duration
        );
      }
      return runtime.sourceDraft;
    }

    function sourceEditorElements() {
      const root = q('[data-qnc-panel="qstory-source-editor"]');
      return {
        root,
        player: root ? qstoryPlayer() : null,
      };
    }

    function updateSourcePlaybackChrome() {
      const draft = runtime.sourceDraft;
      const controls = sourceEditorElements();
      if (!draft || !controls.root) return;
      const player = controls.player;
      const playhead = player ? Number(player.currentTime || draft.playhead_sec) : draft.playhead_sec;
      draft.playhead_sec = snapSourceSecond(playhead, draft.fps, draft.duration);
      updateTransportPlayState(!!(player && !player.paused));
      comp('qstory-source-editor')?.updatePlayback?.(
        controls.root,
        {
          part_id: sourceTimelineId,
          playhead_ratio: draft.duration > 0 ? draft.playhead_sec / draft.duration : 0,
          playhead_sec: draft.playhead_sec,
          playhead_tc: secondsToTc(draft.playhead_sec, draft.fps),
          playing: !!(player && !player.paused),
          focused: true,
          show_playhead: true,
        },
        pluginCtx
      );
    }

    function sourceTimelineModel(ctx, db, clip) {
      const draft = ensureSourceDraft(clip, false);
      if (!draft) return null;
      const duration = draft.duration;
      const fps = draft.fps;
      const filmstrip = db?.filmstrip_clips?.[draft.clip_id] || {};
      const frames =
        Array.isArray(clip?.filmstrip_frames) && clip.filmstrip_frames.length
          ? clip.filmstrip_frames
          : Array.isArray(filmstrip?.filmstrip_frames)
            ? filmstrip.filmstrip_frames
            : [];
      const inLabel = secondsToTc(draft.in_seconds, fps);
      const outLabel = secondsToTc(draft.out_seconds, fps);
      const shortcuts = viewModels.qstoryShortcutLabels('qstoryboard');
      return {
        part_id: sourceTimelineId,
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
        in_out_ranges: [
          {
            id: draft.clip_id + ':source-selection',
            kind: 'active',
            left_pct: duration > 0 ? (draft.in_seconds / duration) * 100 : 0,
            width_pct:
              duration > 0 ? ((draft.out_seconds - draft.in_seconds) / duration) * 100 : 0,
            in_label: inLabel,
            out_label: outLabel,
            active_edge:
              runtime.activeIoTarget?.scope === 'source' ? runtime.activeIoTarget.edge : '',
          },
        ],
        labels: {
          empty: draft.clip_id,
          audio_1: 'Audio 1',
          audio_2: 'Audio 2',
          in_shortcut: shortcuts.in,
          out_shortcut: shortcuts.out,
        },
      };
    }

    function bindSourcePlayer(player, ctx) {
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
        renderSourceTimeline(ctx, snap());
      });
    }

    function prepareSourcePlayer(ctx, draft) {
      if (!ctx || !draft || !ensurePlaybackReady(ctx)) return null;
      const player = qstoryPlayer();
      if (!player) return null;
      bindSourcePlayer(player, ctx);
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
          '/api/qstory/media?project_id=' +
          encodeURIComponent(ctx.projectId) +
          '&clip_id=' +
          encodeURIComponent(draft.clip_id) +
          '&duration_sec=' +
          encodeURIComponent(draft.duration) +
          '&chunk_sec=10';
        try {
          player.load();
          if (player.readyState >= 1) player.currentTime = draft.playhead_sec;
        } catch (_) {}
      }
      return player;
    }

    function renderSourceTimeline(ctx, db) {
      const col = qstoryRoots().virtualTimelineCol;
      if (!col || runtime.sourceMode !== 'all') return;
      const clip = sourceClipById(db, runtime.sourceClipId);
      if (!clip) {
        comp('qstory-source-editor')?.update?.(
          col,
          {
            empty: true,
            empty_text: 'All je aktivan — odaberi klip za IN/OUT i brzo dodavanje u QStory.',
          },
          pluginCtx
        );
        col.dataset.sourceMode = 'all';
        return;
      }
      const draft = ensureSourceDraft(clip, false);
      const player = prepareSourcePlayer(ctx, draft);
      col.dataset.sourceMode = 'all';
      comp('qstory-source-editor')?.update?.(
        col,
        {
          empty: false,
          clip_label: draft.clip_id,
          in_label: secondsToTc(draft.in_seconds, draft.fps),
          out_label: secondsToTc(draft.out_seconds, draft.fps),
          duration_label: secondsToTc(
            Math.max(0, draft.out_seconds - draft.in_seconds),
            draft.fps
          ),
          timeline: sourceTimelineModel(ctx, db, clip),
        },
        pluginCtx
      );
      if (player && player.dataset.qstorySourceClipId !== draft.clip_id) {
        player.dataset.qstorySourceClipId = draft.clip_id;
      }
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
            '/api/qstory/filmstrip?project_id=' +
              encodeURIComponent(ctx.projectId) +
              '&clip_id=' +
              encodeURIComponent(clipId)
          ),
          QNC.api(
            'GET',
            '/api/qstory/waveform/status?project_id=' +
              encodeURIComponent(ctx.projectId) +
              '&clip_id=' +
              encodeURIComponent(clipId)
          ),
        ]);
        frames = Array.isArray(filmstrip?.frames) ? filmstrip.frames : [];
        filmstripStatus = String(
          filmstrip?.filmstrip?.status || (frames.length ? 'ready' : 'missing')
        );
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
      runtime.previewLabel = 'QStory All · ' + clipId;
      runtime.sourceMode = 'all';
      runtime.sourceClipId = clipId;
      runtime.selectedMarkerId = '';
      runtime.activeIoTarget = null;
      ensureSourceDraft(clip, true);
      await renderAll(ctx, snap());
      ctx.setStatus('All: ' + clipId + ' — postavi IN/OUT.', 'ok');
      try {
        await QNC.api('POST', '/api/qstory/timeline/build', {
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
      runtime.activeIoTarget = null;
      if (runtime.sourceDraft) runtime.sourceDraft.active_point = '';
      if (runtime.sourceMode === 'virtual') {
        stopSourceAssetPolling();
        qstoryPlayers().forEach((player, index) => {
          player.pause();
          player.removeAttribute('src');
          player.dataset.qstoryVideoKey = '';
          player.dataset.qstorySourceClipId = '';
          player.hidden = index !== 0;
          player.dataset.qncQStoryActive = index === 0 ? '1' : '0';
          try {
            player.load();
          } catch (_) {}
        });
        runtime.qstoryVideoKey = '';
        runtime.previewLabel = 'QStory Virtual · Play pokreće story';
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
      runtime.activeIoTarget = {
        scope: 'source',
        partId: sourceTimelineId,
        edge: draft.active_point,
      };
      runtime.selectedMarkerId = '';
      if (draft.active_point === 'out') draft.out_seconds = current;
      else draft.in_seconds = current;
      renderSourceTimeline(ctx, snap());
    }

    function nudgeSourcePoint(ctx, direction) {
      const draft = runtime.sourceDraft;
      if (!draft || runtime.sourceMode !== 'all' || !draft.active_point) return false;
      const key = draft.active_point === 'out' ? 'out_seconds' : 'in_seconds';
      const frame = 1 / draft.fps;
      const requested = draft[key] + Number(direction || 0) * frame;
      const bounded =
        draft.active_point === 'out'
          ? Math.max(draft.in_seconds + frame, Math.min(draft.duration, requested))
          : Math.max(0, Math.min(draft.out_seconds - frame, requested));
      draft[key] = snapSourceSecond(bounded, draft.fps, draft.duration);
      draft.playhead_sec = draft[key];
      const player = sourceEditorElements().player;
      if (player) {
        player.pause();
        player.currentTime = draft.playhead_sec;
      }
      renderSourceTimeline(ctx, snap());
      ctx.setStatus(
        (draft.active_point === 'out' ? 'OUT' : 'IN') +
          ' marker: ' +
          secondsToTc(draft[key], draft.fps),
        'ok'
      );
      return true;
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
        await ensureQStoryAudioMix('source');
        await player.play();
        ctx?.setStatus?.('QStory All play · Space pauza/nastavak', 'ok');
      } catch (error) {
        ctx?.setStatus?.('QStory All play: ' + (error?.message || error), 'err');
      }
      updateSourcePlaybackChrome();
    }

    return Object.freeze({
      sourceTimelineId,
      sourceClipById,
      sourceClipDuration,
      snapSourceSecond,
      sourceEditorElements,
      renderSourceTimeline,
      stopSourceAssetPolling,
      selectSourceClip,
      setSourceMode,
      setSourcePoint,
      nudgeSourcePoint,
      toggleSourcePlayback,
      updateSourcePlaybackChrome,
    });
  }

  QNC.qstorySourceMode = Object.freeze({ create });
})(window.QNC);
