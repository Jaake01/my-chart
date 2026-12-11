// 沒登入 Google 時，右上角人像按鈕多一個橘色小驚嘆號：提醒自選清單、畫線、設定只存在這台瀏覽器，別台電腦看不到。
//
// 起因（2026-12）：家裡的電腦沒登入，建的自選清單沒上傳，到公司看不到，以為清單不見了。
// - 確定沒登入才顯示（剛打開、Firebase 還在確認登入狀態時不顯示，避免閃一下）
// - 滑鼠移上去的提示文字也改成說明沒登入的後果（main.js 的 accountLabel）；登入後驚嘆號自動消失
// Vela 每次重畫工具列都會重建按鈕，所以 main.js 在工具列重畫後會再呼叫 update()。

const STYLE = `
.vela-widget-tool[data-mc-warn="1"] { position: relative; }
.vela-widget-tool[data-mc-warn="1"]::after { content: "!"; position: absolute; top: 2px; right: 2px; width: 13px; height: 13px;
  border-radius: 50%; background: #f0a020; color: #131722; font: 700 10px/13px -apple-system, BlinkMacSystemFont, Roboto, sans-serif;
  text-align: center; pointer-events: none; box-shadow: 0 0 0 2px #131722; }
`;

/** store：store.js */
export function setupLoginWarn({ store }) {
  const st = document.createElement('style');
  st.textContent = STYLE;
  document.head.append(st);

  function update(s = store.status) {
    const out = s.enabled && s.authKnown && !s.user;
    const btn = document.querySelector('[data-action-id="mc.account"]');
    if (!btn) return;
    if ((btn.dataset.mcWarn === '1') !== out) btn.dataset.mcWarn = out ? '1' : '';
  }
  store.onStatus(update);
  return { update: () => update() };
}
