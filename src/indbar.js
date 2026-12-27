// 上方工具列的「常用指標」：
//
// - 指標選單（上方「指標」）每一列右邊有 ☆，按了變 ★，那個指標就出現在上方工具列；再按一次取消。
//   內建指標（RSI、MACD…）也可以加，沒有圖示的用短名稱（RSI、MACD、BB…）顯示。
//   自己做的指標（my.*）在選單最上面獨立一組「我的指標」。
// - 工具列上的指標按鈕：點一下加到圖上／從圖上拿掉（拿掉時記住設定，再開時套回去）。
//   圖上已經開著的指標，按鈕會亮起來（藍底藍圖示），一眼看得出哪些開著。
//   按住左右拖曳可以改順序；右鍵有「指標設定」「從上方工具列移除」。
// - 常用指標清單和順序存在 prefs 'indFavs'（跟設定一起同步到雲端）；拿掉時記住的設定存在 prefs 'indInputs'。
//
// Vela 的上方工具列本身不會把 action 的 active 狀態畫出來（只有手機版選單會），所以亮起來的樣式是這裡自己加的，
// 也套用到其他有 active 的按鈕（對數刻度、磁吸、隱藏畫線、同步）。

import { registerWidgetAction } from '@luxalgo/vela/plugin';
import * as prefs from './prefs.js';

const ID_PREFIX = 'mc.ind.';

// 沒有自己圖示的內建指標，工具列上顯示的短名稱（其他的用中文全名）
const SHORT = {
  rsi: 'RSI', macd: 'MACD', 'bollinger-bands': 'BB', 'percent-b': '%B', bandwidth: 'BBW', ema: 'EMA', sma: 'SMA', rma: 'RMA',
  'moving-average': 'MA', 'moving-average-double': 'MA×2', 'moving-average-triple': 'MA×3', 'moving-average-multiple': 'MA 多條',
  vwap: 'VWAP', stochastic: 'KD', 'stochastic-rsi': 'StochRSI', 'average-true-range': 'ATR', 'average-directional-index': 'ADX',
  'ichimoku-cloud': '一目均衡', supertrend: 'SuperTrend', 'parabolic-sar': 'SAR', 'on-balance-volume': 'OBV', 'money-flow-index': 'MFI',
  'commodity-channel-index': 'CCI', volume: 'VOL', vpvr: 'VPVR', 'donchian-channels': 'DC', 'keltner-channels': 'KC',
  'williams-percent-r': '%R', momentum: 'MOM', 'rate-of-change': 'ROC', trix: 'TRIX', aroon: 'Aroon', 'pivot-points': 'Pivot',
  'ma-cross': 'MA 交叉', 'ema-cross': 'EMA 交叉', 'historical-volatility': 'HV', 'chaikin-money-flow': 'CMF', 'awesome-oscillator': 'AO',
  zigzag: 'ZigZag', 'connors-rsi': 'CRSI', 'true-strength-index': 'TSI', 'ttm-squeeze': 'Squeeze', 'know-sure-thing': 'KST',
  'ultimate-oscillator': 'UO', 'elder-ray': 'Elder', 'fisher-transform': 'Fisher', 'vortex-indicator': 'VI', 'ppo': 'PPO', 'pvo': 'PVO',
  'standard-deviation': 'StDev', 'linear-regression-slope': 'LRS', 'choppiness-index': 'CHOP', 'mass-index': 'MI', lsma: 'LSMA',
  zlema: 'ZLEMA', vidya: 'VIDYA', '52-week-high-low': '52W 高低',
};

