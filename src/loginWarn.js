// 沒登入 Google 時，在畫面上方顯示警示：自選清單、畫線、設定只存在這台瀏覽器，別台電腦看不到。
//
// 起因（2026-12）：家裡的電腦沒登入，建的自選清單沒上傳，到公司看不到，以為清單不見了。
// - 確定沒登入才顯示（剛打開、Firebase 還在確認登入狀態時不顯示，避免閃一下）
// - 按「登入 Google」直接登入；登入後自動消失
// - 按 ✕ 只在這次開啟期間隱藏，重新整理還是會出現；右上角人像按鈕在沒登入時一直是橘色
// - 有還沒上傳的修改時，會寫出幾筆

const STYLE = `
.mc-loginwarn { position: fixed; z-index: 45; left: 0; right: 0; margin: 0 auto; width: fit-content; top: 44px;
  display: flex; align-items: center; gap: 10px; padding: 6px 8px 6px 12px; max-width: calc(100vw - 16px); box-sizing: border-box;
  background: #3d2a05; border: 1px solid #f0a020; border-radius: 6px; box-shadow: 0 2px 12px rgba(0,0,0,.5);
  color: #fff; font: 13px -apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, "Noto Sans TC", "Microsoft JhengHei", sans-serif; }
.mc-loginwarn[hidden] { display: none; }
.mc-loginwarn-icon { color: #ffb43a; font-size: 16px; line-height: 1; }
.mc-loginwarn-text { line-height: 1.35; }
.mc-loginwarn-text b { color: #ffcf70; }
.mc-loginwarn button { all: unset; box-sizing: border-box; cursor: pointer; border-radius: 4px; white-space: nowrap; }
.mc-loginwarn .mc-loginwarn-go { padding: 4px 10px; background: #f0a020; color: #131722; font-weight: 700; }
.mc-loginwarn .mc-loginwarn-go:hover { background: #ffb43a; }
.mc-loginwarn .mc-loginwarn-x { width: 24px; height: 24px; display: inline-flex; align-items: center; justify-content: center; color: #fff; }
.mc-loginwarn .mc-loginwarn-x:hover { background: rgba(255,255,255,.12); }
.vela-widget-tool[data-mc-warn="1"] { color: #ffb43a !important; background: rgba(240,160,32,.18) !important; box-shadow: inset 0 -2px 0 #f0a020; }
@media (max-width: 700px) { .mc-loginwarn { top: 8px; font-size: 12px; gap: 8px; } .mc-loginwarn-more { display: none; } }
`;

/** store：store.js；signIn()：登入 */
export function setupLoginWarn({ store, signIn }) {
  const st = document.createElement('style');
  st.textContent = STYLE;
  document.head.append(st);

  const bar = document.createElement('div');
  bar.className = 'mc-loginwarn';
  bar.setAttribute('role', 'alert');
  bar.hidden = true;
  const icon = document.createElement('span');
  icon.className = 'mc-loginwarn-icon';
  icon.textContent = '⚠';
  const text = document.createElement('span');
  text.className = 'mc-loginwarn-text';
  const go = document.createElement('button');
  go.type = 'button';
  go.className = 'mc-loginwarn-go';
  go.textContent = '登入 Google';
  go.addEventListener('click', () => signIn());
  const x = document.createElement('button');
  x.type = 'button';
  x.className = 'mc-loginwarn-x';
  x.textContent = '✕';
  x.title = '這次先不要提醒（重新整理後還會出現）';
  x.setAttribute('aria-label', x.title);
  let dismissed = false;
  x.addEventListener('click', () => { dismissed = true; update(store.status); });
  bar.append(icon, text, go, x);
  document.body.append(bar);

  function update(s) {
    const out = s.enabled && s.authKnown && !s.user;
    const n = store.pendingCount();
    text.innerHTML = `<b>還沒登入 Google</b>：清單、畫線只存在這台電腦<span class="mc-loginwarn-more">，其他電腦看不到${n ? `（${n} 筆修改還沒上傳）` : ''}</span>`;
    bar.hidden = !out || dismissed;
    const btn = document.querySelector('[data-action-id="mc.account"]');
    if (btn && (btn.dataset.mcWarn === '1') !== out) btn.dataset.mcWarn = out ? '1' : '';
  }
  store.onStatus(update);
  return { update: () => update(store.status) };
}
