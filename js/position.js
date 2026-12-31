// Открытая позиция на графике, как инструмент Long/Short в TradingView: зелёная область между входом и
// тейк-профитом, красная между входом и стоп-лоссом. Уровни берутся из самой позиции на Bybit.

const GREEN = "rgba(23,201,114,0.20)";
const RED = "rgba(245,72,76,0.20)";
const GREEN_LINE = "rgba(23,201,114,0.95)";
const RED_LINE = "rgba(245,72,76,0.95)";
const ENTRY_LINE = "rgba(152,152,157,0.95)";

const usd = (v) => `${v < 0 ? "−" : "+"}${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} $`;

/** Цифры для подписей: прибыль по TP и убыток по SL в долларах (без комиссий). */
/** На сколько свечей правее последней тянется область открытой позиции. */
export const POSITION_BARS_RIGHT = 12;

export function positionMoney(p) {
  const size = Number(p.size);
  const tp = p.tp > 0 ? size * (p.side === "long" ? p.tp - p.entry : p.entry - p.tp) : null;
  const sl = p.sl > 0 ? size * (p.side === "long" ? p.sl - p.entry : p.entry - p.sl) : null;
  return { tp, sl };
}

export class PositionPrimitive {
  /** indexOf(timeSec) → индекс свечи или null; пересчитывается при каждой отрисовке. */
  constructor(indexOf, lastIndex, compact = false) {
    this.compact = compact;
    this.indexOf = indexOf;
    this.lastIndex = lastIndex;
    this.model = null;
    this.chart = null;
    this.series = null;
    this.request = null;
    this.view = { zOrder: () => "bottom", renderer: () => ({ draw: (target) => this.paint(target) }) };
    this.badge = { zOrder: () => "top", renderer: () => ({ draw: (target) => this.paintBadge(target) }) };
  }

  attached({ chart, series, requestUpdate }) {
    this.chart = chart;
    this.series = series;
    this.request = requestUpdate;
  }

  detached() {
    this.chart = null;
    this.series = null;
    this.request = null;
  }

  paneViews() { return [this.view, this.badge]; }

  updateAllViews() {}

  set(model) {
    this.model = model;
    if (this.request) this.request();
  }

  /** Для позиций демо-счёта сверху графика пишется «ДЕМО ТОРГОВЛЯ». */
  paintBadge(target) {
    const p = this.model;
    if (!p || !p.demo) return;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const text = "ДЕМО ТОРГОВЛЯ";
      ctx.save();
      const c = this.compact;
      ctx.font = `700 ${c ? 8 : 11}px -apple-system, sans-serif`;
      ctx.textBaseline = "middle";
      ctx.textAlign = "center";
      const w = ctx.measureText(text).width + (c ? 10 : 16);
      const x = (mediaSize.width - w) / 2;
      ctx.fillStyle = "rgba(240,185,11,0.92)";
      ctx.fillRect(x, 4, w, c ? 12 : 18);
      ctx.fillStyle = "#1a1405";
      ctx.fillText(text, mediaSize.width / 2, c ? 10.5 : 13.5);
      ctx.restore();
    });
  }

  paint(target) {
    const p = this.model;
    if (!p || !this.chart || !this.series) return;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const ts = this.chart.timeScale();
      const yEntry = this.series.priceToCoordinate(p.entry);
      if (yEntry === null) return;
      const index = this.indexOf(p.created);
      const half = (ts.options().barSpacing || 6) / 2;
      const cx = index === null ? null : ts.logicalToCoordinate(index);
      // левый край — левая граница свечи входа; если вход раньше истории, край за экраном
      const edge = cx === null ? -1 : cx - half;
      const left = Math.max(0, edge);
      const rx = ts.logicalToCoordinate(this.lastIndex() + POSITION_BARS_RIGHT);
      const right = Math.min(mediaSize.width, rx === null ? mediaSize.width : rx);
      if (right - left < 4) return;
      const money = positionMoney(p);
      ctx.save();
      try {
        const area = (price, fill, stroke, text) => {
          if (!(price > 0)) return;
          const y = this.series.priceToCoordinate(price);
          if (y === null) return;
          const top = Math.min(y, yEntry);
          ctx.fillStyle = fill;
          ctx.fillRect(left, top, right - left, Math.abs(y - yEntry));
          ctx.strokeStyle = stroke;
          ctx.lineWidth = 1;
          ctx.setLineDash([5, 3]);
          ctx.beginPath();
          ctx.moveTo(left, y);
          ctx.lineTo(right, y);
          ctx.stroke();
          ctx.setLineDash([]);
          label(ctx, text, left + 6, y, stroke, y < yEntry ? "below" : "above", this.compact);
        };
        area(p.tp, GREEN, GREEN_LINE, `TP ${money.tp === null ? "" : usd(money.tp)}`);
        area(p.sl, RED, RED_LINE, `SL ${money.sl === null ? "" : usd(money.sl)}`);
        ctx.strokeStyle = ENTRY_LINE;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(left, yEntry);
        ctx.lineTo(right, yEntry);
        ctx.stroke();
        if (edge >= 0) {
          const ys = [yEntry, p.tp > 0 ? this.series.priceToCoordinate(p.tp) : null, p.sl > 0 ? this.series.priceToCoordinate(p.sl) : null].filter((v) => v !== null);
          ctx.strokeStyle = ENTRY_LINE;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(left + 0.5, Math.min(...ys));
          ctx.lineTo(left + 0.5, Math.max(...ys));
          ctx.stroke();
        }
        const pnl = Number.isFinite(p.pnl) ? `  ${usd(p.pnl)}` : "";
        label(ctx, `${p.side === "long" ? "Лонг" : "Шорт"} ${p.sizeText}${pnl}`, left + 6, yEntry, ENTRY_LINE, "centre", this.compact);
      } finally {
        ctx.restore();
      }
    });
  }
}

/** Подпись в плашке; "below" — под линией (внутри области), "above" — над линией. */
function label(ctx, text, x, y, color, where, compact = false) {
  ctx.font = `600 ${compact ? 8 : 11}px -apple-system, sans-serif`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  const w = ctx.measureText(text).width + (compact ? 6 : 10);
  const h = compact ? 12 : 18;
  let top = y - h / 2;
  if (where === "above") top = y - h - 2;
  if (where === "below") top = y + 2;
  ctx.fillStyle = "rgba(20,26,28,0.82)";
  ctx.fillRect(x, top, w, h);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.strokeRect(x + 0.5, top + 0.5, w - 1, h - 1);
  ctx.fillStyle = "#EBEBF0";
  ctx.fillText(text, x + (compact ? 3 : 5), top + h / 2 + 0.5);
}

/** Данные позиции для рисования (график и мини-график). `demo` — позиция демо-счёта. */
export function positionModel(p, demo = false) {
  const ms = Number.isFinite(p.opened) && p.opened > 0 ? p.opened : p.created;
  return {
    side: p.side, entry: p.entry, sl: p.sl, tp: p.tp, size: p.size, sizeText: p.sizeText,
    created: Number.isFinite(ms) ? Math.floor(ms / 1000) : 0, pnl: p.pnl, demo,
  };
}
