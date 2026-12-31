// Маленькие графики в карточках позиций («Мой счёт»): свечи 15 минут и область позиции, без индикаторов.
// График живёт между перерисовками карточек, поэтому не мигает; свечи обновляются вместе со счётом.

import { loadKlines } from "./bybit.js";
import { decimalsOf } from "./dom.js";
import { PositionPrimitive, POSITION_BARS_RIGHT } from "./position.js";

const INTERVAL = "15";
const STEP_SEC = 900;
const MIN_BARS = 120;
const MAX_BARS = 1000;
const SHOW_MIN = 60; // не меньше стольких свечей на экране
const SHOW_MAX = 140; // и не больше
const TAIL_EVERY_MS = 4000;

const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const palette = () => ({ bg: css("--chart"), text: css("--dim"), grid: css("--grid"), border: css("--line"), up: css("--up"), down: css("--down") });
const pad = (n) => String(n).padStart(2, "0");

export function createMiniCharts() {
  const items = new Map();

  const style = (item) => {
    const c = palette();
    item.chart.applyOptions({
      layout: { background: { type: "solid", color: c.bg }, textColor: c.text },
      grid: { vertLines: { color: c.grid }, horzLines: { color: c.grid } },
      rightPriceScale: { borderColor: c.border },
      timeScale: { borderColor: c.border },
    });
    item.series.applyOptions({ upColor: c.up, downColor: c.down, wickUpColor: c.up, wickDownColor: c.down });
  };

  function indexOf(item, sec) {
    const bars = item.bars;
    if (!bars.length || !(sec >= bars[0].time)) return null;
    let lo = 0;
    let hi = bars.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (bars[mid].time <= sec) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  function create(key, inst) {
    const box = document.createElement("div");
    box.className = "mini";
    const c = palette();
    const chart = window.LightweightCharts.createChart(box, {
      autoSize: true,
      layout: { background: { type: "solid", color: c.bg }, textColor: c.text, fontFamily: "-apple-system, BlinkMacSystemFont, sans-serif", fontSize: 8 },
      grid: { vertLines: { color: c.grid }, horzLines: { color: c.grid } },
      crosshair: { mode: 0, vertLine: { visible: false, labelVisible: false }, horzLine: { visible: false, labelVisible: false } },
      handleScroll: false,
      handleScale: false,
      rightPriceScale: { borderColor: c.border, ticksVisible: false, minimumWidth: 40, scaleMargins: { top: 0.12, bottom: 0.12 } },
      timeScale: {
        borderColor: c.border, timeVisible: true, secondsVisible: false, rightOffset: 4,
        tickMarkFormatter: (time) => { const d = new Date(Number(time) * 1000); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; },
      },
    });
    const series = chart.addCandlestickSeries({
      upColor: c.up, downColor: c.down, wickUpColor: c.up, wickDownColor: c.down, borderVisible: false,
      priceFormat: { type: "price", precision: decimalsOf(inst.tick), minMove: Number(inst.tick) || 0.01 },
    });
    const item = { key, inst, box, chart, series, bars: [], model: null, prim: null, loading: false, loaded: false, needRange: false, lastTail: 0, gone: false };
    item.ro = new ResizeObserver(() => applyRange(item));
    item.ro.observe(box);
    item.prim = new PositionPrimitive((sec) => indexOf(item, sec), () => item.bars.length - 1, true);
    series.attachPrimitive(item.prim);
    series.applyOptions({
      autoscaleInfoProvider: (original) => {
        const range = original();
        const p = item.model;
        if (!range || !p) return range;
        const levels = [p.entry, p.sl, p.tp].filter((v) => v > 0);
        return { ...range, priceRange: { minValue: Math.min(range.priceRange.minValue, ...levels), maxValue: Math.max(range.priceRange.maxValue, ...levels) } };
      },
    });
    items.set(key, item);
    return item;
  }

  /** Показывает последние свечи и позицию. Делается, когда график уже имеет ширину: иначе свечи сожмутся. */
  function applyRange(item) {
    if (!item.needRange || !item.bars.length || item.box.clientWidth < 50) return;
    item.needRange = false;
    const last = item.bars.length - 1;
    const entry = item.model ? indexOf(item, item.model.created) : null;
    const wanted = entry === null ? last - SHOW_MAX : Math.min(entry - 6, last - SHOW_MIN);
    const from = Math.max(wanted, last - SHOW_MAX, 0);
    const right = POSITION_BARS_RIGHT + 3;
    // масштаб задаётся шириной свечи и отступом справа: не зависит от того, успел ли график измерить свою ширину
    const spacing = Math.max((item.box.clientWidth - 50) / (last - from + 1 + right), 0.6);
    item.chart.applyOptions({ timeScale: { barSpacing: spacing, rightOffset: right } });
    item.chart.timeScale().scrollToRealTime();
  }

  async function loadFirst(item) {
    item.loading = true;
    try {
      const sinceEntry = item.model && item.model.created > 0 ? Math.ceil((Date.now() / 1000 - item.model.created) / STEP_SEC) + 40 : MIN_BARS;
      const limit = Math.min(Math.max(sinceEntry, MIN_BARS), MAX_BARS);
      const bars = await loadKlines(item.inst, INTERVAL, { limit });
      if (item.gone || !bars.length) return;
      item.bars = bars;
      item.series.setData(bars);
      item.needRange = true;
      applyRange(item);
      item.loaded = true;
      item.lastTail = Date.now();
    } catch {
      /* связь пропала: следующая перерисовка попробует снова */
    } finally {
      item.loading = false;
    }
  }

  async function loadTail(item) {
    item.loading = true;
    try {
      const fresh = await loadKlines(item.inst, INTERVAL, { limit: 3 });
      if (item.gone) return;
      for (const bar of fresh) {
        const last = item.bars[item.bars.length - 1];
        if (!last || bar.time < last.time) continue;
        if (bar.time === last.time) item.bars[item.bars.length - 1] = bar;
        else item.bars.push(bar);
        item.series.update(bar);
      }
      item.lastTail = Date.now();
    } catch {
      /* ничего: график остаётся прежним */
    } finally {
      item.loading = false;
    }
  }

  const onTheme = () => { for (const item of items.values()) style(item); };
  window.addEventListener("tm-theme", onTheme);

  return {
    /** Элемент с графиком для карточки (создаётся один раз и переживает перерисовку списка). */
    box(key, inst) {
      return (items.get(key) || create(key, inst)).box;
    },
    /** Передаёт новую позицию и подгружает свечи. */
    update(key, model) {
      const item = items.get(key);
      if (!item) return;
      item.model = model;
      item.prim.set(model);
      if (item.loading) return;
      if (!item.loaded) loadFirst(item);
      else if (Date.now() - item.lastTail >= TAIL_EVERY_MS) loadTail(item);
    },
    /** Убирает графики закрытых позиций. */
    prune(keep) {
      for (const [key, item] of [...items]) {
        if (keep.has(key)) continue;
        item.gone = true;
        item.ro.disconnect();
        item.chart.remove();
        item.box.remove();
        items.delete(key);
      }
    },
    destroy() {
      this.prune(new Set());
    },
  };
}
