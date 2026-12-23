// Dramatic Presentation Queue with Hit-Stop Freeze-Frame & Post-Splash Effect Callbacks
// 1. Displays impactful center announcements cleanly BEFORE card VFX / AI shots execute (zero text occlusion!)
// 2. Supports `freezeSim: true` so Secrets & Black-8 Shield FREEZE mid-shot physics, announce dramatically,
//    then resume exact ball momentum the instant the splash fades out!

export function createPresentationQueue(overlayEl, stageEl, options = {}) {
  const { onBusyChange = null } = options;
  const queue = [];
  let active = null;
  let lastNotifiedBusy = false;

  function notifyBusyIfChanged() {
    const busy = active !== null || queue.length > 0;
    if (busy !== lastNotifiedBusy) {
      lastNotifiedBusy = busy;
      if (onBusyChange) {
        try {
          onBusyChange(busy);
        } catch (err) {
          console.error('[PresentationQueue] onBusyChange error:', err);
        }
      }
    }
  }

  function syncHitstopClass() {
    if (!stageEl) return;
    stageEl.classList.toggle('hitstop-active', !!(active && active.freezeSim));
  }

  function renderActive() {
    syncHitstopClass();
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
    // Re-trigger dramatic zoom animation cleanly when back-to-back splashes fire
    overlayEl.classList.remove('visible');
    void overlayEl.offsetWidth;
    overlayEl.classList.add('visible');
  }

  function startNext() {
    if (queue.length === 0) {
      active = null;
      renderActive();
      notifyBusyIfChanged();
      return;
    }
    active = queue.shift();
    if (active.onStart) {
      try {
        active.onStart();
      } catch (err) {
        console.error('[PresentationQueue] onStart error:', err);
      }
    }
    renderActive();
    notifyBusyIfChanged();
  }

  return {
    enqueue(item) {
      const entry = {
        title: item.title || '',
        subtitle: item.subtitle || '',
        badge: item.badge || '',
        color: item.color || '#fbbf24',
        kind: item.kind || 'card',
        duration: item.duration ?? 1.25,
        freezeSim: !!item.freezeSim,
        elapsed: 0,
        onStart: item.onStart || null,
        onEnd: item.onEnd || null,
      };
      queue.push(entry);
      if (!active) {
        startNext();
      } else {
        notifyBusyIfChanged();
      }
    },

    update(dtSec) {
      if (!active) return;
      active.elapsed += dtSec;
      if (active.elapsed >= active.duration) {
        const finished = active;
        active = null;
        if (finished.onEnd) {
          try {
            finished.onEnd();
          } catch (err) {
            console.error('[PresentationQueue] onEnd error:', err);
          }
        }
        startNext();
      }
    },

    clear() {
      queue.length = 0;
      active = null;
      renderActive();
      notifyBusyIfChanged();
    },

    isBusy() {
      return active !== null || queue.length > 0;
    },

    isSimFrozen() {
      return !!(active && active.freezeSim);
    },
  };
}
