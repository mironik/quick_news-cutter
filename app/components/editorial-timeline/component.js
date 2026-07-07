/* Shared filmstrip renderer. Business state is supplied by Rust/SQLite snapshots. */
window.QNC = window.QNC || {};

(function (QNC) {
  const PANEL_ID = 'editorial-timeline';

  function esc(v) {
    return String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function clampPct(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return null;
    return Math.max(0, Math.min(100, n));
  }

  function fpsFor(model) {
    const raw = Number(model?.fps || model?.playhead_fps || model?.media_probe?.fps || 25);
    return Number.isFinite(raw) && raw > 0 ? raw : 25;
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

  function thumbUrl(clipId, seek, opts) {
    if (!clipId) return '';
    if (QNC.filmstrip?.thumbUrl) {
      return QNC.filmstrip.thumbUrl(clipId, seek, {
        projectId: opts?.project_id || opts?.projectId || '',
        thumbRev: opts?.thumb_rev || opts?.thumbRev || 0,
        apiBase: opts?.api_base || opts?.apiBase || '',
      });
    }
    const apiBase = String(opts?.api_base || opts?.apiBase || '').trim();
    if (!apiBase) return '';
    return (
      apiBase.replace(/\/$/, '') + '?clip_id=' +
      encodeURIComponent(clipId) +
      '&seek=' +
      Number(seek || 0).toFixed(3) +
      '&project_id=' +
      encodeURIComponent(opts?.project_id || opts?.projectId || '') +
      '&r=' +
      encodeURIComponent(opts?.thumb_rev || opts?.thumbRev || 0)
    );
  }

  function seeksFromRange(inS, outS, slots) {
    if (QNC.filmstrip?.seeksFromRange) return QNC.filmstrip.seeksFromRange(inS, outS, slots);
    const start = Number(inS || 0);
    const end = Number(outS ?? start);
    const span = Math.max(0.05, end - start);
    const n = Math.max(2, Number(slots || 8));
    return Array.from({ length: n }, (_, i) => start + (span * i) / Math.max(1, n - 1));
  }

  function framesForRange(clipId, inS, outS, slots, opts) {
    return seeksFromRange(inS, outS, slots).map((seek) => ({
      seek_sec: seek,
      url: thumbUrl(clipId, seek, opts),
    }));
  }

  function frameStripHtml(frames, placeholder) {
    const list = Array.isArray(frames) ? frames : [];
    const imgs = list
      .map((frame) => {
        const url = String(frame?.url || frame?.thumb_url || '').trim();
        if (!url) return '';
        return '<div class="qnc-et-frame"><img src="' + esc(url) + '" alt="" loading="lazy" decoding="async"></div>';
      })
      .join('');
    if (imgs) return '<div class="qnc-et-frame-strip">' + imgs + '</div>';
    return '<div class="qnc-et-placeholder">' + esc(placeholder || '') + '</div>';
  }

  function audioWaveHtml(secondary) {
    return '<span class="qnc-et-wave' + (secondary ? ' qnc-et-wave-secondary' : '') + '" aria-hidden="true"></span>';
  }

  function labelsHtml() {
    return (
      '<div class="qnc-et-labels">' +
      '<span class="qnc-et-badge qnc-et-badge-a1" title="Audio 1">1</span>' +
      '<span class="qnc-et-badge qnc-et-badge-v" title="Video">V</span>' +
      '<span class="qnc-et-badge qnc-et-badge-a2" title="Audio 2">2</span>' +
      '</div>'
    );
  }

  function inoutMarkerHtml(label, leftPct, cls) {
    const left = clampPct(leftPct);
    if (left == null) return '';
    return '<span class="qnc-et-inout-marker ' + cls + '" style="left:' + left + '%">' + esc(label) + '</span>';
  }

  function panelRoot(root) {
    if (!root) return null;
    if (root.matches?.('[data-qnc-panel="' + PANEL_ID + '"]')) return root;
    return root.querySelector?.('[data-qnc-panel="' + PANEL_ID + '"]') || null;
  }

  function pluginIdFor(panel, opts) {
    return opts?.pluginId || panel?.dataset?.hostPluginId || panel?.closest?.('[data-qnc-plugin-id]')?.dataset?.qncPluginId || 'core';
  }

  function emit(panel, pluginId, action, payload, target) {
    if (!QNC.emitComponent) return Promise.resolve();
    return QNC.emitComponent(pluginId || pluginIdFor(panel), PANEL_ID, action, payload || {}, {
      root: panel,
      target: target || panel,
    });
  }

  function seekPayload(panel, rail, clientX) {
    const model = panel?._qncEtModel || {};
    const clipId = String(model.clip_id || panel?.dataset?.clipId || '').trim();
    const durationSec = Number(model.duration_sec || panel?.dataset?.durationSec || 0);
    if (!clipId || !(durationSec > 0)) return null;
    const rect = rail?.getBoundingClientRect?.();
    if (!rect || !(rect.width > 0)) return null;
    const fps = fpsFor(model);
    const frames = Math.max(1, Math.round(durationSec * fps));
    const x = Math.max(0, Math.min(rect.width, Number(clientX) - rect.left));
    const ratio = x / rect.width;
    const frame = Math.max(0, Math.min(frames, Math.round(ratio * frames)));
    const seconds = frameToSeconds(frame, fps);
    return {
      source: 'component',
      clip_id: clipId,
      ratio,
      frame,
      seconds,
      tc: frameToTc(frame, fps),
      fps,
      duration_sec: durationSec,
    };
  }

  function paintFilmstrip(root, data) {
    if (!root) return;
    const frames = Array.isArray(data?.filmstrip_frames) ? data.filmstrip_frames : [];
    const playPct = Math.max(0, Math.min(100, Number(data?.playhead_pct || 0)));
    const inPct = Number(data?.in_pct);
    const outPct = Number(data?.out_pct);
    const hasSelection = Number.isFinite(inPct) && Number.isFinite(outPct) && outPct > inPct;
    root.innerHTML =
      labelsHtml() +
      '<div class="qnc-et-scrub" data-qnc-ref="scrub">' +
      '<div class="qnc-et-rail qnc-et-rail-audio">' +
      audioWaveHtml(false) +
      '</div>' +
      '<div class="qnc-et-rail qnc-et-rail-video">' +
      frameStripHtml(frames, data?.placeholder || '') +
      (hasSelection
        ? '<div class="qnc-et-selection" style="left:' + inPct + '%;width:' + (outPct - inPct) + '%"></div>'
        : '') +
      inoutMarkerHtml('IN', inPct, 'qnc-et-inout-marker-in') +
      inoutMarkerHtml('OUT', outPct, 'qnc-et-inout-marker-out') +
      '<div class="qnc-et-playhead" style="left:' +
      playPct +
      '%"></div></div>' +
      '<div class="qnc-et-rail qnc-et-rail-audio">' +
      audioWaveHtml(true) +
      '</div></div>';
  }

  function bindTimelinePanel(panel) {
    if (!panel || panel.dataset.qncEtBound === '1') return;
    panel.dataset.qncEtBound = '1';
    panel.addEventListener('click', (ev) => {
      const scrub = ev.target.closest?.('[data-qnc-ref="scrub"]');
      if (!scrub || !panel.contains(scrub)) return;
      const payload = seekPayload(panel, scrub, ev.clientX);
      if (!payload) return;
      ev.preventDefault();
      ev.stopPropagation();
      panel.dataset.playheadSec = String(payload.seconds);
      emit(panel, pluginIdFor(panel), 'timeline.seek', payload, scrub);
    });
  }

  function mount(root, opts) {
    const panel = panelRoot(root);
    if (!panel) return null;
    panel.dataset.qncComponentMounted = '1';
    panel.dataset.hostPluginId = pluginIdFor(panel, opts);
    bindTimelinePanel(panel);
    return panel;
  }

  function update(root, data, opts) {
    const panel = panelRoot(root);
    if (!panel) return;
    if (panel.dataset.qncComponentMounted !== '1') mount(panel, opts);
    panel.dataset.hostPluginId = pluginIdFor(panel, opts);
    panel._qncEtModel = data || {};
    if (data?.clip_id) panel.dataset.clipId = String(data.clip_id);
    if (data?.duration_sec != null) panel.dataset.durationSec = String(data.duration_sec);
    if (data?.fps != null || data?.playhead_fps != null) panel.dataset.fps = String(data.fps || data.playhead_fps || 25);
    if (data?.playhead_sec != null) panel.dataset.playheadSec = String(data.playhead_sec);
    paintFilmstrip(panel, data || {});
  }

  QNC.editorialTimeline = {
    PANEL_ID,
    framesForRange,
    frameStripHtml,
    paintFilmstrip,
  };

  if (QNC.components?.register) {
    QNC.components.register(PANEL_ID, { mount, update });
  }
})(window.QNC);
