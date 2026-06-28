/* Story virtual shots — left media strip (render + select intent). */
window.QNC = window.QNC || {};

(function (QNC) {
  const PANEL_ID = 'story-virtual-shots';

  function panelRoot(root) {
    if (!root) return null;
    if (root.matches?.('[data-qnc-panel="' + PANEL_ID + '"]')) return root;
    return root.querySelector?.('[data-qnc-panel="' + PANEL_ID + '"]') || null;
  }

  function emit(pluginId, action, payload) {
    if (QNC.emitComponent) {
      return QNC.emitComponent(pluginId || 'story', PANEL_ID, action, payload || {});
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

  function shotId(shot) {
    return String(shot?.shot_id || shot?.id || shot?.virtual_shot_id || '').trim();
  }

  function thumbUrl(shot, projectId) {
    const id = shotId(shot);
    if (!id) return '';
    return (
      '/api/media-pool/virtual-shot/' +
      encodeURIComponent(id) +
      '/thumb?project_id=' +
      encodeURIComponent(projectId || '') +
      '&kind=in'
    );
  }

  function durationLabel(shot) {
    const label = String(shot?.duration_label || '').trim();
    if (label) return label;
    const duration = Number(shot?.duration_seconds || 0);
    if (!Number.isFinite(duration) || duration <= 0) return '';
    return duration.toFixed(duration >= 10 ? 1 : 2) + ' s';
  }

  function durationColorClass(shot) {
    const key = String(shot?.duration_color_key || '').trim().replace(/[^a-z0-9_-]/gi, '');
    return key ? ' story-shot-duration-' + key : '';
  }

  function bindSelection(panel, pluginId) {
    if (!panel || panel.dataset.qncStoryShotSelectionBound === '1') return;
    panel.dataset.qncStoryShotSelectionBound = '1';
    panel.addEventListener('click', (ev) => {
      const card = ev.target.closest?.('.story-shot-card');
      if (!card || !panel.contains(card)) return;
      const selectedShotId = card.getAttribute('data-shot-id') || '';
      if (selectedShotId) {
        emit(pluginId, 'story.shot.select', { virtual_shot_id: selectedShotId });
      }
    });
  }

  function mount(root, options) {
    const panel = panelRoot(root);
    if (!panel) return panel;
    const pluginId = options?.pluginId || panel.dataset.hostPluginId || 'story';
    panel.dataset.hostPluginId = pluginId;
    bindSelection(panel, pluginId);
    panel.dataset.qncComponentMounted = '1';
    return panel;
  }

  function update(root, data, options) {
    const panel = panelRoot(root);
    if (!panel) return;
    mount(panel, options);
    const list = panel.querySelector('[data-qnc-slot="virtual-shot-items"]');
    if (!list) return;
    const shots = Array.isArray(data?.virtual_shots) ? data.virtual_shots : [];
    if (!shots.length) {
      if (!list.querySelector('.grid-empty') || list.children.length !== 1) {
        list.replaceChildren();
        const empty = document.createElement('p');
        empty.className = 'grid-empty';
        empty.textContent = 'Nema virtualnih kadrova u projektu.';
        list.appendChild(empty);
      }
      return;
    }
    const selected = String(data?.selected_shot_id || '');
    const projectId = String(data?.project_id || '');
    list.querySelector('.grid-empty')?.remove();
    const existing = new Map(
      Array.from(list.querySelectorAll('.story-shot-card[data-shot-id]')).map((card) => [
        String(card.getAttribute('data-shot-id') || ''),
        card,
      ])
    );
    shots.forEach((shot) => {
      const id = shotId(shot);
      if (!id) return;
      let card = existing.get(id);
      if (!card) {
        card = document.createElement('button');
        card.type = 'button';
        card.dataset.shotId = id;
        card.innerHTML =
          '<div class="story-shot-thumb-wrap"><img class="story-shot-thumb" alt="" loading="lazy"></div>' +
          '<div class="story-shot-meta"><span class="story-shot-clip"></span><span class="story-shot-dur"></span></div>';
      }
      existing.delete(id);
      card.className =
        'story-shot-card' +
        durationColorClass(shot) +
        (id === selected ? ' story-shot-selected' : '');
      const image = card.querySelector('.story-shot-thumb');
      const nextThumb = thumbUrl(shot, projectId);
      if (image && image.getAttribute('src') !== nextThumb) image.src = nextThumb;
      const clip = card.querySelector('.story-shot-clip');
      if (clip) clip.textContent = String(shot.clip_id || '');
      const duration = card.querySelector('.story-shot-dur');
      if (duration) duration.textContent = durationLabel(shot);
      card.onclick = (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (ev.detail > 0) return;
        if (id) {
          if (typeof options?.onSelect === 'function') {
            void options.onSelect(id);
          } else {
            void emit(
              options?.pluginId || panel.dataset.hostPluginId || 'story',
              'story.shot.select',
              { virtual_shot_id: id }
            );
          }
        }
      };
      list.appendChild(card);
    });
    existing.forEach((card) => card.remove());
  }

  QNC.components.register(PANEL_ID, { mount, update });
})(window.QNC);
