// Счёт и ордера на Bybit (V5, бессрочные USDT-контракты): баланс, позиции, ордера,
// отправка, отмена, закрытие позиции, SL/TP. Каждое действие, которое что-то меняет на бирже,
// вызывается только после подтверждения пользователя (см. account.js и trade.js).

import { signedGet, signedPost, ApiError } from "./bybit.js";

const CATEGORY = "linear";
const toNum = (x) => {
  const v = Number(x);
  return Number.isFinite(v) ? v : Number.NaN;
};

/** Понятный текст ошибки Bybit. */
export function errorText(error) {
  if (!error) return "Неизвестная ошибка";
  const code = error.code;
  if (code === 10005 || code === 10007) {
    return "У ключа нет права на торговлю. Создайте на Bybit ключ с правом «Контракты → Ордера и позиции» (без права вывода) и добавьте его в Настройках.";
  }
  if (code === 10003 || code === 10004 || code === 33004) return "Ключ или подпись не приняты Bybit. Проверьте ключ в Настройках.";
  if (code === 10002) return "Время на телефоне расходится со временем биржи. Включите автоматическую установку времени и повторите.";
  if (code === 10010) return "Bybit не принял запрос с этого IP-адреса: у ключа включена привязка к IP. Отключите её или добавьте адрес.";
  if (code === 110007 || code === 110004 || code === 110012) return "Недостаточно средств на счёте для этого ордера.";
  if (code === 110017) return "Позиции для закрытия уже нет.";
  if (code === 110072) return "Такой ордер уже был отправлен.";
  if (code === 110094 || code === 110095) return "Размер ордера меньше минимального для этой монеты.";
  const text = error.message || "Ошибка Bybit";
  return code ? `${text} (код ${code})` : text;
}

/** true, если неизвестно, дошёл ли запрос до биржи (обрыв связи, таймаут). */
export const isUncertain = (error) => error instanceof ApiError && error.code === null && error.status === null;

