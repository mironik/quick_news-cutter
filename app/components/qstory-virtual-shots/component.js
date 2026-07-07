/* QStory source strip — Virtual i All biraju izvor, editor ostaje u donjem workspaceu. */
window.QNC = window.QNC || {};

(function (QNC) {
  const PANEL_ID = 'qstory-virtual-shots';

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

  function shotId(shot) {
    return String(shot?.shot_id || shot?.id || shot?.virtual_shot_id || '').trim();
  }

  function shotThumbUrl(shot, projectId) {
    const id = shotId(shot);
    if (!id) return '';
    return (
      '/api/qstory/virtual-shot/' +
      encodeURIComponent(id) +
      '/thumb?project_id=' +
      encodeURIComponent(projectId || '') +
      '&kind=in'
    );
  }

  function clipThumbUrl(clipId, projectId) {
    return (
      '/api/qstory/thumbnail?project_id=' +
      encodeURIComponent(projectId || '') +
      '&clip_id=' +
      encodeURIComponent(clipId || '') +
      '&seek=0.5'
    );
  }

  function durationLabel(item) {
    const label = String(item?.duration_label || '').trim();
    if (label) return label;
    const duration = Number(
      item?.duration_seconds ?? item?.duration_sec ?? item?.timeline_duration_sec ?? 0
    );
    if (!Number.isFinite(duration) || duration <= 0) return '';
    return duration.toFixed(duration >= 10 ? 1 : 2) + ' s';
  }

  function durationColorClass(shot) {
    const key = String(shot?.duration_color_key || '')
      .trim()
      .replace(/[^a-z0-9_-]/gi, '');
    return key ? ' qstory-shot-duration-' + key : '';
  }

  function setSourceMode(panel, mode) {
    const next = mode === 'all' ? 'all' : 'virtual';
    panel.dataset.sourceMode = next;
    panel.querySelectorAll('[data-source-tab]').forEach((tab) => {
      const active = tab.dataset.sourceTab === next;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    const virtualList = panel.querySelector('[data-qnc-slot="virtual-shot-items"]');
    const allList = panel.querySelector('[data-qnc-slot="all-clip-items"]');
    if (virtualList) virtualList.hidden = next !== 'virtual';
    if (allList) allList.hidden = next !== 'all';
  }

  function mount(root, options) {
    const panel = panelRoot(root);
    if (!panel) return panel;
    panel._qstoryOptions = options || panel._qstoryOptions || {};
    if (panel.dataset.qncComponentMounted === '1') return panel;
    panel.dataset.qncComponentMounted = '1';
    panel.dataset.hostPluginId = options?.pluginId || panel.dataset.hostPluginId || 'qstory';
    panel.querySelectorAll('[data-source-tab]').forEach((tab) => {
      tab.onclick = () => {
        const mode = tab.dataset.sourceTab === 'all' ? 'all' : 'virtual';
        setSourceMode(panel, mode);
        panel._qstoryOptions?.onModeChange?.(mode);
      };
    });
    panel.querySelectorAll('[data-qstory-transport]').forEach((button) => {
      button.onclick = () => {
        const action = String(button.dataset.qstoryTransport || '');
        panel._qstoryOptions?.onTransportAction?.(action);
      };
    });
    setSourceMode(panel, 'all');
    return panel;
  }

  function createCard() {
    const card = document.createElement('button');
    card.type = 'button';
    card.innerHTML =
      '<div class="qstory-shot-thumb-wrap"><img class="qstory-shot-thumb" alt="" loading="lazy"></div>' +
      '<div class="qstory-shot-meta"><span class="qstory-shot-clip"></span><span class="qstory-shot-dur"></span></div>';
    return card;
  }

  function renderVirtualShots(panel, data, options) {
    const list = panel.querySelector('[data-qnc-slot="virtual-shot-items"]');
    if (!list) return;
    const shots = Array.isArray(data?.virtual_shots) ? data.virtual_shots : [];
    const selected = String(data?.selected_shot_id || '');
    const projectId = String(data?.project_id || '');
    if (!shots.length) {
      list.innerHTML = '<p class="grid-empty">Nema virtualnih kadrova u projektu.</p>';
      return;
    }
    list.querySelector('.grid-empty')?.remove();
    const existing = new Map(
      Array.from(list.querySelectorAll('.qstory-shot-card[data-shot-id]')).map((card) => [
        String(card.dataset.shotId || ''),
        card,
      ])
    );
    shots.forEach((shot) => {
      const id = shotId(shot);
      if (!id) return;
      const card = existing.get(id) || createCard();
      existing.delete(id);
      card.dataset.shotId = id;
      card.className =
        'qstory-shot-card' +
        durationColorClass(shot) +
        (id === selected ? ' qstory-shot-selected' : '');
      const image = card.querySelector('.qstory-shot-thumb');
      const nextThumb = shotThumbUrl(shot, projectId);
      if (image && image.getAttribute('src') !== nextThumb) image.src = nextThumb;
      card.querySelector('.qstory-shot-clip').textContent = String(shot.clip_id || '');
      card.querySelector('.qstory-shot-dur').textContent = durationLabel(shot);
      card.onclick = (event) => {
        event.preventDefault();
        if (typeof options?.onSelect === 'function') void options.onSelect(id);
        else {
          void emit(
            options?.pluginId || panel.dataset.hostPluginId || 'qstory',
            'qstory.shot.select',
            { virtual_shot_id: id }
          );
        }
      };
      list.appendChild(card);
    });
    existing.forEach((card) => card.remove());
  }

  function renderAllClips(panel, data, options) {
    const list = panel.querySelector('[data-qnc-slot="all-clip-items"]');
    if (!list) return;
    const clips = Array.isArray(data?.all_clips) ? data.all_clips : [];
    const projectId = String(data?.project_id || '');
    const selected = String(data?.selected_all_clip_id || '');
    list.replaceChildren();
    if (!clips.length) {
      list.innerHTML = '<p class="grid-empty">Nema uvezenih klipova u projektu.</p>';
      return;
    }
    clips.forEach((clip) => {
      const id = String(clip?.clip_id || '').trim();
      if (!id) return;
      const card = createCard();
      card.dataset.clipId = id;
      card.className =
        'qstory-shot-card qstory-all-clip-card' +
        (id === selected ? ' qstory-shot-selected' : '');
      card.querySelector('.qstory-shot-thumb').src = clipThumbUrl(id, projectId);
      card.querySelector('.qstory-shot-clip').textContent = id;
      card.querySelector('.qstory-shot-dur').textContent = durationLabel(clip);
      card.onclick = (event) => {
        event.preventDefault();
        options?.onSelectClip?.(clip);
      };
      list.appendChild(card);
    });
  }

  function update(root, data, options) {
    const panel = panelRoot(root);
    if (!panel) return;
    mount(panel, options);
    panel._qstoryOptions = options || panel._qstoryOptions || {};
    setSourceMode(panel, data?.source_mode === 'all' ? 'all' : 'virtual');
    const playButton = panel.querySelector('[data-qstory-transport="play"]');
    const playing = data?.source_mode === 'all' ? !!data?.source_playing : !!data?.playing && !data?.paused;
    if (playButton) {
      playButton.textContent = playing ? '||' : '>';
      playButton.classList.toggle('is-playing', playing);
      playButton.setAttribute('aria-pressed', playing ? 'true' : 'false');
    }
    const quickCoverButton = panel.querySelector('[data-qstory-transport="quick-cover"]');
    const quickCoverMode = !!data?.quick_cover_mode;
    if (quickCoverButton) {
      quickCoverButton.classList.toggle('is-active', quickCoverMode);
      quickCoverButton.setAttribute('aria-pressed', quickCoverMode ? 'true' : 'false');
      quickCoverButton.title = quickCoverMode
        ? 'Quick B uključen — odaberi virtualni kadar i pritisni B'
        : 'Quick B isključen — pokrivanje koristi postojeći shortcut';
    }
    renderVirtualShots(panel, data, panel._qstoryOptions);
    renderAllClips(panel, data, panel._qstoryOptions);
  }

  QNC.components.register(PANEL_ID, { mount, update });
})(window.QNC);
