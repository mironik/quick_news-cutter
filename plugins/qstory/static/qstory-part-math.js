/** QStory — čiste funkcije za segment/virtual timeline (bez runtimea, bez DOM-a). */
window.QNC = window.QNC || {};

(function (QNC) {
  function partSpan(part) {
    const inS = Number(part?.in_seconds);
    const outS = Number(part?.out_seconds);
    if (Number.isFinite(inS) && Number.isFinite(outS) && outS > inS) {
      return Math.max(0.05, outS - inS);
    }
    return 3;
  }

  function partInSec(part) {
    const sec = Number(part?.in_seconds);
    return Number.isFinite(sec) ? Math.max(0, sec) : 0;
  }

  function partOutSec(part) {
    const sec = Number(part?.out_seconds);
    if (Number.isFinite(sec) && sec > partInSec(part)) return sec;
    return partInSec(part) + partSpan(part);
  }

  function partFps(part) {
    const fps = Number(part?.fps);
    return Number.isFinite(fps) && fps > 0 ? fps : 25;
  }

  function segmentFrameCount(part) {
    const fromSpan = Math.max(1, Math.round(partSpan(part) * partFps(part)));
    const stored = Number(part?.duration_frames);
    if (Number.isFinite(stored) && stored > 0) {
      return Math.max(1, Math.min(Math.round(stored), fromSpan));
    }
    return fromSpan;
  }

  function partDurationFrames(part) {
    return segmentFrameCount(part);
  }

  function localSecFromFrame(frame, part) {
    return Math.max(0, Number(frame) || 0) / partFps(part);
  }

  function snapLocalFrame(localSec, part) {
    const fps = partFps(part);
    const maxFrame = Math.max(0, partDurationFrames(part) - 1);
    const frame = Math.round(Math.max(0, Number(localSec) || 0) * fps);
    return Math.min(maxFrame, frame);
  }

  function localSecFromSource(part, sourceSec) {
    const span = partSpan(part);
    const local = Number(sourceSec) - partInSec(part);
    if (!Number.isFinite(local)) return 0;
    return Math.max(0, Math.min(span, local));
  }

  function sourceSecFromLocal(part, localSec) {
    return partInSec(part) + Math.max(0, Number(localSec) || 0);
  }

  function secondsToTc(seconds, fps, formatTc) {
    if (typeof formatTc === 'function') {
      const tc = formatTc(seconds, fps);
      if (tc) return tc;
    }
    const rate = Number(fps) > 0 ? Number(fps) : 25;
    const totalFrames = Math.max(0, Math.round(Number(seconds || 0) * rate));
    const f = totalFrames % rate;
    const totalSec = Math.floor(totalFrames / rate);
    const pad = (n) => String(Math.floor(n)).padStart(2, '0');
    return (
      pad(Math.floor(totalSec / 3600)) +
      ':' +
      pad(Math.floor((totalSec / 60) % 60)) +
      ':' +
      pad(totalSec % 60) +
      ':' +
      pad(f)
    );
  }

  function segmentLocalTc(localSec, part, formatTc) {
    const frame = snapLocalFrame(localSec, part);
    return secondsToTc(localSecFromFrame(frame, part), partFps(part), formatTc) || '00:00:00:00';
  }

  function segmentDurationTc(part, formatTc) {
    const lastFrame = Math.max(0, partDurationFrames(part) - 1);
    return segmentLocalTc(localSecFromFrame(lastFrame, part), part, formatTc);
  }

  function qstoryDuration(db) {
    const parts = Array.isArray(db?.parts) ? db.parts : [];
    const summary = Number(db?.summary?.duration_sec);
    if (Number.isFinite(summary) && summary > 0) return summary;
    return parts.reduce((sum, part) => sum + partSpan(part), 0);
  }

  function timelineWindows(parts) {
    let cursor = 0;
    return (Array.isArray(parts) ? parts : []).map((part) => {
      const span = partSpan(part);
      const win = { part, start: cursor, end: cursor + span, span };
      cursor += span;
      return win;
    });
  }

  function partTimelineWindow(db, partId) {
    return timelineWindows(db?.parts || []).find((win) => win.part.part_id === partId) || null;
  }

  function partTimelineStart(db, partId) {
    let start = 0;
    for (const part of db?.parts || []) {
      if (part.part_id === partId) return start;
      start += partSpan(part);
    }
    return start;
  }

  function partAtGlobalSec(db, globalSec) {
    const t = Math.max(0, Number(globalSec) || 0);
    let cursor = 0;
    for (const part of db?.parts || []) {
      const span = partSpan(part);
      if (t < cursor + span + 0.001) {
        return { part, localSec: t - cursor, start: cursor, span };
      }
      cursor += span;
    }
    return null;
  }

  function isOffPart(part) {
    return String(part?.kind || '') === 'offovi';
  }

  function mediaUrl(clipId, projectId) {
    return (
      '/api/media-pool/media?clip_id=' +
      encodeURIComponent(clipId || '') +
      (projectId ? '&project_id=' + encodeURIComponent(projectId) : '')
    );
  }

  function pct(leftSec, widthSec, span) {
    const base = Math.max(0.05, Number(span) || 0.05);
    return {
      left_pct: Math.max(0, Math.min(100, (leftSec / base) * 100)),
      width_pct: Math.max(0, Math.min(100, (widthSec / base) * 100)),
    };
  }

  function rangeHit(rangeStart, rangeEnd, win) {
    const start = Math.max(Number(rangeStart) || 0, win.start);
    const end = Math.min(Number(rangeEnd) || 0, win.end);
    if (end <= start) return null;
    return { start, end, ...pct(start - win.start, end - start, win.span) };
  }

  function coverFps(db, cover) {
    const shotId = String(cover?.virtual_shot_id || '');
    const shot = (db?.virtual_shots || []).find((item) => String(item.shot_id || '') === shotId);
    const fps = Number(shot?.fps || 25);
    return Number.isFinite(fps) && fps > 0 ? fps : 25;
  }

  function filmstripFramesForSource(db, source, maxSlots) {
    const clipId = String(source?.clip_id || '').trim();
    if (!clipId) return [];
    const clips = db?.filmstrip_clips || {};
    const entry = clips[clipId] && typeof clips[clipId] === 'object' ? clips[clipId] : {};
    const all = Array.isArray(entry.filmstrip_frames) ? entry.filmstrip_frames : [];
    if (!all.length) return [];

    const start = Math.max(0, Number(source?.in_seconds));
    const inS = Number.isFinite(start) ? start : 0;
    const rawEnd = Number(source?.out_seconds);
    const hasWindow = Number.isFinite(rawEnd) && rawEnd > inS + 0.001;
    const end = hasWindow ? rawEnd : null;

    const inWindow = all.filter((frame) => {
      const seek = Number(frame?.seek_sec);
      if (!Number.isFinite(seek)) return false;
      if (end == null) return seek >= inS - 0.001;
      return seek >= inS - 0.001 && seek <= end + 0.001;
    });
    const pool = inWindow.length ? inWindow : all;
    const limit = Math.max(1, Number(maxSlots) || pool.length);
    if (hasWindow && all.length) {
      return Array.from({ length: limit }, (_, slot) => {
        const ratio = limit > 1 ? slot / (limit - 1) : 0;
        const target = inS + (end - inS) * ratio;
        const pick = all.reduce((best, frame) => {
          if (!best) return frame;
          return Math.abs((Number(frame?.seek_sec) || 0) - target) <
            Math.abs((Number(best?.seek_sec) || 0) - target)
            ? frame
            : best;
        }, null);
        return {
          frame_index: Number(pick?.frame_index ?? pick?.index ?? slot),
          seek_sec: Math.max(0, target - inS),
          source_seek_sec: target,
          url: String(pick?.url || '').trim(),
        };
      }).filter((frame) => frame.url);
    }
    if (pool.length <= limit) {
      return pool.map((frame, index) => ({
        frame_index: Number(frame?.frame_index ?? frame?.index ?? index),
        seek_sec: Math.max(0, (Number(frame?.seek_sec) || 0) - inS),
        source_seek_sec: Number(frame?.seek_sec) || 0,
        url: String(frame?.url || '').trim(),
      }));
    }
    return Array.from({ length: limit }, (_, slot) => {
      const pick = pool[Math.round((slot / Math.max(1, limit - 1)) * (pool.length - 1))];
      return {
        frame_index: Number(pick?.frame_index ?? pick?.index ?? slot),
        seek_sec: Math.max(0, (Number(pick?.seek_sec) || 0) - inS),
        source_seek_sec: Number(pick?.seek_sec) || 0,
        url: String(pick?.url || '').trim(),
      };
    }).filter((frame) => frame.url);
  }

  QNC.qstoryPartMath = {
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
    secondsToTc,
    segmentLocalTc,
    segmentDurationTc,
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
  };
})(window.QNC);