const newLinkId = () => `tm${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

const notModified = (error) =>
  [110026, 110043, 110025, 3400045, 34036, 34040, 3400085].includes(error && error.code)
  || /not modified|unchanged|same as/i.test((error && error.message) || "");

// MARK: Чтение

const accountTypes = { real: "UNIFIED", demo: "UNIFIED" };
const kindOf = (creds) => (creds && creds.demo ? "demo" : "real");

async function loadWallet(creds) {
  let res;
  const kind = kindOf(creds);
  try {
    res = await signedGet("/v5/account/wallet-balance", { accountType: accountTypes[kind] }, creds);
  } catch (error) {
    if (accountTypes[kind] === "UNIFIED" && error.code !== null && !error.rateLimited && error.code !== 10003 && error.code !== 10004 && error.code !== 10005) {
      accountTypes[kind] = "CONTRACT";
      res = await signedGet("/v5/account/wallet-balance", { accountType: accountTypes[kind] }, creds);
    } else {
      throw error;
    }
  }
  const acc = (res.list || [])[0] || {};
  const usdt = (acc.coin || []).find((c) => c.coin === "USDT") || {};
  const pick = (...values) => values.map(toNum).find((v) => Number.isFinite(v));
  return {
    equity: pick(acc.totalEquity, usdt.equity, usdt.walletBalance),
    available: pick(acc.totalAvailableBalance, usdt.availableToWithdraw, usdt.walletBalance),
    margin: pick(acc.totalInitialMargin, usdt.totalPositionIM, 0),
    pnl: pick(acc.totalPerpUPL, usdt.unrealisedPnl, 0),
    coin: "USDT",
  };
}

export async function loadPositions(creds) {
  const res = await signedGet("/v5/position/list", { category: CATEGORY, settleCoin: "USDT", limit: "200" }, creds);
  const list = (res.list || [])
    .map((p) => ({
      symbol: p.symbol,
      side: p.side === "Sell" ? "short" : "long",
      size: toNum(p.size),
      sizeText: p.size,
      entry: toNum(p.avgPrice),
      mark: toNum(p.markPrice),
      pnl: toNum(p.unrealisedPnl),
      leverage: toNum(p.leverage),
      liq: toNum(p.liqPrice),
      sl: toNum(p.stopLoss),
      tp: toNum(p.takeProfit),
      value: toNum(p.positionValue),
      positionIdx: Number(p.positionIdx) || 0,
      created: toNum(p.createdTime),
      isolated: String(p.tradeMode) === "1",
    }))
    .filter((p) => p.size > 0);
  await withOpened(creds, list);
  return list;
}

// Время открытия позиции (мс) по первой сделке текущей позиции; пересчитывается только при смене размера.
const openedCache = new Map();
const RETRY_AFTER_ERROR_MS = 60 * 1000;

async function withOpened(creds, list) {
  const kind = kindOf(creds);
  const keyOf = (p) => `${kind}|${p.symbol}|${p.positionIdx}|${p.side}`;
  const keys = new Set(list.map(keyOf));
  for (const key of [...openedCache.keys()]) if (key.startsWith(`${kind}|`) && !keys.has(key)) openedCache.delete(key);
  await Promise.all(list.map(async (p) => {
    const key = keyOf(p);
    const c = openedCache.get(key);
    if (c && c.size === p.size && (c.ok || Date.now() - c.at < RETRY_AFTER_ERROR_MS)) {
      p.opened = c.ms;
      return;
    }
    try {
      const ms = await loadEntryTime(creds, p);
      openedCache.set(key, { size: p.size, ms: ms || p.created, ok: true, at: Date.now() });
    } catch {
      // сделки недоступны (связь, права ключа): временно показываем createdTime позиции
      openedCache.set(key, { size: p.size, ms: (c && c.ms) || p.created, ok: false, at: Date.now() });
    }
    p.opened = openedCache.get(key).ms;
  }));
}

const WEEK = 7 * 24 * 3600 * 1000 - 60 * 1000;

/**
 * Время входа в текущую позицию (мс): идём по сделкам монеты от новых к старым и «откатываем» размер,
 * пока он не станет нулевым. Первая сделка, открывшая позицию из нуля, и есть вход.
 * Поле createdTime у Bybit так не работает: оно может указывать на очень старую запись позиции.
 * Возвращает null, если найти не удалось (тогда используется createdTime).
 */
export async function loadEntryTime(creds, p) {
  const hedge = p.positionIdx !== 0;
  const long = p.side === "long";
  // изменение размера позиции одной сделкой: «+» увеличивает её, «−» уменьшает
  const delta = (e) => {
    const q = toNum(e.execQty);
    const closed = toNum(e.closedSize) || 0;
    const inc = long ? e.side === "Buy" : e.side === "Sell";
    if (!hedge) return inc ? q : -q;
    if (inc) return closed > 0 ? 0 : q;
    return closed > 0 ? -q : 0;
  };
  let size = p.size;
  const eps = Math.max(p.size, 1) * 1e-9;
  let end = Date.now();
  for (let w = 0; w < 8; w += 1) {
    const start = end - WEEK;
    let cursor = "";
    for (let page = 0; page < 6; page += 1) {
      const params = { category: CATEGORY, symbol: p.symbol, execType: "Trade", limit: "100", startTime: String(start), endTime: String(end) };
      if (cursor) params.cursor = cursor;
      const res = await signedGet("/v5/execution/list", params, creds);
      const list = (res.list || []).slice().sort((a, b) => toNum(b.execTime) - toNum(a.execTime));
      for (const e of list) {
        const d = delta(e);
        if (!d) continue;
        size -= d;
        if (size <= eps) return toNum(e.execTime);
      }
      cursor = res.nextPageCursor || "";
      if (!cursor) break;
    }
    end = start;
  }
  return null;
}

async function loadOrders(creds) {
  const res = await signedGet("/v5/order/realtime", { category: CATEGORY, settleCoin: "USDT", limit: "50" }, creds);
  return (res.list || []).map((o) => ({
    id: o.orderId,
    symbol: o.symbol,
    side: o.side === "Sell" ? "short" : "long",
    type: o.orderType,
    price: toNum(o.price),
    trigger: toNum(o.triggerPrice),
    qty: toNum(o.qty),
    qtyText: o.qty,
    reduceOnly: o.reduceOnly === true || o.reduceOnly === "true",
    status: o.orderStatus,
    stopType: o.stopOrderType || "",
    created: toNum(o.createdTime),
  }));
}

/** Баланс, позиции и активные ордера одним обновлением. */
export async function loadAccount(creds) {
  const [wallet, positions, orders] = await Promise.all([loadWallet(creds), loadPositions(creds), loadOrders(creds)]);
  return { wallet, positions, orders, at: Date.now() };
}

// MARK: Действия

async function prepareSymbol(creds, { symbol, mode, leverage }) {
  const lev = String(leverage);
  const tradeMode = mode === "isolated" ? 1 : 0;
  try {
    await signedPost("/v5/position/switch-isolated", { category: CATEGORY, symbol, tradeMode, buyLeverage: lev, sellLeverage: lev }, creds);
  } catch (error) {
    if (notModified(error)) {
      /* режим уже такой */
    } else if (error.code === 100028 || error.code === 10001 || /unified/i.test(error.message || "")) {
      // единый торговый аккаунт: режим маржи общий для счёта
      try {
        await signedPost("/v5/account/set-margin-mode", { setMarginMode: mode === "isolated" ? "ISOLATED_MARGIN" : "REGULAR_MARGIN" }, creds);
      } catch (inner) {
        if (!notModified(inner)) throw new Error(`Не удалось выбрать тип маржи: ${errorText(inner)}`);
      }
    } else {
      throw new Error(`Не удалось выбрать тип маржи: ${errorText(error)}`);
    }
  }
  try {
    await signedPost("/v5/position/set-leverage", { category: CATEGORY, symbol, buyLeverage: lev, sellLeverage: lev }, creds);
  } catch (error) {
    if (!notModified(error)) throw new Error(`Не удалось выставить плечо: ${errorText(error)}`);
  }
}

/**
 * Открывает позицию. order: { symbol, side: "long"|"short", type: "market"|"limit", qty, price?, sl?, tp?,
 * leverage, mode }. Числа передаются уже строками в шаге цены и шаге размера.
 */
export async function placeOrder(creds, order) {
  await prepareSymbol(creds, order);
  const payload = {
    category: CATEGORY,
    symbol: order.symbol,
    side: order.side === "long" ? "Buy" : "Sell",
    orderType: order.type === "limit" ? "Limit" : "Market",
    qty: order.qty,
    timeInForce: order.type === "limit" ? "GTC" : "IOC",
    positionIdx: 0,
    orderLinkId: newLinkId(),
  };
  if (order.type === "limit") payload.price = order.price;
  if (order.sl) { payload.stopLoss = order.sl; payload.slTriggerBy = "LastPrice"; }
  if (order.tp) { payload.takeProfit = order.tp; payload.tpTriggerBy = "LastPrice"; }
  if (order.sl || order.tp) payload.tpslMode = "Full";
  try {
    return await signedPost("/v5/order/create", payload, creds);
  } catch (error) {
    // Режим хеджирования: сторона позиции задаётся индексом. Биржа ответила отказом, поэтому повтор безопасен.
    if (error.code === 10001 && /position idx|positionIdx/i.test(error.message || "")) {
      return signedPost("/v5/order/create", { ...payload, positionIdx: order.side === "long" ? 1 : 2, orderLinkId: newLinkId() }, creds);
    }
    throw error;
  }
}

export function cancelOrder(creds, order) {
  return signedPost("/v5/order/cancel", { category: CATEGORY, symbol: order.symbol, orderId: order.id }, creds);
}

/** Закрывает позицию целиком рыночным ордером «только уменьшить». */
export function closePosition(creds, position) {
  return signedPost("/v5/order/create", {
    category: CATEGORY,
    symbol: position.symbol,
    side: position.side === "long" ? "Sell" : "Buy",
    orderType: "Market",
    qty: position.sizeText,
    reduceOnly: true,
    timeInForce: "IOC",
    positionIdx: position.positionIdx,
    orderLinkId: newLinkId(),
  }, creds);
}

/** Лимитный ордер «только уменьшить» на часть позиции (кнопка «1:1 50%»). */
export function closeLimit(creds, position, { qty, price }) {
  return signedPost("/v5/order/create", {
    category: CATEGORY,
    symbol: position.symbol,
    side: position.side === "long" ? "Sell" : "Buy",
    orderType: "Limit",
    qty,
    price,
    reduceOnly: true,
    timeInForce: "GTC",
    positionIdx: position.positionIdx,
    orderLinkId: newLinkId(),
  }, creds);
}

/** Меняет SL/TP позиции. Пустое значение или 0 убирает уровень. */
export async function setStops(creds, position, { sl, tp }) {
  try {
    return await signedPost("/v5/position/trading-stop", {
      category: CATEGORY,
      symbol: position.symbol,
      positionIdx: position.positionIdx,
      tpslMode: "Full",
      stopLoss: sl || "0",
      takeProfit: tp || "0",
    }, creds);
  } catch (error) {
    if (notModified(error)) return null;
    throw error;
  }
}
