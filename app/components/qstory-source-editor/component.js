/* QStory source editor — prezentacijska SDK komponenta bez poslovnog stanja i DB pristupa. */
window.QNC = window.QNC || {};

(function (QNC) {
  const PANEL_ID = 'qstory-source-editor';

  function panelRoot(root) {
    if (!root) return null;
    if (root.matches?.('[data-qnc-panel="' + PANEL_ID + '"]')) return root;
    return root.querySelector?.('[data-qnc-panel="' + PANEL_ID + '"]') || null;
  }

  function build(root) {
    if (!root) return null;
    const panel = document.createElement('section');
    panel.className = 'qnc-component qstory-source-editor';
    panel.dataset.qncPanel = PANEL_ID;
    panel.innerHTML =
      '<div class="qstory-source-empty" data-qnc-slot="empty" hidden></div>' +
      '<div class="qstory-source-editor-workspace" data-qnc-slot="workspace">' +
        '<header class="qstory-source-editor-header">' +
          '<strong data-qnc-slot="clip">Odaberi klip</strong>' +
          '<span>IN <b data-qnc-slot="in">00:00:00:00</b></span>' +
          '<span>OUT <b data-qnc-slot="out">00:00:00:00</b></span>' +
          '<span>Trajanje <b data-qnc-slot="duration">00:00:00:00</b></span>' +
          '<button type="button" data-qstory-source-action="save">Spremi virtualni kadar</button>' +
          '<button type="button" class="is-primary" data-qstory-source-action="save-add">Spremi + dodaj segment</button>' +
        '</header>' +
        '<div class="qstory-source-editor-timeline" data-qnc-slot="timeline"></div>' +
      '</div>';
    root.replaceChildren(panel);
    return panel;
  }

  function emit(panel, action) {
    if (!QNC.emitComponent) return;
    QNC.emitComponent(
      panel.dataset.hostPluginId || 'qstory',
      PANEL_ID,
      'qstory_source_editor.action',
      { action },
      { root: panel, target: panel }
    );
  }

  function bind(panel) {
    if (panel.dataset.qncSourceEditorBound === '1') return;
    panel.dataset.qncSourceEditorBound = '1';
    panel.addEventListener('click', (event) => {
      const button = event.target.closest?.('[data-qstory-source-action]');
      if (!button || !panel.contains(button)) return;
      event.preventDefault();
      event.stopPropagation();
      emit(panel, String(button.dataset.qstorySourceAction || ''));
    });
  }

  function mount(root, options) {
    let panel = panelRoot(root);
    if (!panel) panel = build(root);
    if (!panel) return null;
    panel.dataset.hostPluginId = options?.pluginId || panel.dataset.hostPluginId || 'qstory';
    if (panel.dataset.qncComponentMounted !== '1') {
      panel.dataset.qncComponentMounted = '1';
      bind(panel);
    }
    return panel;
  }

  function setText(panel, slot, value) {
    const node = panel.querySelector('[data-qnc-slot="' + slot + '"]');
    if (node) node.textContent = String(value || '');
  }

  function update(root, model, options) {
    const panel = mount(root, options);
    if (!panel) return;
    const empty = panel.querySelector('[data-qnc-slot="empty"]');
    const workspace = panel.querySelector('[data-qnc-slot="workspace"]');
    const isEmpty = !!model?.empty;
    if (empty) {
      empty.hidden = !isEmpty;
      empty.textContent = String(model?.empty_text || '');
    }
    if (workspace) workspace.hidden = isEmpty;
    if (isEmpty) return;

    setText(panel, 'clip', model?.clip_label);
    setText(panel, 'in', model?.in_label);
    setText(panel, 'out', model?.out_label);
    setText(panel, 'duration', model?.duration_label);

    const timelineHost = panel.querySelector('[data-qnc-slot="timeline"]');
    const timeline = QNC.components?.get?.('qstory-main-timeline');
    if (timelineHost && timeline && model?.timeline) {
      timeline.mount?.(timelineHost, options);
      timeline.update?.(timelineHost, model.timeline, options);
    }
  }

  function updatePlayback(root, model, options) {
    const panel = panelRoot(root);
    const timelineHost = panel?.querySelector?.('[data-qnc-slot="timeline"]');
    const timeline = QNC.components?.get?.('qstory-main-timeline');
    if (!timelineHost || !timeline?.updatePlayback) return;
    timeline.updatePlayback(timelineHost, model || {}, options);
  }

  QNC.components?.register?.(PANEL_ID, {
    mount,
    update,
    updatePlayback,
  });
})(window.QNC);