const STYLE = `
/* 開著的指標、開著的功能：藍底＋藍色圖示（跟 TradingView 一樣，一眼看得出開著） */
.vela-widget-action-left[data-mc-on="1"], .vela-widget-tool[data-mc-on="1"] {
  background: rgba(41, 98, 255, .22) !important; color: #5b9cff !important; box-shadow: inset 0 -2px 0 #2962ff; }
.vela-widget-action-left[data-mc-on="1"]:hover, .vela-widget-tool[data-mc-on="1"]:hover { background: rgba(41, 98, 255, .32) !important; }
.vela-widget-action-left.mc-indbtn { touch-action: none; }
.vela-widget-action-left.mc-indbtn-text { padding: 0 8px; font-size: 12px; font-weight: 600; max-width: 110px; overflow: hidden; text-overflow: ellipsis; }
.vela-widget-action-left.mc-indbtn-dragging { outline: 1px dashed #5b9cff; outline-offset: -1px; background: #2a2e39 !important; cursor: grabbing; }
/* 指標選單：☆ 加到上方工具列 */
.mc-ip-star { all: unset; box-sizing: border-box; flex: none; width: 26px; height: 24px; display: inline-flex; align-items: center; justify-content: center;
  border-radius: 4px; cursor: pointer; color: #d1d4dc; font-size: 16px; line-height: 1; }
.mc-ip-star:hover { background: #363a45; color: #fff; }
.mc-ip-star[aria-pressed="true"] { color: #f5c518; }
.mc-ip-on { flex: none; padding: 1px 6px; border-radius: 4px; background: rgba(41, 98, 255, .22); color: #5b9cff; font-size: 11px; font-weight: 700; }
`;

/**
 * specs：type → { icon?, label?（工具列提示文字）, name?（提示訊息用）, applies?(symbol), where?（applies 不成立時的說明） }
 * defaults：還沒設定過時的常用指標（照順序）
 * addOnce：後來才加進 defaults、要幫舊設定補一次的按鈕（放最前面）；補過後使用者自己移除就不再加回來
 */
