/** QStory — DB-first snapshot i mutation store. Bez DOM-a i bez ovisnosti o drugim formama. */
window.QNC = window.QNC || {};

(function (QNC) {
  function create(runtime, options) {
    const hasProject = options?.hasProject || ((ctx) => !!String(ctx?.projectId || '').trim());

    function collectClipIds(state) {
      const ids = new Set();
      (state?.parts || []).forEach((part) => {
        if (part?.clip_id) ids.add(String(part.clip_id));
      });
      (state?.covers || []).forEach((cover) => {
        if (cover?.clip_id) ids.add(String(cover.clip_id));
      });
      return [...ids];
    }

    async function loadFilmstrip(ctx, state, clipId) {
      try {
        const response = await QNC.api(
          'GET',
          '/api/qstory/filmstrip?clip_id=' +
            encodeURIComponent(clipId) +
            '&project_id=' +
            encodeURIComponent(ctx.projectId)
        );
        const frames = Array.isArray(response?.frames) ? response.frames : [];
        state.filmstrip_clips[clipId] = {
          filmstrip_status: frames.length ? 'ready' : 'missing',
          filmstrip_frames: frames,
        };
      } catch (_) {
        state.filmstrip_clips[clipId] = state.filmstrip_clips[clipId] || {
          filmstrip_status: 'missing',
          filmstrip_frames: [],
        };
      }
    }

    async function hydrateFilmstrips(ctx, state) {
      state.filmstrip_clips = state.filmstrip_clips || {};
      const missing = collectClipIds(state).filter(
        (id) => !state.filmstrip_clips[id]?.filmstrip_frames?.length
      );
      if (missing.length) {
        await Promise.all(missing.map((id) => loadFilmstrip(ctx, state, id)));
      }
      return state;
    }

    function commitSnapshot(ctx, state) {
      runtime.state = state && typeof state === 'object' ? state : {};
      QNC.qstoryVirtualRender?.setSnapshot?.(runtime.state, ctx?.projectId);
      return runtime.state;
    }

    async function read(ctx) {
      if (!hasProject(ctx)) return commitSnapshot(ctx, {});
      const state = await ctx.api.get('/state', { project_id: ctx.projectId });
      const clips = await QNC.api(
        'GET',
        '/api/qstory/clips?project_id=' + encodeURIComponent(ctx.projectId)
      );
      state.all_clips = Array.isArray(clips?.clips) ? clips.clips : [];
      await hydrateFilmstrips(ctx, state);
      return commitSnapshot(ctx, state);
    }

    async function write(ctx, actionId, body) {
      const next = await ctx.action(actionId, {
        project_id: ctx.projectId,
        ...(body || {}),
      });
      if (!next || typeof next !== 'object' || !Array.isArray(next.parts)) {
        return read(ctx);
      }
      if (!Array.isArray(next.all_clips)) {
        next.all_clips = Array.isArray(runtime.state?.all_clips)
          ? runtime.state.all_clips
          : [];
      }
      next.filmstrip_clips = {
        ...(runtime.state?.filmstrip_clips || {}),
        ...(next.filmstrip_clips || {}),
      };
      await hydrateFilmstrips(ctx, next);
      return commitSnapshot(ctx, next);
    }

    return Object.freeze({
      read,
      write,
      collectClipIds,
    });
  }

  QNC.qstoryStateStore = Object.freeze({ create });
})(window.QNC);
