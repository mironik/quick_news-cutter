/* QStory tab layout — Jetson workspace shell (render-only). */
window.QNC = window.QNC || {};

(function (QNC) {
  const PANEL_ID = 'qstory-tab-layout';
  let splitRatio = 0.4;

  function panelRoot(root) {
    if (!root) return null;
    if (root.matches?.('[data-qnc-panel="' + PANEL_ID + '"]')) return root;
    return root.querySelector?.('[data-qnc-panel="' + PANEL_ID + '"]') || null;
  }

  function applySplit(panel, ratio) {
    const workspace = panel?.querySelector?.('.qstory-workspace');
    const splitter = panel?.querySelector?.('[data-qstory-splitter]');
    if (!workspace) return;
    splitRatio = Math.max(0.2, Math.min(0.8, Number(ratio) || 0.4));
    workspace.style.setProperty('--qstory-left-width', (splitRatio * 100).toFixed(2) + '%');
    splitter?.setAttribute?.('aria-valuenow', String(Math.round(splitRatio * 100)));
  }

  function mount(root) {
    const panel = panelRoot(root);
    if (!panel || panel.dataset.qncComponentMounted === '1') return panel;
    panel.dataset.qncComponentMounted = '1';
    const workspace = panel.querySelector('.qstory-workspace');
    const splitter = panel.querySelector('[data-qstory-splitter]');
    applySplit(panel, splitRatio);
    if (workspace && splitter) {
      const move = (clientX) => {
        const rect = workspace.getBoundingClientRect();
        if (!rect.width) return;
        const minRatio = Math.min(0.45, 280 / rect.width);
        const maxRatio = Math.max(0.55, 1 - 320 / rect.width);
        const next = Math.max(minRatio, Math.min(maxRatio, (clientX - rect.left) / rect.width));
        applySplit(panel, next);
      };
      splitter.addEventListener('pointerdown', (event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        splitter.classList.add('is-dragging');
        document.body.classList.add('qstory-split-resizing');
        const onMove = (moveEvent) => move(moveEvent.clientX);
        const onUp = () => {
          splitter.classList.remove('is-dragging');
          document.body.classList.remove('qstory-split-resizing');
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.dispatchEvent(new Event('resize'));
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp, { once: true });
      });
      splitter.addEventListener('keydown', (event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        applySplit(panel, splitRatio + (event.key === 'ArrowRight' ? 0.02 : -0.02));
        window.dispatchEvent(new Event('resize'));
      });
    }
    return panel;
  }

  function update(root) {
    panelRoot(root);
  }

  QNC.components.register(PANEL_ID, { mount, update });
})(window.QNC);
