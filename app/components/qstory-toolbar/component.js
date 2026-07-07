/* QStory toolbar — Jetson header (render + refresh intent). */
window.QNC = window.QNC || {};

(function (QNC) {
  const PANEL_ID = 'qstory-toolbar';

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

  function ensurePlayButton(panel) {
    if (!panel || panel.querySelector('[data-action="play-toggle"]')) return;
    const group = panel.querySelector('.qstory-toolbar-actions');
    if (!group) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'qnc-ui-button qstory-toolbar-play';
    btn.dataset.action = 'play-toggle';
    btn.title = 'Play / Pauza (Space)';
    btn.textContent = 'Play';
    group.insertBefore(btn, group.firstChild);
  }

  function ensureCreateButtons(panel) {
    if (!panel || panel.querySelector('[data-action="create-part"]')) return;
    const title = panel.querySelector('.tab-title');
    const group = document.createElement('div');
    group.className = 'qstory-toolbar-actions';
    group.setAttribute('aria-label', 'QStory segmenti');
    group.innerHTML =
      '<button type="button" class="qnc-ui-button" data-action="create-part" data-kind="tonovi" title="">—</button>' +
      '<button type="button" class="qnc-ui-button qnc-ui-button-quiet" data-action="create-part" data-kind="offovi" title="">—</button>';
    if (title?.nextSibling) title.parentNode.insertBefore(group, title.nextSibling);
    else panel.insertBefore(group, panel.firstChild);
  }

  function ensureExportButton(panel) {
    if (!panel || panel.querySelector('[data-action="export-xml"]')) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'qnc-ui-button';
    btn.dataset.action = 'export-xml';
    btn.title = 'Export za DaVinci Resolve';
    btn.textContent = 'Export XML';
    const refresh = panel.querySelector('[data-action="refresh"]');
    panel.insertBefore(btn, refresh || null);
  }

  function mount(root, options) {
    const panel = panelRoot(root);
    if (!panel || panel.dataset.qncComponentMounted === '1') return panel;
    panel.dataset.qncComponentMounted = '1';
    ensureCreateButtons(panel);
    ensurePlayButton(panel);
    ensureExportButton(panel);
    const pluginId = options?.pluginId || panel.dataset.hostPluginId || 'qstory';
    panel.dataset.hostPluginId = pluginId;
    panel.addEventListener('click', (ev) => {
      const btn = ev.target.closest?.('[data-action]');
      if (!btn || btn.disabled) return;
      const action = btn.dataset.action || '';
      ev.preventDefault();
      if (action === 'refresh') {
        emit(pluginId, 'qstory.refresh', {});
        return;
      }
      if (action === 'export-xml') {
        emit(pluginId, 'qstory.export_xml', {});
        return;
      }
      if (action === 'play-toggle') {
        emit(pluginId, 'qstory.play_toggle', {});
        return;
      }
      if (action === 'create-part') {
        emit(pluginId, 'qstory.part.create', { kind: btn.dataset.kind || 'tonovi' });
      }
    });
    return panel;
  }

  function update(root, data, options) {
    const panel = panelRoot(root);
    if (!panel) return;
    if (panel.dataset.qncComponentMounted !== '1') mount(panel, options);
    ensureCreateButtons(panel);
    ensurePlayButton(panel);
    ensureExportButton(panel);
    const m = data || {};
    const shots = Array.isArray(m.virtual_shots) ? m.virtual_shots.length : 0;
    const shotEl = panel.querySelector('[data-qnc-slot="shot-count"]');
    if (shotEl) {
      shotEl.textContent = shots + (shots === 1 ? ' kadar' : ' kadrova');
      shotEl.classList.toggle('muted', shots === 0);
    }
    const draftEl = panel.querySelector('[data-qnc-slot="draft-status"]');
    if (draftEl) {
      if (m.committed_at) {
        draftEl.textContent = 'Montaža spremljena · ' + m.committed_at;
        draftEl.className = 'qstory-draft-status ok';
      } else if (m.draft_updated_at) {
        draftEl.textContent = 'Radna verzija · ' + m.draft_updated_at;
        draftEl.className = 'qstory-draft-status muted';
      } else {
        draftEl.textContent = 'Radna verzija';
        draftEl.className = 'qstory-draft-status muted';
      }
    }
    panel.querySelectorAll('[data-action]').forEach((btn) => {
      const action = btn.dataset.action || '';
      const isPlay = action === 'play-toggle';
      const isCreate = action === 'create-part';
      const isRefresh = action === 'refresh';
      const isExport = action === 'export-xml';
      const disabled =
        (isPlay && (!!m.busy || m.can_play === false)) ||
        (isExport && (!Array.isArray(m.parts) || m.parts.length === 0)) ||
        (!isPlay && !isCreate && !isRefresh && !!m.busy);
      btn.toggleAttribute('disabled', disabled);
    });
    const playBtn = panel.querySelector('[data-action="play-toggle"]');
    if (playBtn) {
      const playing = !!m.playing && !m.paused;
      const paused = !!m.playing && !!m.paused;
      const playKey = String(m.play_shortcut_label || '').trim();
      const playLabel = String(m.play_action_label || 'Play / Pauza').trim();
      playBtn.textContent = playing ? 'Pauza' : paused ? 'Nastavi' : 'Play';
      playBtn.title = playLabel + (playKey ? ' (' + playKey + ')' : '');
      playBtn.classList.toggle('is-playing', playing);
      playBtn.classList.toggle('is-paused', paused);
      playBtn.setAttribute('aria-pressed', playing ? 'true' : 'false');
    }
    const tonBtn = panel.querySelector('[data-action="create-part"][data-kind="tonovi"]');
    if (tonBtn) {
      const key = String(m.ton_segment_shortcut_label || '—').trim() || '—';
      const label = String(m.ton_segment_action_label || '').trim();
      tonBtn.textContent = key;
      tonBtn.title = label || key;
    }
    const offBtn = panel.querySelector('[data-action="create-part"][data-kind="offovi"]');
    if (offBtn) {
      const key = String(m.off_segment_shortcut_label || '—').trim() || '—';
      const label = String(m.off_segment_action_label || '').trim();
      offBtn.textContent = key;
      offBtn.title = label || key;
    }
  }

  QNC.components.register(PANEL_ID, { mount, update });
})(window.QNC);
