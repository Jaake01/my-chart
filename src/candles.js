// 縮小時讓 K 棒保持看得到實體。
// Vela 內建：每根 K 棒寬度 < 3px 就只畫一條細線（看不出開收），< 1px 才合併。
// 這一層畫在 K 線「後面」（below-data），每根 K 棒寬度 < WIDE_PX 時，
// 用比較寬的實體（只留 1 個裝置像素左右的間隔）補畫；Vela 原本的細線疊在上面、同顏色，看起來就是正常的 K 棒。
import { UP, DOWN } from './colors.js';
import { registerRendererLayer } from '@luxalgo/vela/plugin';

const WIDE_PX = 6; // 每根 K 棒佔的寬度（CSS px）小於這個才補畫；更寬時 Vela 自己畫得很清楚

registerRendererLayer({
  id: 'my.fatcandles',
  placement: 'below-data',
  create: () => {
    let canvas = null;
    return {
      mount(c) { canvas = c; },
      render({ bars, coords, scale, bounds, theme, priceStyle }) {
        if (!canvas) return;
        const g = canvas.getContext('2d');
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.clearRect(0, 0, canvas.width, canvas.height);
        if (priceStyle !== 'candles' || !bars?.length) return;
        const sp = coords.bodySpacing();
        if (!(sp >= 1 && sp < WIDE_PX)) return;
        const dpr = coords.dpr || 1;
        const pitch = sp * dpr; // 每根佔幾個裝置像素
        const gap = Math.max(1, Math.round(pitch * 0.2));
        const bw = Math.max(1, Math.round(pitch) - gap); // 實體寬（裝置像素）
        const half = Math.floor(bw / 2);
        const { from, to } = coords.visibleLogicalRange();
        const i0 = Math.max(0, Math.floor(from) - 1);
        const i1 = Math.min(bars.length - 1, Math.ceil(to) + 1);
        const clipTop = Math.round(bounds.top * dpr);
        const clipH = Math.round(bounds.height * dpr);
        g.save();
        g.beginPath();
        g.rect(0, clipTop, canvas.width, clipH);
        g.clip();
        const up = theme?.upColor || UP;
        const down = theme?.downColor || DOWN;
        const y = (p) => Math.round(coords.priceToY(p, scale, bounds) * dpr);
        for (const isUp of [true, false]) {
          g.fillStyle = isUp ? up : down;
          g.beginPath();
          for (let i = i0; i <= i1; i++) {
            const b = bars[i];
            if (!b || !(b.high > b.low) || (b.close >= b.open) !== isUp) continue;
            const cx = Math.round(coords.logicalToX(i) * dpr - 0.5); // 跟 Vela 的影線對齊
            const yH = y(b.high);
            const yL = y(b.low);
            const yO = y(b.open);
            const yC = y(b.close);
            const top = Math.min(yO, yC);
            const h = Math.max(1, Math.abs(yO - yC));
            g.rect(cx - half, top, bw, h); // 實體
            g.rect(cx, yH, 1, Math.max(1, yL - yH)); // 影線
          }
          g.fill();
        }
        g.restore();
      },
    };
  },
});

// 目前的縮放／右邊空白（K 棒單位），給 main.js 記住畫面用。getVisibleRange 只回到最後一根 K 棒，看不出右邊留了多少空白。
export const viewport = { barSpacing: 0, rightOffset: 0, width: 0, at: 0 };
registerRendererLayer({
  id: 'my.viewprobe',
  placement: 'below-data',
  create: () => ({
    mount() {},
    render({ coords }) {
      const v = coords.getViewport?.();
      if (v) { viewport.barSpacing = v.barSpacing; viewport.rightOffset = v.rightOffset; viewport.width = coords.width; viewport.at = Date.now(); }
    },
  }),
});
