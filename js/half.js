// Кнопка «1:1 50%»: лимитный ордер на закрытие половины позиции по цене, зеркальной стоп-лоссу.
// Чистые функции, без обращений к странице и к Bybit.

import { snap, format } from "./ticket.js";

const EPS = 1e-9;

/**
 * @param {{symbol:string, side:"long"|"short", size:number, entry:number, mark:number, sl:number}} p позиция
 * @param {{tick:number, qtyStep:number, minQty:number}|null} rules правила монеты
 * @param {Array} orders активные ордера счёта
 * @returns {{ok:false, error:string} | {ok:true, qty:number, price:number, qtyText:string, priceText:string,
 *   remainingText:string, profit:number, risk:number, immediate:boolean}}
 */
export function planHalf(p, rules, orders = []) {
  if (!rules) return { ok: false, error: "Нет данных по монете. Откройте вкладку «Графики» и дождитесь списка рынков." };
  const long = p.side === "long";
  if (!(p.sl > 0)) return { ok: false, error: "У позиции нет стоп-лосса. Сначала задайте SL кнопкой «SL/TP»." };
  const gap = long ? p.entry - p.sl : p.sl - p.entry;
  if (!(gap > 0)) {
    return { ok: false, error: long ? "Стоп-лосс не ниже цены входа: зеркальной цены нет." : "Стоп-лосс не выше цены входа: зеркальной цены нет." };
  }
  const target = long ? p.entry + gap : p.entry - gap;
  const price = snap(target, rules.tick, "round");
  if (!(price > 0) || (long ? price <= p.entry : price >= p.entry)) {
    return { ok: false, error: "Зеркальная цена слишком близка ко входу или некорректна." };
  }
  const qty = snap(p.size / 2, rules.qtyStep, "floor");
  if (!(qty > 0) || qty + EPS < rules.minQty) {
    return { ok: false, error: `Половина позиции меньше минимального размера ордера (${format(rules.minQty, rules.qtyStep)}).` };
  }
  const closeSide = long ? "short" : "long";
  const dup = orders.find((o) => o.symbol === p.symbol && o.reduceOnly && o.type === "Limit" && o.side === closeSide
    && Math.abs(o.price - price) < rules.tick / 2 + EPS && Math.abs(o.qty - qty) < rules.qtyStep / 2 + EPS);
  if (dup) return { ok: false, error: "Такой ордер уже размещён: смотрите «Активные ордера»." };
  const distance = Math.abs(price - p.entry);
  return {
    ok: true,
    qty,
    price,
    qtyText: format(qty, rules.qtyStep),
    priceText: format(price, rules.tick),
    remainingText: format(Math.max(p.size - qty, 0), rules.qtyStep),
    profit: qty * distance,
    risk: p.size * gap,
    immediate: Number.isFinite(p.mark) && (long ? p.mark >= price : p.mark <= price),
  };
}
