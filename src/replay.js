// K 線回放（練習看盤）：把圖倒回過去某一天，後面的 K 棒先藏起來，再一根一根（或自動播放）揭開，
// 看自己的判斷對不對。跟 TradingView 的「回放」一樣。
//
// - 右上角「回放」按鈕（或 Alt+Shift+R；Alt+R 是 Vela 的重設畫面）→ 在圖上點一下 K 棒當起點（手機點一下也可以），或按「隨機起點」。
// - 圖上方出現控制列：播放／暫停、下一根、速度、重選起點、結束。
// - 指標、畫線照常顯示；換代號會結束回放，換日／週／月 K 會保持在同一個時間點。
// - Vela 本身有回放的引擎（ws.replay），但沒有任何按鈕可以用，這裡做控制列。

const CSS = `
.mc-replay { position: fixed; z-index: 36; left: 50%; top: 52px; transform: translateX(-50%); display: flex; align-items: center; gap: 4px;
  padding: 4px 6px; background: #1e222d; border: 1px solid #363a45; border-radius: 8px; box-shadow: 0 4px 16px rgba(0,0,0,.5);
  color: #d1d4dc; font: 12px -apple-system, BlinkMacSystemFont, Roboto, "Noto Sans TC", "Microsoft JhengHei", sans-serif; user-select: none;
  max-width: calc(100vw - 16px); }
.mc-replay button { height: 30px; min-width: 30px; padding: 0 8px; border: 0; border-radius: 4px; background: transparent; color: inherit;
  font: inherit; display: inline-flex; align-items: center; justify-content: center; gap: 4px; cursor: pointer; white-space: nowrap; }
.mc-replay button:hover:not(:disabled) { background: #2a2e39; }
.mc-replay button:disabled { opacity: .4; cursor: default; }
.mc-replay button.mc-primary { background: #2962ff; color: #fff; }
.mc-replay button.mc-primary:hover { background: #1e53e5; }
.mc-replay svg { width: 18px; height: 18px; }
.mc-replay-sep { width: 1px; height: 20px; background: #363a45; margin: 0 2px; }
.mc-replay-info { padding: 0 6px; white-space: nowrap; font-variant-numeric: tabular-nums; }
.mc-replay-tag { white-space: nowrap; padding: 2px 6px; border-radius: 3px; background: rgba(41,98,255,.2); color: #5b8cff; font-weight: 600; }
.mc-replay select { height: 26px; border: 1px solid #434651; border-radius: 4px; background: #131722; color: #d1d4dc; font: inherit; }
@media (max-width: 640px) { .mc-replay { top: auto; bottom: calc(64px + env(safe-area-inset-bottom)); } .mc-replay .mc-hide-sm { display: none; } }
`;

