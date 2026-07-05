/**
 * QStory — kvazi video render: privremena virtualna playlista za glatki play.
 *
 * Virtual timeline = spoj segment timelinea (samo prikaz/kompozit).
 * Ovaj modul iz SQLite snapshota (GET /state) jednom sastavi frozen kartice
 * cijelog virtual timelinea i u pozadini pred-učita medije — bez pisanja u bazu,
 * bez diranja qstory play logike.
 */
window.QNC = window.QNC || {};

(function (QNC) {
  const PLUGIN_ID = 'qstory';
  const MAX_PREFETCH_LINKS = 16;
  const PRELOAD_POOL_SIZE = 2;
  const PRELOAD_TIMEOUT_MS = 4000;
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
  let pool = [];
  let prefetchLinks = [];
  let boundPanel = null;
  let stopTimer = null;

  function mediaUrl(clipId, projectId) {
    return (
      '/api/media-pool/media?clip_id=' +
      encodeURIComponent(clipId || '') +
      '&project_id=' +
      encodeURIComponent(projectId || '')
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
        return {
          cover_id: String(cover.cover_id || ''),
          clip_id: String(cover.clip_id || ''),
          local_start: localStart,
          local_end: localEnd,
          in_seconds: Math.max(0, Number(cover.in_seconds) || 0),
          fps: coverFps(db, cover),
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
                  url: mediaUrl(mainClip, pid),
                  source_in: partInSec(part),
                  role: isOff ? 'a1' : 'video',
                }
              : null,
            cover: cover?.clip_id
              ? {
                  clip_id: cover.clip_id,
                  url: mediaUrl(cover.clip_id, pid),
                  source_in: cover.in_seconds,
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

  function clearPrefetchLinks() {
    prefetchLinks.forEach((link) => link.remove());
    prefetchLinks = [];
  }

  function ensurePool() {
    while (pool.length < PRELOAD_POOL_SIZE) {
      const video = document.createElement('video');
      video.preload = 'auto';
      video.muted = true;
      video.playsInline = true;
      video.setAttribute('playsinline', '');
      video.hidden = true;
      video.dataset.qncVirtualPreload = '1';
      document.body.appendChild(video);
      pool.push(video);
    }
  }

  function disposePool() {
    pool.forEach((video) => {
      video.pause();
      video.removeAttribute('src');
      try {
        video.load();
      } catch (_) {}
      video.remove();
    });
    pool = [];
  }

  function prefetchViaLink(url) {
    if (prefetchLinks.length >= MAX_PREFETCH_LINKS) return;
    const link = document.createElement('link');
    link.rel = 'prefetch';
    link.as = 'video';
    link.href = url;
    document.head.appendChild(link);
    prefetchLinks.push(link);
  }

  function preloadOnElement(video, url) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        video.removeEventListener('loadeddata', onReady);
        video.removeEventListener('canplay', onReady);
        video.removeEventListener('error', onError);
        clearTimeout(timer);
        resolve(ok);
      };
      const onReady = () => finish(true);
      const onError = () => finish(false);
      const timer = setTimeout(() => finish(video.readyState >= 1), PRELOAD_TIMEOUT_MS);
      video.addEventListener('loadeddata', onReady, { once: true });
      video.addEventListener('canplay', onReady, { once: true });
      video.addEventListener('error', onError, { once: true });
      try {
        video.src = url;
        video.load();
      } catch (_) {
        finish(false);
      }
    });
  }

  async function warmUrls(urlEntries, token) {
    ensurePool();
    urlEntries.forEach((entry) => prefetchViaLink(entry.url));

    let index = 0;
    async function worker(video) {
      while (index < urlEntries.length && token === session.token) {
        const entry = urlEntries[index++];
        await preloadOnElement(video, entry.url);
      }
    }
    await Promise.all(pool.map((video) => worker(video)));
  }

  function release() {
    session.token += 1;
    session.active = false;
    session.cards = [];
    session.urls = [];
    session.duration = 0;
    session.projectId = '';
    session.snapshotKey = '';
    clearPrefetchLinks();
    disposePool();
    if (stopTimer) {
      clearTimeout(stopTimer);
      stopTimer = null;
    }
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
    const token = (session.token += 1);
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

    void warmUrls(playlist.urls, token);
    return playlist;
  }

  function setSnapshot(db, projectId) {
    return !!rememberSnapshot(db, projectId);
  }

  function activeProjectId() {
    return String(QNC.getActiveProject?.()?.project_id || QNC.getActiveProject?.()?.id || '').trim();
  }

  function qstoryPanel() {
    return document.getElementById('panel-qstoryboard');
  }

  function isQStoryVideo(el) {
    return (
      el &&
      (el.matches?.('[data-qnc-ref="overlay-player"]') || el.matches?.('[data-qnc-ref="cover-player"]'))
    );
  }

  function scheduleReleaseIfIdle() {
    if (stopTimer) clearTimeout(stopTimer);
    stopTimer = setTimeout(() => {
      const panel = qstoryPanel();
      if (!panel || panel.hidden) {
        release();
        return;
      }
      const main = panel.querySelector('[data-qnc-ref="overlay-player"]');
      const cover = panel.querySelector('[data-qnc-ref="cover-player"]');
      const mainPaused = !main || main.paused;
      const coverPaused = !cover || cover.hidden || cover.paused;
      if (mainPaused && coverPaused) release();
    }, 1500);
  }

  async function onPlayCapture(ev) {
    if (!isQStoryVideo(ev.target)) return;
    const projectId = activeProjectId();
    if (!projectId) return;
    if (!latestSnapshot || latestProjectId !== projectId) return;
    try {
      await prepareFromSnapshot(latestSnapshot, projectId);
    } catch (e) {
      QNC.log?.('[QStory virtual playlist] ' + (e?.message || e), 'warn');
    }
  }

  function onPauseCapture(ev) {
    if (!isQStoryVideo(ev.target)) return;
    scheduleReleaseIfIdle();
  }

  function bindPanel(panel) {
    if (!panel || panel === boundPanel) return;
    unbindPanel();
    boundPanel = panel;
    panel.addEventListener('play', onPlayCapture, true);
    panel.addEventListener('pause', onPauseCapture, true);
    panel.addEventListener('emptied', onPauseCapture, true);
  }

  function unbindPanel() {
    if (!boundPanel) return;
    boundPanel.removeEventListener('play', onPlayCapture, true);
    boundPanel.removeEventListener('pause', onPauseCapture, true);
    boundPanel.removeEventListener('emptied', onPauseCapture, true);
    boundPanel = null;
  }

  function watchPanel() {
    bindPanel(qstoryPanel());
    const observer = new MutationObserver(() => {
      bindPanel(qstoryPanel());
    });
    observer.observe(document.body, { childList: true, subtree: true });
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

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', watchPanel, { once: true });
  } else {
    watchPanel();
  }

  QNC.log?.('[QStory virtual playlist] kvazi render modul učitan', 'ok');
})(window.QNC);
