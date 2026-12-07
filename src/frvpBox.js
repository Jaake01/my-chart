// 固定範圍成交量分布（Vela 的 fixedrangevp 畫線）後面加一塊淺色底框，跟 TradingView 一樣。
//
// Vela 的這個工具本身沒有底色可以設，所以用一層畫在 K 線下面的 renderer layer（顏色在 FRVP 設定視窗的「底框」，見 vite.config.js）：
// 每次重畫時找出所有 fixedrangevp 畫線，依兩端的時間抓這段 K 棒的最高、最低價，畫一個半透明方框。

import { registerRendererLayer } from '@luxalgo/vela/plugin';

export const FRVP_BOX_COLOR = 'rgba(120, 144, 200, 0.10)';

/** getChart：回傳目前的 chart（main.js 的 chart()） */
export function registerFrvpBox(getChart) {
  registerRendererLayer({
    id: 'mc.frvp-box',
    placement: 'below-data', // 畫在 K 線下面
    repaintOnCursor: true, // 拖曳畫線兩端時，底框要跟著動（拖曳時只有滑鼠移動會觸發重畫）
    create: () => {
      let canvas = null;
      return {
        mount(c) { canvas = c; },
        render({ bars, coords, scale, bounds }) {
          if (!canvas) return;
          const ctx = canvas.getContext('2d');
          const dpr = coords.dpr || 1;
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          let list = [];
          try { list = getChart()?.drawings.toJSON().drawings ?? []; } catch { return; }
          const boxes = list.filter((d) => d.type === 'fixedrangevp' && d.visible !== false && d.anchors?.length >= 2);
          if (!boxes.length || !bars?.length) return;
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          for (const d of boxes) {
            const t0 = Math.min(d.anchors[0].time, d.anchors[1].time);
            const t1 = Math.max(d.anchors[0].time, d.anchors[1].time);
            // 跟 Vela 算分布用的範圍一樣：這段 K 棒的最高價～最低價
            let hi = -Infinity;
            let lo = Infinity;
            for (const b of bars) {
              if (b.time < t0 || b.time > t1) continue;
              if (b.high > hi) hi = b.high;
              if (b.low < lo) lo = b.low;
            }
            if (!(hi >= lo)) continue;
            const x0 = coords.timeToX(t0);
            const x1 = coords.timeToX(t1);
            const y0 = coords.priceToY(hi, scale, bounds);
            const y1 = coords.priceToY(lo, scale, bounds);
            if (![x0, x1, y0, y1].every(Number.isFinite)) continue;
            ctx.fillStyle = d.props?.boxColor || FRVP_BOX_COLOR; // FRVP 設定視窗裡的「底框」顏色
            ctx.fillRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
          }
        },
      };
    },
  });
}
