// 指標設定視窗的「樣式」欄位共用寫法：每條線＝顏色＋粗細＋線型（同一列），每塊塗色＝顏色（含透明度），
// 文字＝顏色＋大小。之後新增的物件一律用這裡的函式，不要把顏色、粗細寫死在畫圖的程式裡。

export const LINE_STYLES = { solid: '實線', dashed: '虛線', dotted: '點線' };
const WIDTHS = ['1', '2', '3', '4'];
const SIZES = ['9', '10', '11', '12', '13', '14', '16'];

const TAB = '樣式';

/** 一條線：`${key}Color`、`${key}Width`、`${key}Style` 三個 input 排在同一列。
 *  舊的顏色 key 要沿用（使用者改過的顏色才不會不見）時，用 colorKey 指定。 */
export function lineInputs(key, title, { color, width = 1, style = 'solid', group = '線', when, colorKey } = {}) {
  const row = { inline: `${key}-row`, group, tab: TAB, ...(when ? { when } : {}) };
  return [
    { key: colorKey ?? `${key}Color`, title, type: 'color', defval: color, ...row },
    { key: `${key}Width`, title: "", type: 'string', defval: String(width), options: WIDTHS, display: { options: Object.fromEntries(WIDTHS.map((w) => [w, `${w}px`])) }, ...row },
    { key: `${key}Style`, title: "", type: 'string', defval: style, options: Object.keys(LINE_STYLES), display: { options: LINE_STYLES }, ...row },
  ];
}

/** 一塊塗色（顏色可以調透明度） */
export function fillInput(key, title, color, { group = '塗色', when } = {}) {
  return { key, title, type: 'color', defval: color, group, tab: TAB, ...(when ? { when } : {}) };
}

/** 一段文字：`${key}Color`、`${key}Size` */
export function textInputs(key, title, { color, size = 11, group = '文字', when } = {}) {
  const row = { inline: `${key}-row`, group, tab: TAB, ...(when ? { when } : {}) };
  return [
    { key: `${key}Color`, title, type: 'color', defval: color, ...row },
    { key: `${key}Size`, title: "", type: 'string', defval: String(size), options: SIZES, display: { options: Object.fromEntries(SIZES.map((s) => [s, `${s}px`])) }, ...row },
  ];
}

/** 從 inputs 讀出一條線的樣式 { color, width, lineStyle }（給 Vela series 的 style 用） */
export function lineOf(inp, key, fallback = {}, colorKey) {
  return {
    color: inp[colorKey ?? `${key}Color`] || fallback.color,
    width: Number(inp[`${key}Width`]) || fallback.width || 1,
    lineStyle: inp[`${key}Style`] || fallback.style || 'solid',
  };
}

/** canvas 用：依線型設定虛線 */
export function applyDash(g, lineStyle, width = 1) {
  const w = Math.max(1, width);
  g.setLineDash(lineStyle === 'dashed' ? [4 * w, 3 * w] : lineStyle === 'dotted' ? [w, 2 * w] : []);
}