const svg = (d, fill = 'none') => `<svg viewBox="0 0 24 24" fill="${fill}" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const I = {
  play: svg('<path d="M7 5v14l12-7z"/>', 'currentColor'),
  pause: svg('<path d="M7 5h3v14H7zM14 5h3v14h-3z"/>', 'currentColor'),
  step: svg('<path d="M6 5v14l9-7z" fill="currentColor"/><path d="M18 5v14"/>'),
  pick: svg('<path d="M12 3v4M12 17v4M3 12h4M17 12h4"/><circle cx="12" cy="12" r="3"/>'),
  dice: svg('<rect x="4" y="4" width="16" height="16" rx="3"/><circle cx="9" cy="9" r="1.2" fill="currentColor"/><circle cx="15" cy="15" r="1.2" fill="currentColor"/><circle cx="15" cy="9" r="1.2" fill="currentColor"/><circle cx="9" cy="15" r="1.2" fill="currentColor"/>'),
  close: svg('<path d="M6 6l12 12M18 6 6 18"/>'),
};
const SPEEDS = [[1500, '0.5x'], [800, '1x'], [350, '2x'], [120, '5x'], [40, '20x']];

/**
 * ws：VelaWorkspace；chart()：目前的 chart；toast(msg, kind)；refresh()：重畫工具列按鈕
 */
export function setupReplay({ ws, chart, toast, refresh }) {
  const st = document.createElement('style');
  st.textContent = CSS;
  document.head.append(st);

  let bar = null;
  let mode = 'off'; // off | pick | on
  let speed = 800;
  let offClick = null;
  const R = () => ws.replay;

  const fmtDate = (t) => (t == null ? '—' : new Date(t).toLocaleDateString('zh-TW', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }));

  function btn(html, title, onClick, cls = '') {
    const b = document.createElement('button');
    b.type = 'button';
    b.innerHTML = html;
    b.title = title;
    b.setAttribute('aria-label', title);
    if (cls) b.className = cls;
    b.onclick = onClick;
    return b;
  }

  // 工具列按鈕只在「開／關」改變時重畫：refreshActions 會重建整條工具列，播放中每一根都重畫的話按鈕會一直被換掉、點不到
  let shown = 'off';
  function render() {
    if ((mode === 'off') !== (shown === 'off')) { shown = mode; refresh(); }
    shown = mode;
    if (mode === 'off') { bar?.remove(); bar = null; return; }
    if (!bar) { bar = document.createElement('div'); bar.className = 'mc-replay'; bar.setAttribute('role', 'toolbar'); bar.setAttribute('aria-label', 'K 線回放'); document.body.append(bar); }
    bar.replaceChildren();
    const tag = Object.assign(document.createElement('span'), { className: 'mc-replay-tag', textContent: '回放' });
    if (mode === 'pick') {
      bar.append(tag,
        Object.assign(document.createElement('span'), { className: 'mc-replay-info', textContent: '在圖上點一下 K 棒，從那裡開始' }),
        btn(`${I.dice}<span class="mc-hide-sm">隨機起點</span>`, '隨機挑一個過去的日期開始', () => start(randomFrom())),
        btn(I.close, '取消回放', stop));
    } else {
      const s = R().state;
      const playing = !!s.playing;
      const sel = document.createElement('select');
      sel.title = '播放速度';
      for (const [ms, name] of SPEEDS) sel.append(new Option(name, String(ms), false, ms === speed));
      sel.onchange = () => { speed = +sel.value; if (R().state.playing) R().play(speed); };
      bar.append(tag,
        btn(I.pick, '重選起點', () => pick()),
        btn(playing ? I.pause : I.play, playing ? '暫停' : '播放', () => { if (R().state.playing) R().pause(); else R().play(speed); render(); }, 'mc-primary'),
        btn(I.step, '下一根', () => { R().pause(); R().step(); render(); }),
        sel,
        Object.assign(document.createElement('span'), { className: 'mc-replay-sep' }),
        Object.assign(document.createElement('span'), { className: 'mc-replay-info', textContent: `${fmtDate(s.cursorTime)}　剩 ${s.remaining ?? 0} 根` }),
        btn(I.close, '結束回放（回到最新）', stop));
    }
  }

  /** 隨機起點：資料的 20%～85% 之間，保證後面還有一段可以回放 */
  function randomFrom() {
    const b = R().bounds ?? chart().replay?.bounds;
    if (!b) return Date.now() - 365 * 86_400_000;
    const span = b.last - b.first;
    return Math.round(b.first + span * (0.2 + Math.random() * 0.65));
  }

  async function start(from) {
    clearPick();
    try {
      await R().start({ from });
      mode = 'on';
      render();
    } catch (e) {
      toast(`無法開始回放：${e?.message ?? e}`, 'error');
      stop();
    }
  }

  function clearPick() { offClick?.(); offClick = null; }

  function pick() {
    try { R().pause(); } catch {}
    mode = 'pick';
    clearPick();
    try {
      offClick = chart().renderer.onClick((e) => {
        if (mode !== 'pick' || e?.time == null) return;
        start(e.time);
      });
    } catch {
      toast('這個瀏覽器不支援在圖上點選起點，改用隨機起點', 'error');
    }
    render();
  }

  function stop() {
    clearPick();
    mode = 'off'; // 先改狀態：R().stop() 會發出 replay:end，那是自己按的，不用再提示
    try { if (R().state.active) R().stop(); } catch {}
    render();
  }

  for (const ev of ['replay:step', 'replay:tick', 'replay:play', 'replay:pause']) R().on(ev, () => { if (mode === 'on') render(); });
  R().on('replay:end', () => { if (mode === 'on') { mode = 'off'; render(); toast('回放結束，已回到最新'); } });
  document.addEventListener('keydown', (e) => {
    if (mode === 'off' || e.target?.closest?.('input, textarea, [contenteditable="true"]')) return;
    if (e.key === 'Escape' && mode === 'pick') { stop(); return; }
    if (mode !== 'on') return;
    // Shift+→ 下一根、Shift+空白鍵 播放／暫停（不搶畫線用的方向鍵微調）
    if (e.shiftKey && e.key === 'ArrowRight') { e.preventDefault(); R().pause(); R().step(); render(); }
    else if (e.shiftKey && e.key === ' ') { e.preventDefault(); if (R().state.playing) R().pause(); else R().play(speed); render(); }
  }, true);

  return {
    active: () => mode !== 'off',
    toggle: () => (mode === 'off' ? pick() : stop()),
    startAt: (t) => start(t),
  };
}