export function setupIndbar({ chart, ws, toast, specs, defaults, addOnce = [] }) {
  if (!document.querySelector('#mc-indbar-css')) {
    const st = document.createElement('style');
    st.id = 'mc-indbar-css';
    st.textContent = STYLE;
    document.head.append(st);
  }

  // ---------------------------------------------------------------- 指標名稱
  const catalog = () => {
    try { return ws().active?.libraryRows?.() ?? []; } catch { return []; }
  };
  const nameOf = (type) => specs[type]?.name ?? catalog().find((r) => r.nativeType === type)?.name ?? type;

  // ---------------------------------------------------------------- 開／關（拿掉時記住設定，再開時套回去）
  const handlesOf = (c, type) => { try { return c.indicators().filter((h) => h.nativeType === type); } catch { return []; } };
  const isOn = (c, type) => handlesOf(c, type).length > 0;
  function toggle(type, c = chart()) {
    const hs = handlesOf(c, type);
    if (hs.length) {
      try {
        const memo = prefs.get('indInputs', {});
        memo[type] = hs[0].inputValues();
        prefs.set('indInputs', memo);
      } catch {}
      for (const h of hs) h.remove();
      return;
    }
    const sp = specs[type];
    if (sp?.applies && !sp.applies(c.market?.symbol)) {
      toast(`${nameOf(type)}只有${sp.where ?? '部分代號'}的資料`);
      return;
    }
    c.addNativeIndicator(type);
    const saved = prefs.get('indInputs', {})[type];
    if (saved) try { handlesOf(c, type)[0]?.setInputs(saved); } catch {}
  }

  // ---------------------------------------------------------------- 常用清單
  // 舊設定沒有 addOnce 的按鈕：載入時補在最前面（不在載入時存檔，免得蓋掉雲端較新的設定），
  // 之後真的改常用清單時，連同「已補過」一起存，使用者再移除就照存檔的。
  const withAdded = (list) => {
    const done = prefs.get('indFavsAdded', []);
    const add = addOnce.filter((t) => !done.includes(t) && !list.includes(t));
    return add.length ? [...add, ...list] : list;
  };
  const fromPrefs = (v) => (Array.isArray(v) ? withAdded(v) : [...defaults]);
  let favs = fromPrefs(prefs.get('indFavs', null));
  const save = () => {
    const done = prefs.get('indFavsAdded', []);
    if (addOnce.some((t) => !done.includes(t))) prefs.set('indFavsAdded', [...new Set([...done, ...addOnce])]);
    prefs.set('indFavs', favs);
  };
  const isFav = (type) => favs.includes(type);

  const disposers = new Map(); // type → 取消註冊
  const onSymbol = (ctx, type) => {
    const sp = specs[type];
    if (!sp?.applies) return true;
    try { return sp.applies(ctx.chart.market?.symbol); } catch { return false; }
  };
  function register() {
    for (const [type, off] of disposers) if (!favs.includes(type)) { off(); disposers.delete(type); }
    favs.forEach((type, i) => {
      disposers.get(type)?.();
      const sp = specs[type] ?? {};
      const name = nameOf(type);
      // 拖曳排序、右鍵只有電腦版能用；手機版這串字會出現在「更多」選單裡，又長又用不到
      const hint = window.matchMedia?.('(pointer: coarse)').matches ? '' : '（按住左右拖曳排序，右鍵更多）';
      disposers.set(type, registerWidgetAction({
        id: ID_PREFIX + type,
        target: 'topbar',
        label: sp.icon ? `${sp.label ?? name}${hint}` : (SHORT[type] ?? name),
        ...(sp.icon ? { icon: sp.icon, iconOnly: true } : {}),
        align: 'left',
        order: 1000 + i,
        mobile: 'menu',
        when: (ctx) => onSymbol(ctx, type),
        active: (ctx) => isOn(ctx.chart, type),
        run: (ctx) => toggle(type, ctx.chart),
      }));
    });
  }
  register();

  function setFavs(next) {
    favs = [...new Set(next)];
    save();
    register();
    ws().refreshActions?.();
    picker.sync();
  }
  function setFav(type, on) {
    if (on === isFav(type)) return;
    setFavs(on ? [...favs, type] : favs.filter((t) => t !== type));
    const sp = specs[type];
    const here = !sp?.applies || sp.applies(chart().market?.symbol);
    if (on) toast(here ? `已把「${nameOf(type)}」加到上方工具列` : `已把「${nameOf(type)}」加到上方工具列（只有${sp.where}會顯示）`);
    else toast(`已從上方工具列移除「${nameOf(type)}」`);
  }
  prefs.onChange('indFavs', (v) => { favs = fromPrefs(v); register(); ws().refreshActions?.(); picker.sync(); });

  // ---------------------------------------------------------------- 工具列：亮起來、文字按鈕、拖曳排序、右鍵
  const actions = new Map(); // id → desc（全部有 active 的上方按鈕，main.js 也登記進來）
  const topbarEl = () => document.querySelector('.vela-widget-topbar') ?? document;
  const painters = [];
  function paint() {
    for (const f of painters) try { f(); } catch {}
    const c = chart();
    if (!c) return;
    const ctx = { chart: c };
    for (const b of topbarEl().querySelectorAll('button[data-action-id]')) {
      const id = b.dataset.actionId;
      let on = false;
      if (id.startsWith(ID_PREFIX)) {
        const type = id.slice(ID_PREFIX.length);
        on = isOn(c, type);
        b.classList.add('mc-indbtn');
        if (!specs[type]?.icon) {
          b.classList.add('mc-indbtn-text');
          b.title = `${nameOf(type)}（按住左右拖曳排序，右鍵更多）`;
        }
      } else {
        const d = actions.get(id);
        if (!d?.active) continue;
        try { on = !!d.active(ctx); } catch {}
      }
      const v = on ? '1' : '';
      if ((b.dataset.mcOn ?? '') !== v) b.dataset.mcOn = v;
      b.setAttribute('aria-pressed', String(on));
    }
  }
  let raf = 0;
  const repaint = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; paint(); }); };

  // 拖曳排序：移動超過 5px 才算拖曳，不然是一般的點一下
  let justDragged = false;
  window.addEventListener('click', (e) => {
    if (justDragged && e.target.closest?.('.mc-indbtn')) { e.stopPropagation(); e.preventDefault(); }
  }, true);
  document.addEventListener('pointerdown', (e) => {
    const btn = e.target.closest?.('button.mc-indbtn');
    if (!btn || e.button !== 0) return;
    const host = btn.parentElement;
    const x0 = e.clientX;
    let dragging = false;
    const move = (ev) => {
      if (!dragging) {
        if (Math.abs(ev.clientX - x0) < 5) return;
        dragging = true;
        btn.classList.add('mc-indbtn-dragging');
      }
      const others = [...host.querySelectorAll('button.mc-indbtn')].filter((o) => o !== btn);
      let before = null;
      for (const o of others) {
        const r = o.getBoundingClientRect();
        if (ev.clientX < r.left + r.width / 2) { before = o; break; }
      }
      if (before) { if (btn.nextElementSibling !== before) host.insertBefore(btn, before); }
      else {
        const last = others.at(-1);
        if (last && last.nextElementSibling !== btn) last.after(btn);
      }
    };
    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      if (!dragging) return;
      btn.classList.remove('mc-indbtn-dragging');
      justDragged = true;
      setTimeout(() => { justDragged = false; }, 0);
      // 這個代號看不到的常用指標（例如只有 BTC 才有的）維持原本的位置，只重排看得到的
      const shown = [...host.querySelectorAll('button.mc-indbtn')].map((o) => o.dataset.actionId.slice(ID_PREFIX.length));
      const set = new Set(shown);
      let k = 0;
      setFavs(favs.map((t) => (set.has(t) ? shown[k++] : t)));
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  });

  // 右鍵：指標設定／從上方工具列移除
  let menu = null;
  const closeMenu = () => { menu?.remove(); menu = null; };
  document.addEventListener('contextmenu', (e) => {
    const btn = e.target.closest?.('button.mc-indbtn');
    if (!btn) return;
    e.preventDefault();
    closeMenu();
    const type = btn.dataset.actionId.slice(ID_PREFIX.length);
    const h = handlesOf(chart(), type)[0];
    menu = document.createElement('div');
    menu.className = 'mc-menu';
    const items = [
      ...(h ? [['⚙', '指標設定…', () => chart().renderer?.openIndicatorSettings?.(h.id)]] : []),
      [h ? '✕' : '＋', h ? '從圖上移除' : '加到圖上', () => toggle(type)],
      ['☆', '從上方工具列移除', () => setFav(type, false)],
    ];
    for (const [icon, label, run] of items) {
      const b = document.createElement('button');
      b.type = 'button';
      b.innerHTML = `<span>${icon}</span>`;
      b.append(label);
      b.addEventListener('click', () => { closeMenu(); run(); });
      menu.append(b);
    }
    document.body.append(menu);
    const r = btn.getBoundingClientRect();
    const m = menu.getBoundingClientRect();
    menu.style.left = `${Math.min(r.left, window.innerWidth - m.width - 4)}px`;
    menu.style.top = `${r.bottom + 4}px`;
    setTimeout(() => {
      const off = (ev) => {
        if (menu?.contains(ev.target)) return;
        closeMenu();
        window.removeEventListener('pointerdown', off, true);
        window.removeEventListener('keydown', esc, true);
      };
      const esc = (ev) => { if (ev.key === 'Escape') off(ev); };
      window.addEventListener('pointerdown', off, true);
      window.addEventListener('keydown', esc, true);
    }, 0);
  });

  // ---------------------------------------------------------------- 指標選單：☆、「我的指標」分組、「開啟中」標記
  const picker = {
    sync() { try { ws().indicatorPicker?.sync(); } catch {} },
    decorate() {
      const p = ws().indicatorPicker;
      const list = p?.list;
      if (!list) return;
      const lib = catalog();
      let onRows = [];
      try { onRows = ws().active.onChartRows(); } catch {}
      const c = chart();
      for (const row of list.querySelectorAll('.vela-ip-row')) {
        const r = row.dataset.library !== undefined ? lib[Number(row.dataset.library)] : onRows[Number(row.dataset.instance)];
        const type = r?.nativeType;
        if (!type) continue;
        row.dataset.mcType = type;
        if (row.dataset.library !== undefined && isOn(c, type)) {
          const tag = document.createElement('span');
          tag.className = 'mc-ip-on';
          tag.textContent = '開啟中';
          row.querySelector('.vela-ip-name')?.after(tag);
        }
        const star = document.createElement('button');
        star.type = 'button';
        star.className = 'mc-ip-star';
        const paintStar = () => {
          const on = isFav(type);
          star.textContent = on ? '★' : '☆';
          star.setAttribute('aria-pressed', String(on));
          star.title = on ? '從上方工具列移除' : '加到上方工具列';
          star.setAttribute('aria-label', star.title);
        };
        paintStar();
        star.addEventListener('click', (e) => {
          e.stopPropagation();
          setFav(type, !isFav(type));
          for (const s of list.querySelectorAll(`.vela-ip-row[data-mc-type="${CSS.escape(type)}"] .mc-ip-star`)) {
            const on = isFav(type);
            s.textContent = on ? '★' : '☆';
            s.setAttribute('aria-pressed', String(on));
            s.title = on ? '從上方工具列移除' : '加到上方工具列';
          }
        });
        const trash = row.querySelector('.vela-ip-trash');
        if (trash) trash.before(star);
        else row.append(star);
      }
      // 自己做的指標（my.*）拉到最上面獨立一組
      const mine = [...list.children].filter((el) => el.classList.contains('vela-ip-row') && el.dataset.mcType?.startsWith('my.'));
      if (mine.length) {
        const head = document.createElement('div');
        head.className = 'vela-ip-group';
        head.textContent = '我的指標';
        const firstGroup = [...list.children].find((el) => el.classList.contains('vela-ip-group'));
        list.insertBefore(head, firstGroup ?? null);
        head.after(...mine);
        // 被搬空的分組標題拿掉（搜尋時可能只剩自己的指標）
        for (const g of [...list.children].filter((el) => el.classList.contains('vela-ip-group'))) {
          const next = g.nextElementSibling;
          if (!next || next.classList.contains('vela-ip-group')) g.remove();
        }
      }
    },
  };

  function attach() {
    const w = ws();
    register(); // 圖表建好後指標名稱才查得到（沒有圖示的按鈕要用名稱）
    // 工具列每次重畫（換代號、登入狀態變了…）都重新上色
    const tb = w.topbar;
    if (tb?.renderActions && !tb.__mcWrapped) {
      const orig = tb.renderActions.bind(tb);
      tb.renderActions = (...a) => { const r = orig(...a); paint(); return r; };
      tb.__mcWrapped = true;
    }
    const ip = w.indicatorPicker;
    if (ip?.refresh && !ip.__mcWrapped) {
      const orig = ip.refresh.bind(ip);
      ip.refresh = (...a) => { const r = orig(...a); try { picker.decorate(); } catch (e) { console.warn('指標選單加星號失敗', e); } return r; };
      ip.__mcWrapped = true;
    }
    const c = chart();
    for (const ev of ['indicator:added', 'indicator:removed', 'market:changed']) c.on(ev, () => { repaint(); picker.sync(); });
    try { c.renderer.onConfigChanged?.(repaint); } catch {}
    w.on?.('state:changed', repaint);
    // 按了上方按鈕或快捷鍵（磁吸、對數、隱藏畫線…）之後
    document.addEventListener('click', () => setTimeout(repaint, 0), true);
    window.addEventListener('keyup', () => setTimeout(repaint, 0));
    w.refreshActions?.();
    paint();
  }

  return {
    attach,
    toggle,
    repaint,
    /** 其他有 active 狀態的上方按鈕：登記後也會亮起來 */
    noteAction(desc) { actions.set(desc.id, desc); return desc; },
    /** 工具列每次重畫後要做的事（例如沒登入時人像按鈕的驚嘆號） */
    onPaint(fn) { painters.push(fn); },
  };
}
