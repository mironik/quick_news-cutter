/* qstory-wrap-timeline — wrapper za sve segmente.
   Svaki segment = jedan puni wrap red.
   Ovaj komponent kreira samo containere; qstory-main-timeline gradi unutarnju strukturu. */
window.QNC = window.QNC || {};

(function (QNC) {
  const PANEL_ID = 'qstory-wrap-timeline';
  const ROW_ATTR = 'data-qswt-part-id';

  function panelRoot(root) {
    if (!root) return null;
    if (root.matches?.('[data-qnc-panel="' + PANEL_ID + '"]')) return root;
    return root.querySelector?.('[data-qnc-panel="' + PANEL_ID + '"]') || null;
  }

  function emit(panel, action, payload) {
    const pluginId = panel?.dataset?.hostPluginId || 'qstory';
    if (QNC.emitComponent) {
      QNC.emitComponent(pluginId, PANEL_ID, action, payload || {}, { root: panel, target: panel });
    }
  }

  function findRow(panel, partId) {
    return panel.querySelector('[' + ROW_ATTR + '="' + CSS.escape(partId) + '"]') || null;
  }

  function ensureRow(panel, partId, index) {
    let row = findRow(panel, partId);
    if (!row) {
      row = document.createElement('section');
      row.className = 'qnc-qswt-row' + (index === 0 ? ' qnc-qswt-row-first' : '');
      row.setAttribute(ROW_ATTR, partId);
    }
    const current = panel.children[index] || null;
    if (current !== row) panel.insertBefore(row, current);
    return row;
  }

  const SHORT_LABELS = { 'audio-1': 'A1', 'video': 'V', 'audio-2': 'A2' };

  function setShortLabels(row) {
    row.querySelectorAll('[data-track-id]').forEach((trackRow) => {
      const label = trackRow.querySelector('.qstory-main-timeline-track-label-left');
      if (label) label.textContent = SHORT_LABELS[trackRow.dataset.trackId] || '';
    });
  }

  function clearLabels(row) {
    row.querySelectorAll('.qstory-main-timeline-track-label-left').forEach((el) => {
      el.textContent = '';
      el.setAttribute('aria-hidden', 'true');
    });
  }

  function mount(root, opts) {
    const panel = panelRoot(root);
    if (!panel) return null;
    if (panel.dataset.qncComponentMounted === '1') return panel;
    panel.dataset.qncComponentMounted = '1';
    panel.dataset.hostPluginId = opts?.pluginId || 'qstory';
    return panel;
  }

  function update(root, model, opts) {
    const panel = panelRoot(root);
    if (!panel) return;
    if (panel.dataset.qncComponentMounted !== '1') mount(panel, opts);
    panel.dataset.hostPluginId = opts?.pluginId || panel.dataset.hostPluginId || 'qstory';

    const segments = Array.isArray(model?.segments) ? model.segments : [];

    if (!segments.length) {
      panel.innerHTML = '<div class="qnc-qswt-empty">Nema segmenata — dodaj ton ili off segment.</div>';
      return;
    }

    const mainTimeline = QNC.components?.get?.('qstory-main-timeline');
    if (!mainTimeline) return;

    /* Ukloni redove koji više ne postoje */
    const keep = new Set(segments.map((s) => s.part_id));
    Array.from(panel.querySelectorAll('[' + ROW_ATTR + ']')).forEach((row) => {
      if (!keep.has(row.getAttribute(ROW_ATTR))) row.remove();
    });

    segments.forEach((seg, index) => {
      if (!seg?.part_id) return;
      const row = ensureRow(panel, seg.part_id, index);
      mainTimeline.mount?.(row, opts);
      mainTimeline.update?.(row, seg, opts);
      if (index === 0) setShortLabels(row);
      else clearLabels(row);
    });
  }

  function updatePlayback(root, data, opts) {
    const panel = panelRoot(root);
    if (!panel) return;
    const mainTimeline = QNC.components?.get?.('qstory-main-timeline');
    if (!mainTimeline?.updatePlayback) return;
    const onlyPartId = String(data?.onlyPartId || '').trim();
    Array.from(panel.querySelectorAll('[' + ROW_ATTR + ']')).forEach((row) => {
      const partId = row.getAttribute(ROW_ATTR) || '';
      if (onlyPartId && partId !== onlyPartId) return;
      const rowData = data?.byPart?.[partId] || data;
      mainTimeline.updatePlayback(row, rowData, opts);
    });
  }

  function updatePlayheadOverlay(root, data, opts) {
    const panel = panelRoot(root);
    if (!panel) return;
    const mainTimeline = QNC.components?.get?.('qstory-main-timeline');
    if (!mainTimeline?.updatePlayheadOverlay) return;
    const onlyPartId = String(data?.onlyPartId || '').trim();
    Array.from(panel.querySelectorAll('[' + ROW_ATTR + ']')).forEach((row) => {
      const partId = row.getAttribute(ROW_ATTR) || '';
      if (onlyPartId && partId !== onlyPartId) return;
      mainTimeline.updatePlayheadOverlay(row, data?.byPart?.[partId] || data, opts);
    });
  }

  if (QNC.components?.register) {
    QNC.components.register(PANEL_ID, { mount, update, updatePlayback, updatePlayheadOverlay });
  }
})(window.QNC);
