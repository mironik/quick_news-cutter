/** QStory — virtual timeline playlist (frozen snapshot segmenta + covera). */
window.QNC = window.QNC || {};

(function (QNC) {
  const PM = () => QNC.qstoryPartMath;

  function buildQStoryPlayPlaylist(db, ctx) {
    const math = PM();
    if (!math) return [];
    const partSpan = math.partSpan;
    const coverFps = math.coverFps;
    const projectId = String(db?.project_id || ctx?.projectId || '').trim();
    const shotsById = new Map(
      (Array.isArray(db?.virtual_shots) ? db.virtual_shots : []).map((shot) => [
        String(shot.shot_id || ''),
        shot,
      ])
    );
    let globalStart = 0;
    return (Array.isArray(db?.parts) ? db.parts : []).map((part) => {
      const span = partSpan(part);
      const partStart = globalStart;
      globalStart += span;
      const partEnd = partStart + span;
      const covers = (Array.isArray(db?.covers) ? db.covers : [])
        .map((cover) => {
          const cStart = Number(cover.timeline_start_sec || 0);
          const cEnd = Number(cover.timeline_end_sec || 0);
          if (cEnd <= partStart + 0.001 || cStart >= partEnd - 0.001) return null;
          const localStart = Math.max(0, cStart - partStart);
          const localEnd = Math.min(span, cEnd - partStart);
          if (localEnd <= localStart + 0.001) return null;
          const shotId = String(cover.virtual_shot_id || '');
          const shot = shotsById.get(shotId);
          const fps = Number(shot?.fps || 25);
          const normalizedFps = Number.isFinite(fps) && fps > 0 ? fps : 25;
          const inSeconds = Math.max(0, Number(cover.in_seconds) || 0);
          const outSeconds = Math.max(inSeconds, Number(cover.out_seconds) || 0);
          const inFrame = Number.isFinite(Number(shot?.in_frame))
            ? Math.max(0, Number(shot.in_frame))
            : Math.round(inSeconds * normalizedFps);
          const outFrame = Number.isFinite(Number(shot?.out_frame))
            ? Math.max(inFrame + 1, Number(shot.out_frame))
            : Math.max(inFrame + 1, Math.round(outSeconds * normalizedFps));
          return {
            cover_id: String(cover.cover_id || ''),
            clip_id: String(cover.clip_id || ''),
            virtual_shot_id: shotId,
            timeline_start_sec: cStart,
            timeline_end_sec: cEnd,
            local_start: localStart,
            local_end: localEnd,
            in_seconds: inSeconds,
            out_seconds: outSeconds,
            in_frame: inFrame,
            out_frame: outFrame,
            source_offset: Math.max(0, partStart - cStart),
            fps: normalizedFps,
          };
        })
        .filter(Boolean)
        .sort((a, b) => a.local_start - b.local_start);
      return {
        part_id: String(part.part_id || ''),
        kind: String(part.kind || ''),
        span,
        global_start: partStart,
        project_id: projectId,
        part: { ...part },
        covers,
      };
    });
  }

  function playlistDuration(playlist) {
    if (!Array.isArray(playlist) || !playlist.length) return 0;
    const last = playlist[playlist.length - 1];
    return last.global_start + last.span;
  }

  function locateOnVirtualTimeline(playlist, globalSec) {
    const duration = playlistDuration(playlist);
    const t = Math.max(0, Math.min(duration, Number(globalSec) || 0));
    for (let i = 0; i < playlist.length; i++) {
      const seg = playlist[i];
      const end = seg.global_start + seg.span;
      if (t < end - 0.001) {
        return {
          partIdx: i,
          segment: seg,
          part: seg.part,
          localSec: t - seg.global_start,
          atEnd: false,
        };
      }
    }
    const last = playlist[playlist.length - 1];
    return {
      partIdx: playlist.length - 1,
      segment: last,
      part: last.part,
      localSec: last.span,
      atEnd: t >= duration - 0.001,
    };
  }

  function coverAtSegmentLocal(segment, localSec) {
    const t = Math.max(0, Number(localSec) || 0);
    return (
      (segment?.covers || []).find((cover) => t >= cover.local_start && t < cover.local_end - 0.001) || null
    );
  }

  function coverForPreloadSegment(segment, localSec, leadSec) {
    const active = coverAtSegmentLocal(segment, localSec);
    if (active) return active;
    const t = Math.max(0, Number(localSec) || 0);
    const lead = Math.max(0, Number(leadSec) || 0);
    return (
      (segment?.covers || [])
        .filter((cover) => cover.local_start > t && cover.local_start <= t + lead)
        .sort((a, b) => a.local_start - b.local_start)[0] || null
    );
  }

  function segmentForPart(db, ctx, runtime, partId) {
    const id = String(partId || '').trim();
    if (!id) return null;
    if (Array.isArray(runtime?.playlist) && runtime.playlist.length) {
      return runtime.playlist.find((seg) => seg.part_id === id) || null;
    }
    const part = (db?.parts || []).find((item) => item.part_id === id);
    if (!part) return null;
    return buildQStoryPlayPlaylist(db, ctx).find((seg) => seg.part_id === id) || null;
  }

  QNC.qstoryPlaylist = {
    buildQStoryPlayPlaylist,
    playlistDuration,
    locateOnVirtualTimeline,
    coverAtSegmentLocal,
    coverForPreloadSegment,
    segmentForPart,
  };
})(window.QNC);
