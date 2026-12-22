// Presentation Queue: paces card plays, secret reveals, faction assignment & dramatic splashes
// Ensures BOTH human & AI actions display cleanly one-by-one with reaction time!

export function createPresentationQueue(overlayEl) {
  const queue = [];
  let active = null;

  function renderActive() {
    if (!overlayEl) return;
    if (!active) {
      overlayEl.classList.remove('visible', 'kind-secret', 'kind-gold', 'kind-card', 'kind-shield');
      return;
    }
    const titleEl = overlayEl.querySelector('.splash-title');
    const subEl = overlayEl.querySelector('.splash-sub');
    const badgeEl = overlayEl.querySelector('.splash-badge');
    if (badgeEl) badgeEl.textContent = active.badge || '';
    if (titleEl) titleEl.textContent = active.title || '';
    if (subEl) subEl.textContent = active.subtitle || '';
    overlayEl.style.setProperty('--splash-color', active.color || '#fbbf24');
    overlayEl.classList.remove('kind-secret', 'kind-gold', 'kind-card', 'kind-shield');
    if (active.kind) overlayEl.classList.add(`kind-${active.kind}`);
    overlayEl.classList.add('visible');
  }

  return {
    enqueue(item) {
      queue.push({
        title: item.title || '',
        subtitle: item.subtitle || '',
        badge: item.badge || '',
        color: item.color || '#fbbf24',
        kind: item.kind || 'card',
        duration: item.duration ?? 0.95,
        elapsed: 0,
        onStart: item.onStart || null,
      });
      if (!active) {
        active = queue.shift();
        if (active.onStart) active.onStart();
        renderActive();
      }
    },

    update(dtSec) {
      if (!active) return;
      active.elapsed += dtSec;
      if (active.elapsed >= active.duration) {
        active = queue.length > 0 ? queue.shift() : null;
        if (active && active.onStart) active.onStart();
        renderActive();
      }
    },

    clear() {
      queue.length = 0;
      active = null;
      renderActive();
    },

    isBusy() {
      return active !== null || queue.length > 0;
    },
  };
}
