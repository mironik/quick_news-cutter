/* Main timeline — Design Studio lab for app/components/story-cut-part. */
(function () {
  const COMPONENT_HTML = '/app/components/story-cut-part/component.html';
  const COMPONENT_JS = '/app/components/story-cut-part/component.js';
  const PANEL_SEL = '[data-qnc-panel="main-timeline"]';

  let timelineHost = null;
  let activeDemoId = 'tonovi';
  let scriptLoading = null;

  const DEMOS = {
    tonovi: {
      label: 'Tonovi segment',
      data: {
        part_id: 'story-part-001',
        clip_id: 'mironik_1101',
        mode: 'story-segment',
        type: 'tonovi',
        focused: true,
        duration_sec: 36,
        fps: 25,
        playhead_ratio: 0.34,
        tracks: { 'audio-1': 'on-visible', video: 'on-visible', 'audio-2': 'on-visible' },
        filmstrip_frames: demoFrames('tonovi'),
        marker_slots: [
          { id: 'slot-1', index: 0, left_pct: 8, width_pct: 16, label: 'slot 1', selected: true },
          { id: 'slot-2', index: 1, left_pct: 34, width_pct: 22, label: 'slot 2', has_cover: true },
          { id: 'slot-3', index: 2, left_pct: 68, width_pct: 15, label: 'slot 3' },
        ],
        covers: [
          { id: 'cover-1', left_pct: 34, width_pct: 22, label: 'pokrivanje', frames: demoFrames('cover').slice(0, 4) },
        ],
        markers: [
          { id: 'm-in', left_pct: 8, label: 'IN' },
          { id: 'm-out', left_pct: 56, label: 'OUT' },
          { id: 'm-1', left_pct: 72, label: 'M' },
        ],
        in_out_ranges: [
          {
            id: 'range-active',
            kind: 'active',
            left_pct: 8,
            width_pct: 48,
            in_label: '00:00:02:08',
            out_label: '00:00:19:04',
          },
        ],
        timeline_pins: [
          { id: 'pin-in', kind: 'in', left_pct: 8, label: '00:00:02:08' },
          { id: 'pin-out', kind: 'out', left_pct: 56, label: '00:00:19:04' },
          { id: 'pin-m', kind: 'marker', left_pct: 72, label: 'M' },
        ],
        audio: {
          'audio-1': [{ id: 'a1-1', left_pct: 0, width_pct: 100 }],
          'audio-2': [{ id: 'a2-1', left_pct: 34, width_pct: 22 }],
        },
      },
    },
    offovi: {
      label: 'Off segment',
      data: {
        part_id: 'story-part-002',
        clip_id: 'mironik_off_01',
        mode: 'story-segment',
        type: 'offovi',
        focused: true,
        duration_sec: 18,
        fps: 25,
        playhead_ratio: 0.18,
        tracks: { 'audio-1': 'on-visible', video: 'on-visible', 'audio-2': 'on-visible' },
        filmstrip_frames: demoFrames('off'),
        marker_slots: [
          { id: 'off-slot-1', index: 0, left_pct: 10, width_pct: 24, label: 'off 1', selected: true },
          { id: 'off-slot-2', index: 1, left_pct: 42, width_pct: 18, label: 'off 2' },
        ],
        covers: [],
        markers: [
          { id: 'off-in', left_pct: 10, label: 'IN' },
          { id: 'off-out', left_pct: 34, label: 'OUT' },
        ],
        audio: {
          'audio-1': [{ id: 'off-a1', left_pct: 0, width_pct: 100 }],
          'audio-2': [],
        },
      },
    },
    virtual: {
      label: 'Virtual timeline',
      data: {
        part_id: 'story-virtual',
        mode: 'virtual',
        type: 'tonovi',
        focused: true,
        duration_sec: 86,
        fps: 25,
        playhead_ratio: 0.58,
        tracks: { 'audio-1': 'on-visible', video: 'on-visible', 'audio-2': 'on-visible' },
        segments: [
          { id: 'seg-1', type: 'tonovi', label: 'Izjava 1', left_pct: 0, width_pct: 26, focused: true },
          { id: 'seg-2', type: 'offovi', label: 'Off 1', left_pct: 26, width_pct: 18 },
          { id: 'seg-3', type: 'tonovi', label: 'Izjava 2', left_pct: 44, width_pct: 31 },
          { id: 'seg-4', type: 'offovi', label: 'Off 2', left_pct: 75, width_pct: 25 },
        ],
        marker_slots: [
          { id: 'vt-slot-1', index: 0, left_pct: 28, width_pct: 12, label: 'slot 1', has_cover: true },
          { id: 'vt-slot-2', index: 1, left_pct: 61, width_pct: 11, label: 'slot 2' },
        ],
        covers: [
          { id: 'vt-cover-1', left_pct: 28, width_pct: 12, label: 'cover' },
        ],
        markers: [
          { id: 'vt-m-1', left_pct: 28, label: 'M1' },
          { id: 'vt-m-2', left_pct: 40, label: 'M2' },
          { id: 'vt-m-3', left_pct: 72, label: 'M3' },
        ],
        audio: {
          'audio-1': [
            { id: 'vt-a1-1', left_pct: 0, width_pct: 26 },
            { id: 'vt-a1-2', left_pct: 26, width_pct: 18 },
            { id: 'vt-a1-3', left_pct: 44, width_pct: 31 },
            { id: 'vt-a1-4', left_pct: 75, width_pct: 25 },
          ],
          'audio-2': [{ id: 'vt-a2-1', left_pct: 28, width_pct: 12 }],
        },
        labels: { empty: 'Virtual timeline' },
      },
    },
  };

  function esc(v) {
    return String(v || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function svgFrame(label, index, colors) {
    const hue = (index * 11) % 36;
    const bgA = colors[0];
    const bgB = colors[1];
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90" viewBox="0 0 160 90">' +
      '<defs><linearGradient id="g" x1="0" x2="1" y1="0" y2="1">' +
      '<stop offset="0" stop-color="' +
      bgA +
      '"/><stop offset="1" stop-color="' +
      bgB +
      '"/></linearGradient></defs>' +
      '<rect width="160" height="90" fill="url(#g)"/>' +
      '<rect x="' +
      (18 + hue) +
      '" y="16" width="52" height="58" rx="2" fill="rgba(255,255,255,.16)"/>' +
      '<rect x="' +
      (78 - hue / 3) +
      '" y="22" width="46" height="46" rx="2" fill="rgba(0,0,0,.22)"/>' +
      '<text x="10" y="78" fill="rgba(255,255,255,.72)" font-family="Arial" font-size="11">' +
      label +
      ' ' +
      String(index + 1) +
      '</text>' +
      '</svg>';
    return 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(svg);
  }

  function demoFrames(kind) {
    const colors =
      kind === 'cover'
        ? ['#29425c', '#263022']
        : kind === 'off'
          ? ['#293342', '#1d252d']
          : ['#403326', '#26333d'];
    return Array.from({ length: 12 }, (_, i) => ({ url: svgFrame(kind, i, colors) }));
  }

  function loadScriptOnce(src, id) {
    if (window.QNC?.components?.get?.('main-timeline')) return Promise.resolve();
    if (scriptLoading) return scriptLoading;
    scriptLoading = new Promise((resolve, reject) => {
      const existing = document.getElementById(id);
      if (existing) {
        resolve();
        return;
      }
      const el = document.createElement('script');
      el.id = id;
      el.src = src;
      el.onload = () => resolve();
      el.onerror = () => reject(new Error('Skripta nije učitana: ' + src));
      document.body.appendChild(el);
    });
    return scriptLoading;
  }

  function componentApi() {
    const api = window.QNC?.components?.get?.('main-timeline');
    if (!api || typeof api.update !== 'function') {
      throw new Error('main-timeline komponenta nije registrirana u QNC.components');
    }
    return api;
  }

  function renderControls(sidebar) {
    if (!sidebar) return;
    const demo = DEMOS[activeDemoId] || DEMOS.tonovi;
    sidebar.innerHTML =
      '<div class="qnc-design-component-lab qnc-design-main-timeline-controls">' +
      '<h4>Main timeline</h4>' +
      '<p class="muted qnc-design-hint">Preview koristi app komponentu <code>app/components/story-cut-part</code>. Orkestrator u pravom tabu šalje snapshot iz baze.</p>' +
      '<label class="qnc-ui-label">Demo stanje</label>' +
      '<select class="qnc-ui-select" data-mt-demo>' +
      Object.entries(DEMOS)
        .map(
          ([id, item]) =>
            '<option value="' +
            esc(id) +
            '"' +
            (id === activeDemoId ? ' selected' : '') +
            '>' +
            esc(item.label) +
            '</option>'
        )
        .join('') +
      '</select>' +
      '<div class="qnc-design-track-row"><span>Component ID</span><span class="qnc-ui-chip">main-timeline</span></div>' +
      '<div class="qnc-design-track-row"><span>Path</span><span class="qnc-ui-chip">story-cut-part</span></div>' +
      '<div class="qnc-design-track-row"><span>Demo</span><span class="qnc-ui-chip">' +
      esc(demo.label) +
      '</span></div>' +
      '</div>';

    sidebar.querySelector('[data-mt-demo]')?.addEventListener('change', (ev) => {
      activeDemoId = ev.target.value;
      paint();
      renderControls(sidebar);
    });
  }

  function paint() {
    if (!timelineHost) return;
    componentApi().update(timelineHost, DEMOS[activeDemoId]?.data || DEMOS.tonovi.data, {
      pluginId: 'design-tools',
    });
  }

  async function mount(previewEl, sidebarEl) {
    await loadScriptOnce(COMPONENT_JS + '?v=57', 'qnc-main-timeline-component-js');
    const res = await fetch(COMPONENT_HTML, { cache: 'no-store' });
    if (!res.ok) throw new Error('main-timeline HTML nije učitan');

    previewEl.innerHTML =
      '<div class="qnc-design-main-timeline-host"><div class="qnc-design-main-timeline-frame">' +
      (await res.text()) +
      '</div></div>';
    timelineHost = previewEl.querySelector(PANEL_SEL);
    if (!timelineHost) throw new Error('Nema main-timeline root');

    paint();
    renderControls(sidebarEl);
    return timelineHost;
  }

  window.QNCDesignMainTimeline = { mount };
})();
