/**
 * QStory — kvazi video render: privremena virtualna playlista za glatki play.
 *
 * Virtual timeline = spoj segment timelinea (samo prikaz/kompozit).
 * Ovaj modul iz već učitanog snapshota jednom sastavi frozen kartice
 * cijelog virtual timelinea. Ne radi mrežne zahtjeve i ne sudjeluje u pohrani.
 */
window.QNC = window.QNC || {};

(function (QNC) {
  const MAX_VIDEO_CHUNK_SEC = 10;

  const session = {
    token: 0,
    active: false,
    cards: [],
    urls: [],
    duration: 0,
    projectId: '',
    snapshotKey: '',
  };

  let latestSnapshot = null;
  let latestProjectId = '';

  function virtualStreamUrl(clipId, projectId, inFrame, outFrame, fps) {
    return (
      '/api/qstory/virtual-stream?clip_id=' +
      encodeURIComponent(clipId || '') +
      '&project_id=' +
      encodeURIComponent(projectId || '') +
      '&in_frame=' +
      encodeURIComponent(Math.max(0, Number(inFrame) || 0)) +
      '&out_frame=' +
      encodeURIComponent(Math.max(1, Number(outFrame) || 1)) +
      '&fps=' +
      encodeURIComponent(Math.max(1, Number(fps) || 25))
    );
  }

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

  function coverFps(db, cover) {
    const shotId = String(cover?.virtual_shot_id || '');
    const shot = (db.virtual_shots || []).find((item) => String(item.shot_id || '') === shotId);
    const fps = Number(shot?.fps || 25);
    return Number.isFinite(fps) && fps > 0 ? fps : 25;
  }

  function coversInSegment(db, partStart, span) {
    const partEnd = partStart + span;
    return (Array.isArray(db.covers) ? db.covers : [])
      .map((cover) => {
        const cStart = Number(cover.timeline_start_sec || 0);
        const cEnd = Number(cover.timeline_end_sec || 0);
        if (cEnd <= partStart + 0.001 || cStart >= partEnd - 0.001) return null;
        const localStart = Math.max(0, cStart - partStart);
        const localEnd = Math.min(span, cEnd - partStart);
        if (localEnd <= localStart + 0.001) return null;
        const shotId = String(cover.virtual_shot_id || '');
        const shot = (db.virtual_shots || []).find(
          (item) => String(item.shot_id || item.id || '') === shotId
        );
        const fps = coverFps(db, cover);
        const inFrame = Number.isFinite(Number(shot?.in_frame))
          ? Number(shot.in_frame)
          : Math.round((Number(cover.in_seconds) || 0) * fps);
        const outFrame = Number.isFinite(Number(shot?.out_frame))
          ? Number(shot.out_frame)
          : Math.max(inFrame + 1, Math.round((Number(cover.out_seconds) || 0) * fps));
        return {
          cover_id: String(cover.cover_id || ''),
          clip_id: String(cover.clip_id || ''),
          local_start: localStart,
          local_end: localEnd,
          in_seconds: Math.max(0, Number(cover.in_seconds) || 0),
          in_frame: inFrame,
          out_frame: outFrame,
          fps,
        };
      })
      .filter(Boolean)
      .sort((a, b) => a.local_start - b.local_start);
  }

  function splitIntervals(span, covers) {
    const points = new Set([0, span]);
    covers.forEach((cover) => {
      points.add(Math.max(0, cover.local_start));
      points.add(Math.min(span, cover.local_end));
    });
    const sorted = Array.from(points).sort((a, b) => a - b);
    const out = [];
    for (let i = 0; i < sorted.length - 1; i++) {
      const a = sorted[i];
      const b = sorted[i + 1];
      let cursor = a;
      while (b - cursor > 0.001) {
        const end = Math.min(b, cursor + MAX_VIDEO_CHUNK_SEC);
        out.push({ local_start: cursor, local_end: end });
        cursor = end;
      }
    }
    return out;
  }

  function coverAtLocal(covers, localSec) {
    const t = Math.max(0, Number(localSec) || 0);
    return covers.find((cover) => t >= cover.local_start && t < cover.local_end - 0.001) || null;
  }

  /**
   * Flatten virtual timeline → niz kartica (quasi render lista).
   * Svaka karta = jedan neprekinuti odsječak virtual timelinea s fiksnim slojevima.
   */
  function buildRenderPlaylist(db, projectId) {
    const pid = String(projectId || db?.project_id || '').trim();
    const cards = [];
    let globalStart = 0;

    for (const part of Array.isArray(db?.parts) ? db.parts : []) {
      const span = partSpan(part);
      const partStart = globalStart;
      const kind = String(part.kind || '');
      const isOff = kind === 'offovi';
      const covers = coversInSegment(db, partStart, span);
      const intervals = splitIntervals(span, covers);

      intervals.forEach((interval, index) => {
        const mid = (interval.local_start + interval.local_end) / 2;
        const cover = coverAtLocal(covers, mid);
        const mainClip = String(part.clip_id || '').trim();
        const card = {
          card_id: String(part.part_id || '') + ':' + index,
          part_id: String(part.part_id || ''),
          kind,
          global_start: partStart + interval.local_start,
          global_end: partStart + interval.local_end,
          span: interval.local_end - interval.local_start,
          layers: {
            blank: isOff && !cover?.clip_id,
            main: mainClip
              ? {
                  clip_id: mainClip,
                  url: virtualStreamUrl(
                    mainClip,
                    pid,
                    Number(part.in_frame) || Math.round(partInSec(part) * (Number(part.fps) || 25)),
                    Number(part.out_frame) ||
                      Math.round((partInSec(part) + span) * (Number(part.fps) || 25)),
                    Number(part.fps) || 25
                  ),
                  source_in: 0,
                  role: isOff ? 'a1' : 'video',
                }
              : null,
            cover: cover?.clip_id
              ? {
                  clip_id: cover.clip_id,
                  url: virtualStreamUrl(
                    cover.clip_id,
                    pid,
                    cover.in_frame,
                    cover.out_frame,
                    cover.fps
                  ),
                  source_in: 0,
                  fps: cover.fps,
                  role: 'cover',
                }
              : null,
          },
        };
        cards.push(card);
      });

      globalStart += span;
    }

    const urls = [];
    const seen = new Set();
    cards.forEach((card) => {
      ['main', 'cover'].forEach((key) => {
        const layer = card.layers[key];
        if (!layer?.url || seen.has(layer.url)) return;
        seen.add(layer.url);
        urls.push({ url: layer.url, clip_id: layer.clip_id, role: layer.role });
      });
    });

    return {
      duration: globalStart,
      project_id: pid,
      cards,
      urls,
    };
  }

  function snapshotKey(db, projectId) {
    const compact = {
      project_id: String(projectId || db?.project_id || '').trim(),
      parts: (Array.isArray(db?.parts) ? db.parts : []).map((part) => ({
        id: part.part_id,
        kind: part.kind,
        clip: part.clip_id,
        in: part.in_seconds,
        out: part.out_seconds,
      })),
      covers: (Array.isArray(db?.covers) ? db.covers : []).map((cover) => ({
        id: cover.cover_id,
        shot: cover.virtual_shot_id,
        clip: cover.clip_id,
        start: cover.timeline_start_sec,
        end: cover.timeline_end_sec,
        in: cover.in_seconds,
      })),
      shots: (Array.isArray(db?.virtual_shots) ? db.virtual_shots : []).map((shot) => ({
        id: shot.shot_id,
        clip: shot.clip_id,
        fps: shot.fps,
      })),
    };
    return JSON.stringify(compact);
  }

  function release() {
    session.token += 1;
    session.active = false;
    session.cards = [];
    session.urls = [];
    session.duration = 0;
    session.projectId = '';
    session.snapshotKey = '';
  }

  function rememberSnapshot(db, projectId) {
    const pid = String(projectId || db?.project_id || '').trim();
    if (!db || !pid) return '';
    latestSnapshot = db;
    latestProjectId = pid;
    return snapshotKey(db, pid);
  }

  async function prepareFromSnapshot(db, projectId) {
    const key = rememberSnapshot(db, projectId);
    if (!key) {
      return { project_id: '', cards: [], urls: [], duration: 0 };
    }
    const pid = String(projectId || db?.project_id || latestProjectId || '').trim();
    if (session.active && session.projectId === pid && session.snapshotKey === key) {
      return {
        project_id: session.projectId,
        cards: session.cards,
        urls: session.urls,
        duration: session.duration,
      };
    }
    session.token += 1;
    const playlist = buildRenderPlaylist(db, pid);
    session.active = true;
    session.cards = playlist.cards;
    session.urls = playlist.urls;
    session.duration = playlist.duration;
    session.projectId = playlist.project_id;
    session.snapshotKey = key;

    QNC.log?.(
      '[QStory virtual playlist] ' +
        playlist.cards.length +
        ' kartica, ' +
        playlist.urls.length +
        ' medija, ' +
        playlist.duration.toFixed(2) +
        's',
      'ok'
    );

    return playlist;
  }

  function setSnapshot(db, projectId) {
    return !!rememberSnapshot(db, projectId);
  }

  QNC.qstoryVirtualRender = {
    buildRenderPlaylist,
    MAX_VIDEO_CHUNK_SEC,
    prepareFromSnapshot,
    setSnapshot,
    release,
    getSession: () => ({
      active: session.active,
      duration: session.duration,
      card_count: session.cards.length,
      url_count: session.urls.length,
      project_id: session.projectId,
      snapshot_key: session.snapshotKey,
    }),
  };

  QNC.log?.('[QStory virtual playlist] frozen playlist modul učitan', 'ok');
})(window.QNC);
