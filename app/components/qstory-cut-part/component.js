/* Main timeline SDK — shared QStory/Media/Virtual timeline component. */
window.QNC = window.QNC || {};

(function (QNC) {
  const PANEL_ID = 'qstory-main-timeline';
  const TRACK_IDS = ['audio-1', 'video', 'audio-2'];

  function panelRoot(root) {
    if (!root) return null;
    if (root.matches?.('[data-qnc-panel="' + PANEL_ID + '"]')) return root;
    return root.querySelector?.('[data-qnc-panel="' + PANEL_ID + '"]') || null;
  }

  function esc(v) {
    return String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function classToken(value) {
    return String(value || '').trim().replace(/[^a-z0-9_-]/gi, '');
  }

  function clamp01(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return 0;
    return Math.max(0, Math.min(1, n));
  }

  function clampPct(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return 0;
    return Math.max(0, Math.min(100, n));
  }

  function pctFromItem(item, key, fallback) {
    if (item?.[key + '_pct'] != null) return clampPct(item[key + '_pct']);
    if (item?.[key + 'Pct'] != null) return clampPct(item[key + 'Pct']);
    if (item?.[key] != null) return clampPct(item[key]);
    return fallback;
  }

  function frameUrl(frame) {
    return String(frame?.url || frame?.thumb_url || frame?.src || '').trim();
  }

  function emit(panel, action, payload, target) {
    const pluginId = panel?.dataset.hostPluginId || 'qstory';
    if (target && !target.dataset.qncTimelineBound) return;
    if (QNC.emitComponent) {
      return QNC.emitComponent(pluginId, PANEL_ID, action, payload || {}, {
        root: panel,
        target: target || panel,
      });
    }
    return QNC.componentBus?.emit?.(pluginId, action, {
      component_id: PANEL_ID,
      action,
      payload: payload || {},
      root: panel,
      target: target || panel,
    });
  }

  function durationSec(data) {
    const explicit = Number(data?.duration_sec ?? data?.duration);
    if (Number.isFinite(explicit) && explicit > 0) return explicit;
    const inS = Number(data?.in_seconds ?? data?.in_sec);
    const outS = Number(data?.out_seconds ?? data?.out_sec);
    if (Number.isFinite(inS) && Number.isFinite(outS) && outS > inS) return outS - inS;
    return 0;
  }

  function secondsToTimecode(seconds, fps) {
    const rate = Number(fps) > 0 ? Number(fps) : 25;
    const totalFrames = Math.max(0, Math.round(Number(seconds || 0) * rate));
    const f = totalFrames % rate;
    const totalSec = Math.floor(totalFrames / rate);
    const pad = (n) => String(Math.floor(n)).padStart(2, '0');
    return pad(totalSec / 3600) + ':' + pad((totalSec / 60) % 60) + ':' + pad(totalSec % 60) + ':' + pad(f);
  }

  function normalizeRangeItem(item, defaults) {
    const left = pctFromItem(item, 'left', defaults?.left ?? 0);
    let width = pctFromItem(item, 'width', defaults?.width ?? 0);
    if (item?.start_pct != null || item?.end_pct != null) {
      const start = pctFromItem(item, 'start', left);
      const end = pctFromItem(item, 'end', left + width);
      return { left: start, width: Math.max(0, end - start) };
    }
    return { left, width };
  }

  function normalizeTrackStates(data) {
    const tracks = data?.tracks || data?.track_states || {};
    const mode = data?.mode || 'qstory-segment';
    const defaults = mode === 'clip'
      ? { 'audio-1': 'off', video: 'on-visible', 'audio-2': 'off' }
      : { 'audio-1': 'on-visible', video: 'on-visible', 'audio-2': 'on-visible' };
    const out = {};
    TRACK_IDS.forEach((id) => {
      const raw = tracks[id]?.state || tracks[id] || defaults[id];
      out[id] = raw === 'off' ? 'off' : 'on-visible';
    });
    return out;
  }

  function ioPinsFromRanges(ranges, labelOpts) {
    const opts = labelOpts && typeof labelOpts === 'object' ? labelOpts : {};
    const inFallback = String(opts.in || 'I');
    const outFallback = String(opts.out || 'O');
    const active =
      (Array.isArray(ranges) ? ranges : []).find(
        (range) => String(range?.kind || range?.type || '') !== 'saved'
      ) || (Array.isArray(ranges) ? ranges[0] : null);
    if (!active) return [];
    const r = normalizeRangeItem(active, { left: 0, width: 0 });
    const inTc = String(active.in_label || active.start_label || '00:00:00:00');
    const outTc = String(active.out_label || active.end_label || 'OUT');
    const outLeft = Math.min(100, r.left + r.width);
    return [
      {
        id: String(active.id || active.range_id || 'io-in'),
        kind: 'in',
        left_pct: r.left,
        label: inFallback,
        key: inFallback,
        tc: inTc,
        selected: String(active.active_edge || '') === 'in',
      },
      {
        id: String(active.id || active.range_id || 'io-out') + ':out',
        kind: 'out',
        left_pct: outLeft,
        label: outFallback,
        key: outFallback,
        tc: outTc,
        selected: String(active.active_edge || '') === 'out',
      },
    ];
  }

  function normalizeModel(data) {
    const d = data || {};
    const dur = durationSec(d);
    const fps = Number(d.fps) > 0 ? Number(d.fps) : 25;
    const playheadRatio =
      d.playhead_ratio != null ? clamp01(d.playhead_ratio) : clampPct(d.playhead_pct ?? d.progress_pct) / 100;
    const mode = String(d.mode || d.timeline_mode || 'qstory-segment');
    const actions = d.actions && typeof d.actions === 'object' ? d.actions : {};
    const canDelete =
      actions.delete === true ||
      actions.can_delete === true ||
      d.deletable === true ||
      d.can_delete === true;
    return {
      id: String(d.part_id || d.id || d.clip_id || ''),
      clipId: String(d.clip_id || ''),
      projectId: String(d.project_id || d.projectId || ''),
      mode,
      type: classToken(d.type || d.qstoryline_type || ''),
      canDelete,
      focused: !!d.focused || !!d.selected,
      playing: !!d.playing,
      showPlayhead: d.show_playhead !== false,
      durationSec: dur,
      fps,
      inSeconds: Number(d.in_seconds ?? d.in_sec ?? 0),
      outSeconds: Number(d.out_seconds ?? d.out_sec ?? 0),
      playheadRatio,
      playheadTc: String(d.playhead_tc || d.playheadTc || '00:00:00:00'),
      tracks: normalizeTrackStates({ ...d, mode }),
      frames: Array.isArray(d.filmstrip_frames) ? d.filmstrip_frames : Array.isArray(d.frames) ? d.frames : [],
      markerSlots: Array.isArray(d.marker_slots) ? d.marker_slots : Array.isArray(d.slots) ? d.slots : [],
      covers: Array.isArray(d.covers) ? d.covers : [],
      markers: Array.isArray(d.markers) ? d.markers : [],
      inOutRanges: Array.isArray(d.in_out_ranges)
        ? d.in_out_ranges
        : Array.isArray(d.ranges)
          ? d.ranges
          : [],
      timelinePins: Array.isArray(d.timeline_pins)
        ? d.timeline_pins
        : Array.isArray(d.pins)
          ? d.pins
          : [],
      ioPins: Array.isArray(d.io_pins) && d.io_pins.length ? d.io_pins : [],
      segments: Array.isArray(d.segments) ? d.segments : [],
      audio: d.audio || {},
      waveform: d.waveform || {},
      labels: d.labels || {},
      filmstripSlots: Number(d.filmstrip_slots || d.slots_count || 10),
    };
  }

  function finalizeModel(model) {
    const next = { ...model };
    if (!next.ioPins.length && next.inOutRanges.length) {
      next.ioPins = ioPinsFromRanges(next.inOutRanges, {
        in: next.labels.in_shortcut || next.labels.in_pin,
        out: next.labels.out_shortcut || next.labels.out_pin,
      });
    }
    return next;
  }

  function slotHtml(slot, index) {
    const r = normalizeRangeItem(slot, { left: 0, width: 0 });
    const label = String(slot?.label || (slot?.has_cover ? 'pokriveno' : 'odsječak ' + (index + 1)));
    const id = String(slot?.slot_id || slot?.id || slot?.key || index);
    return (
      '<button type="button" class="qstory-main-timeline-marker-slot' +
      (slot?.selected ? ' is-selected' : '') +
      (slot?.has_cover ? ' has-cover' : '') +
      '" data-qnc-timeline-item="slot" data-slot-id="' +
      esc(id) +
      '" data-slot-index="' +
      esc(slot?.index ?? index) +
      '" style="left:' +
      r.left +
      '%;width:' +
      r.width +
      '%"><span class="qstory-main-timeline-marker-slot-label">' +
      esc(label) +
      '</span></button>'
    );
  }

  function coverFramesHtml(cover) {
    const frames = Array.isArray(cover?.frames) ? cover.frames : [];
    const imgs = frames
      .map((frame) => {
        const url = frameUrl(frame);
        if (!url) return '';
        return '<img src="' + esc(url) + '" alt="" loading="lazy" decoding="async">';
      })
      .join('');
    if (imgs) return '<div class="qstory-main-timeline-cover-strip">' + imgs + '</div>';
    return '<span class="qstory-main-timeline-cover-empty">' + esc(cover?.label || cover?.clip_id || 'pokrivanje') + '</span>';
  }

  function coverHtml(cover, index) {
    const r = normalizeRangeItem(cover, { left: 0, width: 0 });
    const id = String(cover?.cover_id || cover?.id || index);
    return (
      '<div class="qstory-main-timeline-cover-segment" data-qnc-timeline-item="cover" data-cover-id="' +
      esc(id) +
      '" style="left:' +
      r.left +
      '%;width:' +
      r.width +
      '%">' +
      coverFramesHtml(cover) +
      '</div>'
    );
  }

  function markerHtml(marker, index, markerFallback) {
    const left = pctFromItem(marker, 'left', pctFromItem(marker, 'pct', 0));
    const fallback = String(markerFallback || '—');
    return (
      '<span class="qstory-main-timeline-video-marker" data-qnc-timeline-item="marker" data-marker-id="' +
      esc(marker?.marker_id || marker?.id || index) +
      '" style="left:' +
      left +
      '%"><span class="qstory-main-timeline-video-marker-label">' +
      esc(marker?.label || marker?.tc || fallback) +
      '</span></span>'
    );
  }

  function rangeHtml(range, index) {
    const r = normalizeRangeItem(range, { left: 0, width: 0 });
    const id = String(range?.range_id || range?.id || index);
    const kind = classToken(range?.kind || range?.type || 'active');
    return (
      '<span class="qstory-main-timeline-in-out-range qstory-main-timeline-in-out-range-' +
      kind +
      '" data-range-id="' +
      esc(id) +
      '" style="left:' +
      r.left +
      '%;width:' +
      r.width +
      '%"><span class="qstory-main-timeline-range-label qstory-main-timeline-range-label-in">' +
      esc(range?.in_label || range?.start_label || 'IN') +
      '</span><span class="qstory-main-timeline-range-label qstory-main-timeline-range-label-out">' +
      esc(range?.out_label || range?.end_label || 'OUT') +
      '</span></span>'
    );
  }

  function pinHtml(pin, index) {
    const left = pctFromItem(pin, 'left', pctFromItem(pin, 'pct', 0));
    const kind = classToken(pin?.kind || pin?.type || 'marker');
    const label =
      kind === 'in'
        ? 'I'
        : kind === 'out'
          ? 'O'
          : 'M';
    const title =
      kind === 'marker'
        ? String(pin?.tc || pin?.label || 'M marker')
        : String(pin?.tc || (kind === 'out' ? 'OUT marker' : 'IN marker'));
    const edgeClass = left <= 0.5 ? ' is-start' : left >= 99.5 ? ' is-end' : '';
    const interactionAttrs =
      kind === 'marker'
        ? ' data-qnc-timeline-item="marker" data-marker-id="' +
          esc(pin?.marker_id || pin?.id || index) +
          '"'
        : kind === 'in' || kind === 'out'
          ? ' data-qnc-timeline-item="pin" data-pin-kind="' + esc(kind) + '"'
          : '';
    return (
      '<span class="qstory-main-timeline-pin qstory-main-timeline-pin-' +
      kind +
      edgeClass +
      (pin?.selected ? ' is-selected' : '') +
      '" data-pin-id="' +
      esc(pin?.pin_id || pin?.marker_id || pin?.id || index) +
      '"' +
      interactionAttrs +
      ' title="' +
      esc(title) +
      '" style="left:' +
      left +
      '%"><span class="qstory-main-timeline-pin-label">' +
      esc(label) +
      '</span><span class="qstory-main-timeline-pin-triangle"></span></span>'
    );
  }

  function segmentHtml(segment, index) {
    const r = normalizeRangeItem(segment, { left: 0, width: 0 });
    const type = classToken(segment?.type || 'tonovi');
    const frames = Array.isArray(segment?.frames) ? segment.frames : [];
    const frameHtml = frames
      .map((frame) => {
        const url = frameUrl(frame);
        return url
          ? '<img src="' + esc(url) + '" alt="" loading="lazy" decoding="async">'
          : '';
      })
      .join('');
    return (
      '<span class="qstory-main-timeline-segment type-' +
      type +
      (segment?.focused || segment?.selected ? ' is-focused' : '') +
      '" data-qnc-timeline-item="segment" data-segment-id="' +
      esc(segment?.part_id || segment?.id || index) +
      '" style="left:' +
      r.left +
      '%;width:' +
      r.width +
      '%">' +
      (frameHtml ? '<span class="qstory-main-timeline-segment-strip">' + frameHtml + '</span>' : '') +
      '<span class="qstory-main-timeline-segment-label">' +
      esc(segment?.label || '') +
      '</span></span>'
    );
  }

  function audioSegmentHtml(segment, index) {
    const r = normalizeRangeItem(segment, { left: 0, width: 0 });
    return (
      '<span class="qstory-main-timeline-audio-segment" data-qnc-timeline-item="audio-segment" data-audio-segment-id="' +
      esc(segment?.id || index) +
      '" style="left:' +
      r.left +
      '%;width:' +
      r.width +
      '%"></span>'
    );
  }

  function paintFilmstrip(panel, model) {
    const slot = panel.querySelector('[data-qnc-slot="filmstrip"]');
    if (!slot) return;
    if (!model.frames.length) {
      const text = model.labels.empty || 'Filmstrip nije zapisan u bazi';
      slot.innerHTML = '<div class="qstory-main-timeline-placeholder">' + esc(text) + '</div>';
      return;
    }
    slot.innerHTML = model.frames
      .map((frame) => {
        const url = frameUrl(frame);
        if (!url) return '';
        return '<div class="qstory-main-timeline-frame"><img src="' + esc(url) + '" alt="" loading="lazy" decoding="async"></div>';
      })
      .join('');
  }

  const VIDEO_AREA_SLOTS = {
    filmstrip: 1,
    'video-empty': 1,
    'in-out-ranges': 1,
    'io-pins': 1,
    'marker-slots': 1,
    'cover-layer': 1,
    'segment-layer': 1,
    'video-markers': 1,
  };
  const LANE_CHROME_SLOTS = {
    progress: 1,
    'timeline-pins': 1,
    playhead: 1,
    'segment-timecode': 1,
  };

  function layerTargets(panel, slotName) {
    const videoArea = panel.querySelector('[data-qnc-slot="video-area"]');
    const laneChrome = panel.querySelector('[data-qnc-slot="lane-chrome"]');
    if (VIDEO_AREA_SLOTS[slotName] && videoArea) {
      const layer = videoArea.querySelector('[data-qnc-slot="' + slotName + '"]');
      return layer ? [layer] : [];
    }
    if (LANE_CHROME_SLOTS[slotName] && laneChrome) {
      const layer = laneChrome.querySelector('[data-qnc-slot="' + slotName + '"]');
      return layer ? [layer] : [];
    }
    return Array.from(panel.querySelectorAll('[data-qnc-slot="' + slotName + '"]'));
  }

  function paintLayer(panel, slotName, html) {
    const targets = layerTargets(panel, slotName);
    if (!targets.length) return;
    targets.forEach((layer) => {
      layer.innerHTML = html;
    });
  }

  function paintTrackStates(panel, model) {
    TRACK_IDS.forEach((id) => {
      panel.querySelector('[data-track-id="' + id + '"]')?.setAttribute('data-track-state', model.tracks[id]);
      panel.querySelector('[data-track-label="' + id + '"]')?.setAttribute('data-track-state', model.tracks[id]);
    });
    const expanded = String(panel.dataset.expandedAudio || '');
    if (expanded && model.tracks[expanded] === 'off') setExpandedAudio(panel, '');
  }

  function syncVideoPinLaneBounds(panel) {
    const gap = '3px';
    const audioH = 'var(--qstory-main-timeline-audio-h)';
    const expandedH = 'var(--qstory-main-timeline-audio-expanded-h)';
    const expanded = String(panel.dataset.expandedAudio || '');
    const top = expanded === 'audio-1' ? expandedH : audioH;
    const bottom = expanded === 'audio-2' ? expandedH : audioH;
    panel.style.setProperty('--qstory-v-lane-top', 'calc(' + top + ' + ' + gap + ')');
    panel.style.setProperty('--qstory-v-lane-bottom', 'calc(' + bottom + ' + ' + gap + ')');
  }

  function setExpandedAudio(panel, trackId) {
    const next = trackId === 'audio-1' || trackId === 'audio-2' ? trackId : '';
    panel.dataset.expandedAudio = next;
    panel.classList.toggle('has-expanded-audio', !!next);
    ['audio-1', 'audio-2'].forEach((id) => {
      const expanded = id === next;
      panel.querySelector('[data-track-id="' + id + '"]')?.classList.toggle('is-audio-expanded', expanded);
      const button = panel.querySelector('[data-qstory-audio-toggle="' + id + '"]');
      if (button) button.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    });
    syncVideoPinLaneBounds(panel);
  }

  function paintPlayhead(panel, model) {
    const pct = model.playheadRatio * 100;
    const progress = panel.querySelector('[data-qnc-slot="progress"]');
    const playhead = panel.querySelector('[data-qnc-slot="playhead"]');
    const tc = panel.querySelector('[data-qnc-slot="segment-timecode"]');
    if (progress) progress.style.width = pct + '%';
    if (playhead) {
      playhead.style.transform = '';
      playhead.style.left = pct + '%';
    }
    if (tc) {
      tc.textContent = model.playheadTc || '00:00:00:00';
      tc.style.left = pct + '%';
      tc.classList.toggle('is-near-end', model.playheadRatio >= 0.82);
    }
    panel.classList.toggle(
      'has-playhead',
      model.showPlayhead && model.playheadRatio >= 0 && model.playheadRatio <= 1
    );
  }

  function paintIoDim(panel, model) {
    const videoArea = panel.querySelector('[data-qnc-slot="video-area"]');
    if (!videoArea) return;

    let inPct = 0;
    let outPct = 100;
    const activeRange =
      model.inOutRanges.find((range) => String(range?.kind || range?.type || '') !== 'saved') ||
      model.inOutRanges[0];

    if (activeRange) {
      const r = normalizeRangeItem(activeRange, { left: 0, width: 0 });
      inPct = r.left;
      outPct = Math.min(100, r.left + r.width);
    } else if (
      model.durationSec > 0 &&
      Number.isFinite(model.outSeconds) &&
      model.outSeconds > model.inSeconds
    ) {
      inPct = (model.inSeconds / model.durationSec) * 100;
      outPct = (model.outSeconds / model.durationSec) * 100;
    } else {
      videoArea.classList.remove('has-io-dim');
      videoArea.style.removeProperty('--qstory-main-timeline-io-in');
      videoArea.style.removeProperty('--qstory-main-timeline-io-out');
      return;
    }

    videoArea.style.setProperty('--qstory-main-timeline-io-in', inPct + '%');
    videoArea.style.setProperty('--qstory-main-timeline-io-out', outPct + '%');
    videoArea.classList.add('has-io-dim');
  }

  function paintWaveforms(panel, waveform) {
    [
      ['audio-1', 'a1'],
      ['audio-2', 'a2'],
    ].forEach(([trackId, lane]) => {
      const wave = panel.querySelector(
        '[data-track-id="' + trackId + '"] .qstory-main-timeline-audio-wave'
      );
      if (!wave) return;
      const ready = waveform?.[lane + '_ready'] === true;
      const url = String(waveform?.[lane + '_url'] || '').trim();
      wave.classList.toggle('has-real-waveform', ready && !!url);
      wave.classList.toggle(
        'is-unavailable',
        lane === 'a2' && waveform?.status === 'ready' && !ready
      );
      wave.style.backgroundImage =
        ready && url ? 'url("' + url.replace(/"/g, '%22') + '")' : '';
    });
  }

  function paint(panel, model) {
    panel.dataset.partId = model.id;
    panel.dataset.clipId = model.clipId;
    panel.dataset.qstoryMainTimelineMode = model.mode;
    panel.dataset.durationSec = String(model.durationSec);
    panel.dataset.timelineFps = String(model.fps);
    panel.dataset.qncPaintMarkers = String(model.markers.length);
    panel.dataset.qncPaintIoPins = String(model.ioPins.length);
    panel.dataset.qncPaintTimelinePins = String(model.timelinePins.length);
    const markerFallback = String(model.labels.marker_shortcut || model.labels.marker_pin || '—');
    const pinLabels = {
      marker: markerFallback,
      in: String(model.labels.in_shortcut || model.labels.in_pin || 'I'),
      out: String(model.labels.out_shortcut || model.labels.out_pin || 'O'),
    };
    panel.dataset.qncMarkerShortcut = markerFallback;
    panel.dataset.qncInShortcut = pinLabels.in;
    panel.dataset.qncOutShortcut = pinLabels.out;
    panel.classList.toggle('can-delete', !!model.id && model.canDelete);
    panel.classList.toggle('type-tonovi', model.type === 'tonovi');
    panel.classList.toggle('type-offovi', model.type === 'offovi');
    panel.classList.toggle('is-focused', model.focused);
    panel.classList.toggle('is-playing', model.playing);
    panel.classList.toggle('has-covers', model.covers.length > 0);
    paintTrackStates(panel, model);
    paintFilmstrip(panel, model);
    paintLayer(panel, 'marker-slots', model.markerSlots.map(slotHtml).join(''));
    paintLayer(panel, 'cover-layer', model.covers.map(coverHtml).join(''));
    const showVideoMarkers = model.mode !== 'qstory-segment' && model.mode !== 'virtual';
    paintLayer(
      panel,
      'video-markers',
      showVideoMarkers ? model.markers.map((marker, index) => markerHtml(marker, index, markerFallback)).join('') : '',
    );
    paintLayer(panel, 'in-out-ranges', model.inOutRanges.map(rangeHtml).join(''));
    paintLayer(panel, 'io-pins', model.ioPins.map((pin, index) => pinHtml(pin, index, pinLabels)).join(''));
    paintLayer(panel, 'timeline-pins', model.timelinePins.map((pin, index) => pinHtml(pin, index, pinLabels)).join(''));
    paintLayer(panel, 'segment-layer', model.segments.map(segmentHtml).join(''));
    paintLayer(panel, 'audio-1-segments', (model.audio['audio-1'] || []).map(audioSegmentHtml).join(''));
    paintLayer(panel, 'audio-2-segments', (model.audio['audio-2'] || []).map(audioSegmentHtml).join(''));
    const a1Label = panel.querySelector('[data-qnc-slot="audio-1-label"]');
    const a2Label = panel.querySelector('[data-qnc-slot="audio-2-label"]');
    if (a1Label) a1Label.textContent = model.labels.audio_1 || 'A1 - Kostur';
    if (a2Label) a2Label.textContent = model.labels.audio_2 || 'A2 - Audio iz klipa';
    paintWaveforms(panel, model.waveform);
    paintIoDim(panel, model);
    paintPlayhead(panel, model);
  }

  function migrateLaneChrome(panel) {
    if (!panel || panel.querySelector('[data-qnc-slot="lane-chrome"]')) return;
    const track = panel.querySelector('[data-qnc-slot="track"]');
    const stack = panel.querySelector('[data-qnc-slot="track-stack"]');
    if (!track || !stack) return;
    const chrome = document.createElement('div');
    chrome.className = 'qstory-main-timeline-lane-chrome';
    chrome.dataset.qncSlot = 'lane-chrome';
    chrome.setAttribute('aria-hidden', 'true');
    ['progress', 'timeline-pins', 'playhead', 'segment-timecode'].forEach((slot) => {
      const el = track.querySelector('[data-qnc-slot="' + slot + '"]');
      if (el) chrome.appendChild(el);
    });
    track.appendChild(chrome);
  }

  function ratioFromEvent(panel, ev) {
    const lane =
      panel.querySelector('[data-qnc-slot="video-block"]') ||
      panel.querySelector('[data-qnc-slot="lane-chrome"]') ||
      panel.querySelector('[data-qnc-slot="track-stack"]');
    const rect = lane?.getBoundingClientRect?.();
    if (!rect || rect.width <= 0) return 0;
    return clamp01((ev.clientX - rect.left) / rect.width);
  }

  function bind(panel) {
    if (panel.dataset.qncTimelineBound === '1') return;
    panel.dataset.qncTimelineBound = '1';

    panel.addEventListener('click', (ev) => {
      const audioToggle = ev.target.closest('[data-qstory-audio-toggle]');
      if (audioToggle) {
        ev.preventDefault();
        ev.stopPropagation();
        const trackId = String(audioToggle.dataset.qstoryAudioToggle || '');
        setExpandedAudio(panel, panel.dataset.expandedAudio === trackId ? '' : trackId);
        window.dispatchEvent(new Event('resize'));
        return;
      }

      const action = ev.target.closest('[data-qnc-action]');
      if (action) {
        ev.preventDefault();
        ev.stopPropagation();
        if (action.getAttribute('data-qnc-action') === 'delete') {
          const id = panel.dataset.partId || '';
          if (!id || !panel.classList.contains('can-delete')) return;
          emit(panel, 'qstory_main_timeline.delete', {
            id,
            mode: panel.dataset.qstoryMainTimelineMode || '',
            kind: panel.classList.contains('type-offovi') ? 'offovi' : 'tonovi',
            clip_id: panel.dataset.clipId || '',
          }, panel);
        }
        return;
      }

      const item = ev.target.closest('[data-qnc-timeline-item]');
      const ratio = ratioFromEvent(panel, ev);
      const duration = Math.max(0, Number(panel.dataset.durationSec || 0));
      const fps = Math.max(1, Number(panel.dataset.timelineFps || 25));
      const seconds = duration > 0 ? ratio * duration : 0;
      const frame = Math.round(seconds * fps);
      const seekPayload = {
        part_id: panel.dataset.partId || '',
        clip_id: panel.dataset.clipId || '',
        ratio,
        seconds,
        frame,
        tc: secondsToTimecode(seconds, fps),
        fps,
      };

      if (item) {
        const kind = item.getAttribute('data-qnc-timeline-item');
        if (kind === 'slot') {
          emit(
            panel,
            'qstory_main_timeline.slot.select',
            {
              part_id: panel.dataset.partId || '',
              slot_id: item.getAttribute('data-slot-id') || '',
              slot_index: Number(item.getAttribute('data-slot-index') || 0),
            },
            panel
          );
        } else if (kind === 'cover') {
          emit(
            panel,
            'qstory_main_timeline.cover.select',
            {
              part_id: panel.dataset.partId || '',
              cover_id: item.getAttribute('data-cover-id') || '',
            },
            panel
          );
        } else if (kind === 'marker') {
          emit(
            panel,
            'qstory_main_timeline.marker.select',
            {
              part_id: panel.dataset.partId || '',
              marker_id: item.getAttribute('data-marker-id') || '',
            },
            panel
          );
          return;
        } else if (kind === 'pin') {
          emit(
            panel,
            'qstory_main_timeline.pin.select',
            {
              part_id: panel.dataset.partId || '',
              clip_id: panel.dataset.clipId || '',
              pin_id: item.getAttribute('data-pin-id') || '',
              pin_kind: item.getAttribute('data-pin-kind') || '',
            },
            panel
          );
          return;
        }
      }

      emit(panel, 'qstory_main_timeline.seek', seekPayload, panel);
    });
  }

  function buildDom(container) {
    const el = (tag, cls, slot, extra) => {
      const e = document.createElement(tag);
      if (cls) e.className = cls;
      if (slot) e.dataset.qncSlot = slot;
      if (extra) Object.assign(e.dataset, extra);
      return e;
    };
    const panel = el('div', 'qnc-component qstory-main-timeline', null, {
      qncPanel: 'qstory-main-timeline', qncRef: 'part', qstoryMainTimelineMode: 'qstory-segment',
    });
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'qstory-main-timeline-delete';
    delBtn.dataset.qncAction = 'delete';
    delBtn.title = 'Obrisi';
    delBtn.textContent = '×';
    panel.appendChild(delBtn);

    const inner = el('div', 'qstory-main-timeline-inner', 'inner');
    const track = el('div', 'qstory-main-timeline-track', 'track');
    const stack = el('div', 'qstory-main-timeline-track-stack', 'track-stack');

    const a1row = el('div', 'qstory-main-timeline-track-row qstory-main-timeline-track-row-a1', null, { trackId: 'audio-1' });
    const a1lbl = el('button', 'qstory-main-timeline-track-label-left', 'track-label-a1', { qstoryAudioToggle: 'audio-1' });
    a1lbl.type = 'button';
    a1lbl.textContent = 'A1';
    a1lbl.title = 'Proširi ili sažmi A1';
    a1lbl.setAttribute('aria-expanded', 'false');
    const a1track = el('div', 'qstory-main-timeline-audio-track qstory-main-timeline-audio-primary', 'audio-1');
    const a1wave = el('span', 'qstory-main-timeline-audio-wave', null); a1wave.setAttribute('aria-hidden', 'true');
    const a1tl = el('span', 'qstory-main-timeline-track-label', 'audio-1-label'); a1tl.textContent = 'A1 - Kostur';
    const a1segs = el('div', 'qstory-main-timeline-audio-segments', 'audio-1-segments');
    a1track.append(a1wave, a1tl, a1segs);
    a1row.append(a1lbl, a1track);

    const vrow = el('div', 'qstory-main-timeline-track-row qstory-main-timeline-track-row-v', null, { trackId: 'video' });
    const vlbl = el('span', 'qstory-main-timeline-track-label-left', 'track-label-v'); vlbl.textContent = 'V';
    const vblock = el('div', 'qstory-main-timeline-video-block', 'video-block');
    const varea = el('div', 'qstory-main-timeline-video-area', 'video-area');
    varea.append(
      el('div', 'qstory-main-timeline-filmstrip', 'filmstrip'),
      el('div', 'qstory-main-timeline-video-empty', 'video-empty'),
      el('div', 'qstory-main-timeline-in-out-ranges', 'in-out-ranges'),
      el('div', 'qstory-main-timeline-marker-slots', 'marker-slots'),
      el('div', 'qstory-main-timeline-cover-layer', 'cover-layer'),
      el('div', 'qstory-main-timeline-segment-layer', 'segment-layer'),
      el('div', 'qstory-main-timeline-video-markers', 'video-markers'),
      el('div', 'qstory-main-timeline-io-pins', 'io-pins'),
    );
    vblock.appendChild(varea);
    vrow.append(vlbl, vblock);

    const a2row = el('div', 'qstory-main-timeline-track-row qstory-main-timeline-track-row-a2', null, { trackId: 'audio-2' });
    const a2lbl = el('button', 'qstory-main-timeline-track-label-left', 'track-label-a2', { qstoryAudioToggle: 'audio-2' });
    a2lbl.type = 'button';
    a2lbl.textContent = 'A2';
    a2lbl.title = 'Proširi ili sažmi A2';
    a2lbl.setAttribute('aria-expanded', 'false');
    const a2track = el('div', 'qstory-main-timeline-audio-track qstory-main-timeline-audio-secondary', 'audio-2');
    const a2wave = el('span', 'qstory-main-timeline-audio-wave qstory-main-timeline-audio-wave-secondary', null); a2wave.setAttribute('aria-hidden', 'true');
    const a2tl = el('span', 'qstory-main-timeline-track-label', 'audio-2-label'); a2tl.textContent = 'A2 - Audio iz klipa';
    const a2segs = el('div', 'qstory-main-timeline-audio-segments', 'audio-2-segments');
    a2track.append(a2wave, a2tl, a2segs);
    a2row.append(a2lbl, a2track);

    stack.append(a1row, vrow, a2row);
    track.appendChild(stack);

    const chrome = el('div', 'qstory-main-timeline-lane-chrome', 'lane-chrome'); chrome.setAttribute('aria-hidden', 'true');
    chrome.append(
      el('div', 'qstory-main-timeline-progress', 'progress'),
      el('div', 'qstory-main-timeline-pins', 'timeline-pins'),
      el('div', 'qstory-main-timeline-playhead', 'playhead'),
    );
    const tc = el('span', 'qnc-editorial-timecode qstory-main-timeline-segment-timecode', 'segment-timecode');
    tc.textContent = '00:00:00:00';
    chrome.appendChild(tc);
    track.appendChild(chrome);

    inner.appendChild(track);
    panel.appendChild(inner);
    container.appendChild(panel);
    return panel;
  }

  function mount(root, options) {
    let panel = panelRoot(root);
    if (!panel) panel = buildDom(root || document.createElement('div'));
    if (!panel) return null;
    migrateLaneChrome(panel);
    if (panel.dataset.qncComponentMounted === '1') return panel;
    panel.dataset.qncComponentMounted = '1';
    panel.dataset.hostPluginId = options?.pluginId || panel.dataset.hostPluginId || 'qstory';
    bind(panel);
    setExpandedAudio(panel, panel.dataset.expandedAudio || '');
    return panel;
  }

  function update(root, data, options) {
    const panel = panelRoot(root);
    if (!panel) return;
    if (panel.dataset.qncComponentMounted !== '1') mount(panel, options);
    else migrateLaneChrome(panel);
    if (options?.pluginId) panel.dataset.hostPluginId = options.pluginId;
    paint(panel, finalizeModel(normalizeModel(data)));
  }

  function updatePlayback(root, data, options) {
    const panel = panelRoot(root);
    if (!panel) return;
    if (panel.dataset.qncComponentMounted !== '1') mount(panel, options);
    else migrateLaneChrome(panel);
    if (options?.pluginId) panel.dataset.hostPluginId = options.pluginId;
    const ratio = clamp01(data?.playhead_ratio ?? data?.ratio ?? data?.playheadRatio ?? 0);
    const playing = !!data?.playing;
    const focused = !!(data?.focused ?? data?.selected);
    panel.classList.toggle('is-playing', playing);
    panel.classList.toggle('is-focused', focused);
    paintPlayhead(panel, {
      playheadRatio: ratio,
      showPlayhead: data?.show_playhead !== false,
      playheadTc: data?.playhead_tc || data?.playheadTc || '00:00:00:00',
    });
  }

  function updatePlayheadOverlay(root, data, options) {
    const panel = panelRoot(root);
    if (!panel) return;
    if (panel.dataset.qncComponentMounted !== '1') mount(panel, options);
    const playhead = panel.querySelector('[data-qnc-slot="playhead"]');
    const progress = panel.querySelector('[data-qnc-slot="progress"]');
    const tc = panel.querySelector('[data-qnc-slot="segment-timecode"]');
    if (!playhead) return;
    const ratio = clamp01(data?.playhead_ratio ?? data?.ratio ?? data?.playheadRatio ?? 0);
    const left = (ratio * 100).toFixed(4) + '%';
    playhead.style.left = left;
    playhead.style.transform = 'translate3d(0,0,0)';
    if (progress) progress.style.width = left;
    if (tc) {
      tc.textContent = data?.playhead_tc || data?.playheadTc || tc.textContent || '00:00:00:00';
      tc.style.left = left;
      tc.classList.toggle('is-near-end', ratio >= 0.82);
    }
    panel.classList.toggle('has-playhead', data?.show_playhead !== false);
  }

  const sdk = {
    PANEL_ID,
    TRACK_IDS: TRACK_IDS.slice(),
    normalizeModel,
    secondsToTimecode,
    mount,
    update,
    updatePlayback,
    updatePlayheadOverlay,
  };

  QNC.qstoryMainTimelineSdk = sdk;
  QNC.components.register(PANEL_ID, {
    PANEL_ID,
    mount,
    update,
    updatePlayback,
    updatePlayheadOverlay,
    sdk,
  });
})(window.QNC);
