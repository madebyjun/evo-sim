import { fmtInt, eventLabel, eventColor } from './theme.js';

/** @typedef {import('../contract/types.d.ts').SimEvent} SimEvent */

export function createEventsPanel(root, { onSeek }) {
  let count = '';
  let theme = null;
  let lastTick = -1;

  root.addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-tick]');
    if (b) onSeek(Number(b.dataset.tick));
  });

  /** @param {SimEvent} e */
  function describe(e, speciesColor) {
    switch (e.type) {
      case 'catastrophe': {
        const dur = e.spec.type !== 'cataclysm' && e.spec.duration ? ` · ${fmtInt(e.spec.duration)} tick` : '';
        return { cls: 'major', c: eventColor(e.spec, theme), text: `${eventLabel(e.spec)}${dur}${e.killed ? ` · −${fmtInt(e.killed)}` : ''}` };
      }
      case 'catastropheEnd': return { cls: 'minor', c: eventColor(e.spec, theme), text: `${eventLabel(e.spec)} 終了` };
      case 'speciation': return { cls: '', c: speciesColor(e.species), text: `種 ${e.species} ← ${e.parent}` };
      case 'speciesExtinct': return { cls: 'minor', c: speciesColor(e.species), text: `種 ${e.species} 絶滅` };
      case 'refill': return { cls: 'minor', c: theme.muted, text: `補充 +${e.count}` };
      default: return { cls: 'major', c: theme.critical, text: '全滅' };
    }
  }

  function markFuture(tick) {
    for (const el of root.children) el.classList.toggle('future', Number(el.dataset.tick) > tick);
  }

  return {
    setTheme(t) { theme = t; count = ''; },
    /** @param {SimEvent[]} events */
    update(events, speciesColor, tick, colorVersion) {
      const key = `${events.length}:${colorVersion}`;
      if (key !== count) {
        count = key;
        root.innerHTML = events.length ? events.map((e) => {
          const d = describe(e, speciesColor);
          return `<button class="ev ${d.cls}" data-tick="${e.tick}" style="--c:${d.c}"><time>${fmtInt(e.tick)}</time><i></i><span>${d.text}</span></button>`;
        }).join('') : `<div class="empty">—</div>`;
        lastTick = -1;
      }
      if (tick !== lastTick && events.length) {
        lastTick = tick;
        markFuture(tick);
      }
    },
  };
}
