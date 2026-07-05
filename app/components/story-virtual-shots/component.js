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

  function stopWaveformPolling(panel) {
    if (panel?._qncWaveformPoll) {
      clearTimeout(panel._qncWaveformPoll);
      panel._qncWaveformPoll = null;
    }
  }

  async function loadEditorWaveform(panel, editor, clip, projectId, clipId, options) {
    stopWaveformPolling(panel);
    try {
      await options?.onOpenClip?.(clip);
    } catch (_) {}

    const poll = async (attempt) => {
      if (editor.hidden || editor.dataset.clipId !== clipId) return;
      let waveform = null;
      try {
        const result = await QNC.api(
          'GET',
          '/api/media-pool/waveform/status?project_id=' + encodeURIComponent(projectId) +
            '&clip_id=' + encodeURIComponent(clipId)
        );
        waveform = result?.waveform || {};
        clip.waveform = waveform;
        options?.onWaveform?.(waveform);
      } catch (_) {}
      const done = waveform?.a1_ready === true || waveform?.status === 'failed';
      if (!done && attempt < 90) {
        panel._qncWaveformPoll = setTimeout(() => void poll(attempt + 1), 2000);
      }
    };
    void poll(0);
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
    panel.querySelectorAll('[data-source-tab]').forEach((tab) => {
      tab.onclick = () => {
        const mode = tab.dataset.sourceTab === 'all' ? 'all' : 'virtual';
        panel.dataset.sourceMode = mode;
        panel.querySelectorAll('[data-source-tab]').forEach((item) =>
          item.classList.toggle('is-active', item === tab)
        );
        panel.querySelector('[data-qnc-slot="virtual-shot-items"]').hidden = mode !== 'virtual';
        panel.querySelector('[data-qnc-slot="all-clip-items"]').hidden = mode !== 'all';
      };
    });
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
    }
    const selected = String(data?.selected_shot_id || '');
    const projectId = String(data?.project_id || '');
    if (shots.length) list.querySelector('.grid-empty')?.remove();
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

    const allList = panel.querySelector('[data-qnc-slot="all-clip-items"]');
    if (allList) {
      allList.replaceChildren();
      (Array.isArray(data?.all_clips) ? data.all_clips : []).forEach((clip) => {
        const id = String(clip.clip_id || '').trim();
        if (!id) return;
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'story-shot-card story-all-clip-card';
        card.dataset.clipId = id;
        card.innerHTML =
          '<div class="story-shot-thumb-wrap"><img class="story-shot-thumb" alt=""></div>' +
          '<div class="story-shot-meta"><span class="story-shot-clip"></span><span class="story-shot-dur"></span></div>';
        card.querySelector('img').src =
          '/api/media-pool/thumbnail?project_id=' + encodeURIComponent(projectId) +
          '&clip_id=' + encodeURIComponent(id) + '&seek=0.5';
        card.querySelector('.story-shot-clip').textContent = id;
        card.querySelector('.story-shot-dur').textContent =
          Number(clip.duration_sec || clip.timeline_duration_sec || 0).toFixed(1) + ' s';
        card.onclick = () => {
          const editor = panel.querySelector('[data-qnc-slot="editor"]');
          const player = editor?.querySelector('[data-editor-player]');
          const inEl = editor?.querySelector('[data-editor-in]');
          const outEl = editor?.querySelector('[data-editor-out]');
          const timelineHost = editor?.querySelector('[data-editor-timeline]');
          const duration = Math.max(0.04, Number(clip.duration_sec || clip.timeline_duration_sec || 0));
          if (!editor || !player || !inEl || !outEl) return;
          editor.hidden = false;
          editor.dataset.clipId = id;
          editor.dataset.shotId = '';
          editor.dataset.fps = String(Number(clip.fps || 25));
          editor.dataset.activePoint = 'in';
          player.src = '/api/media-pool/media?project_id=' + encodeURIComponent(projectId) + '&clip_id=' + encodeURIComponent(id);
          inEl.max = outEl.max = String(duration);
          const initialIn = 0;
          const initialOut = duration;
          inEl.value = String(initialIn);
          outEl.value = String(initialOut);
          const paint = async () => {
            if (!timelineHost) return;
            if (!timelineHost.querySelector('[data-qnc-panel="main-timeline"]')) {
              timelineHost.innerHTML = await fetch('/app/components/story-cut-part/component.html', { cache: 'no-store' }).then((r) => r.text());
            }
            const timeline = timelineHost.querySelector('[data-qnc-panel="main-timeline"]');
            const api = QNC.components?.get?.('main-timeline');
            if (!timeline || !api) return;
            const inSec = Number(inEl.value || 0);
            const outSec = Number(outEl.value || duration);
            api.mount?.(timeline, { pluginId: 'story' });
            api.update?.(timeline, {
              part_id: id, clip_id: id, project_id: projectId, mode: 'clip',
              duration_sec: duration, in_seconds: 0, out_seconds: duration, fps: Number(clip.fps || 25),
              focused: true, show_playhead: true, playhead_ratio: Number(player.currentTime || 0) / duration,
              tracks: { 'audio-1': 'on-visible', video: 'on-visible', 'audio-2': 'on-visible' },
              filmstrip_frames: clip.filmstrip_frames || [],
              waveform: clip.waveform || {},
              in_out_ranges: [{ id: id + ':active', kind: 'active', left_pct: inSec / duration * 100, width_pct: (outSec - inSec) / duration * 100 }],
              timeline_pins: [
                { id: id + ':in', kind: 'in', left_pct: inSec / duration * 100, label: inSec.toFixed(2) },
                { id: id + ':out', kind: 'out', left_pct: outSec / duration * 100, label: outSec.toFixed(2) },
              ],
              labels: { audio_1: 'A1', audio_2: 'A2' },
            }, { pluginId: 'story' });
          };
          const paintPlayback = () => {
            const timeline = timelineHost?.querySelector('[data-qnc-panel="main-timeline"]');
            const api = QNC.components?.get?.('main-timeline');
            if (!timeline || !api?.updatePlayback) return;
            api.updatePlayback(timeline, {
              part_id: id,
              playhead_ratio: duration > 0 ? Number(player.currentTime || 0) / duration : 0,
              playhead_sec: Number(player.currentTime || 0),
              playing: !player.paused,
              show_playhead: true,
            }, { pluginId: 'story' });
          };
          player.ontimeupdate = paintPlayback;
          player.onplay = paintPlayback;
          player.onpause = paintPlayback;
          player.onseeked = paintPlayback;
          player.onloadedmetadata = () => {
            paintPlayback();
          };
          inEl.oninput = () => { player.currentTime = Number(inEl.value); paint(); };
          outEl.oninput = () => { player.currentTime = Number(outEl.value); paint(); };
          editor.querySelector('[data-editor-action="close"]').onclick = () => {
            stopWaveformPolling(panel);
            player.pause();
            editor.hidden = true;
          };
          const save = editor.querySelector('[data-editor-action="save"]');
          save.textContent = 'Spremi virtualni kadar';
          save.onclick = () =>
            options?.onSaveClip?.({
              clip_id: id,
              in_seconds: Number(inEl.value),
              out_seconds: Number(outEl.value),
            });
          paint();
          void loadEditorWaveform(panel, editor, clip, projectId, id, {
            ...options,
            onWaveform: paint,
          });
        };
        allList.appendChild(card);
      });
    }
  }

  QNC.components.register(PANEL_ID, { mount, update });
})(window.QNC);
