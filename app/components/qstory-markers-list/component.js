/* QStory markers list — render + emit qstory.marker.* intents. */
window.QNC = window.QNC || {};

(function (QNC) {
  const PANEL_ID = 'qstory-markers-list';

  const ACTION_MAP = {
    'add-marker': 'qstory.marker.create',
    'marker-delete': 'qstory.marker.delete',
    'marker-update': 'qstory.marker.update',
  };

  function panelRoot(root) {
    if (!root) return null;
    if (root.matches?.('[data-qnc-panel="' + PANEL_ID + '"]')) return root;
    return root.querySelector?.('[data-qnc-panel="' + PANEL_ID + '"]') || null;
  }

  function emit(pluginId, action, payload) {
    if (QNC.emitComponent) {
      return QNC.emitComponent(pluginId || 'qstory', PANEL_ID, action, payload || {});
    }
    return Promise.resolve();
  }

  function esc(v) {
    return String(v || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatSec(sec) {
    const n = Number(sec);
    if (!Number.isFinite(n)) return '0';
    return n.toFixed(3).replace(/\.?0+$/, '');
  }

  function bindPanel(panel, pluginId) {
    if (panel._qncQStoryMarkersBound) return;
    panel._qncQStoryMarkersBound = true;
    panel.addEventListener('click', (ev) => {
      const btn = ev.target.closest?.('[data-action]');
      if (!btn || btn.disabled) return;
      const raw = btn.getAttribute('data-action') || '';
      const busAction = ACTION_MAP[raw];
      if (!busAction) return;
      ev.preventDefault();
      if (raw === 'add-marker') {
        const input = panel.querySelector('[data-qnc-slot="timeline-sec"]');
        const timelineSec = Number(input?.value);
        if (!Number.isFinite(timelineSec) || timelineSec < 0) return;
        emit(pluginId, busAction, { timeline_sec: timelineSec });
        return;
      }
      const markerId = btn.getAttribute('data-marker-id') || '';
      if (!markerId) return;
      if (raw === 'marker-delete') {
        emit(pluginId, busAction, { marker_id: markerId });
      } else if (raw === 'marker-update') {
        const row = btn.closest('.qnc-qstory-marker-row');
        const timelineSec = Number(row?.querySelector('[data-marker-sec]')?.value);
        const label = String(row?.querySelector('[data-marker-label]')?.value || '').trim();
        if (!Number.isFinite(timelineSec) || timelineSec < 0) return;
        emit(pluginId, busAction, {
          marker_id: markerId,
          timeline_sec: timelineSec,
          label,
        });
      }
    });
  }

  function mount(root, options) {
    const panel = panelRoot(root);
    if (!panel || panel.dataset.qncComponentMounted === '1') return panel;
    panel.dataset.qncComponentMounted = '1';
    const pluginId = options?.pluginId || panel.dataset.hostPluginId || 'qstory';
    panel.dataset.hostPluginId = pluginId;
    bindPanel(panel, pluginId);
    return panel;
  }

  function update(root, data, options) {
    const panel = panelRoot(root);
    if (!panel) return;
    const pluginId = options?.pluginId || panel.dataset.hostPluginId || 'qstory';
    if (panel.dataset.qncComponentMounted !== '1') mount(panel, options);
    bindPanel(panel, pluginId);
    const busy = !!data?.busy;
    const markers = Array.isArray(data?.markers) ? data.markers : [];
    panel.querySelector('[data-action="add-marker"]')?.toggleAttribute('disabled', busy);
    panel.querySelector('[data-qnc-slot="timeline-sec"]')?.toggleAttribute('disabled', busy);
    const list = panel.querySelector('[data-qnc-slot="markers"]');
    const empty = panel.querySelector('[data-qnc-slot="empty"]');
    if (empty) empty.hidden = markers.length > 0;
    if (!list) return;
    list.innerHTML = markers
      .map((marker, idx) => {
        const id = esc(marker.marker_id);
        const sec = formatSec(marker.timeline_sec);
        const tc = String(marker.tc || '').trim();
        const label = String(marker.label || '').trim();
        const labelText = label ? esc(label) : tc ? esc(tc) : sec + ' s';
        const locked = Number(marker.timeline_sec || 0) < 0.001;
        return (
          '<li class="qnc-qstory-marker-row">' +
          '<span class="qnc-qstory-marker-index">' +
          (idx + 1) +
          '.</span>' +
          '<input type="text" class="qnc-qstory-marker-label-input" data-marker-label value="' +
          labelText +
          '" aria-label="Naziv M markera"' +
          (busy || locked ? ' disabled' : '') +
          '>' +
          '<input type="number" class="qnc-qstory-marker-sec-input" data-marker-sec min="0" step="0.001" value="' +
          sec +
          '" aria-label="Vrijeme M markera"' +
          (busy || locked ? ' disabled' : '') +
          '>' +
          '<span class="qnc-qstory-marker-actions">' +
          '<button type="button" data-action="marker-update" data-marker-id="' +
          id +
          '"' +
          (busy || locked ? ' disabled' : '') +
          '>Spremi</button>' +
          '<button type="button" data-action="marker-delete" data-marker-id="' +
          id +
          '"' +
          (busy || locked ? ' disabled' : '') +
          '>×</button>' +
          '</span></li>'
        );
      })
      .join('');
  }

  QNC.components.register(PANEL_ID, { mount, update });
})(window.QNC);
