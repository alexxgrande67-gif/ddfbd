// «Мой счёт»: баланс, открытые позиции, активные ордера. Закрыть позицию, изменить SL/TP и
// отменить ордер можно только через окно подтверждения.

import { h, fill, decimalsOf } from "./dom.js";
import { loadAccount, closePosition, closeLimit, cancelOrder, setStops, errorText, isUncertain } from "./orders.js";
import { planHalf } from "./half.js";
import { positionModel } from "./position.js";
import { createMiniCharts } from "./minichart.js";

const REFRESH_MS = 5000;
const $ = (id) => document.getElementById(id);
const finite = Number.isFinite;
const NOTICE_MS = 10000;

/** Дата и время открытия в часовом поясе телефона. */
const when = (ms) => (finite(ms) && ms > 0
  ? new Date(ms).toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" })
  : "—");

const money = (v, sign = false) => {
  if (!finite(v)) return "—";
  const text = Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (!sign) return v < 0 ? `−${text}` : text;
  return `${v < 0 ? "−" : v > 0 ? "+" : ""}${text}`;
};

/**
 * Окно подтверждения действия, которое меняет что-то на бирже.
 * run() вызывается только после нажатия кнопки; пока идёт запрос, окно не закрывается и
 * повторное нажатие игнорируется. Если связь оборвалась и неизвестно, дошёл ли запрос,
 * повтор в этом окне не предлагается.
 */
export function confirmRun({ title, rows, note = "", okText, danger = false, run }) {
  const dialog = $("dlg-act");
  const ok = $("act-ok");
  const cancel = $("act-cancel");
  const msg = $("act-msg");
  $("dlg-act-title").textContent = title;
  fill($("act-body"), rows.map(([name, value]) => h("div", { class: "kv" }, h("span", { text: name }), h("span", { text: value }))));
  $("act-note").textContent = note;
  msg.textContent = "";
  msg.className = "msg";
  ok.textContent = okText;
  ok.className = `btn ${danger ? "danger" : "primary"}`;
  ok.disabled = false;
  cancel.disabled = false;
  cancel.textContent = "Отмена";
  let busy = false;
  let done = false;
  return new Promise((resolve) => {
    const finish = (value) => {
      if (done) return;
      done = true;
      if (dialog.open) dialog.close();
      resolve(value);
    };
    ok.onclick = async () => {
      if (busy) return;
      busy = true;
      ok.disabled = true;
      cancel.disabled = true;
      msg.className = "msg warn";
      msg.textContent = "Отправляю на Bybit…";
      try {
        await run();
        finish(true);
      } catch (error) {
        busy = false;
        msg.className = "msg";
        cancel.disabled = false;
        cancel.textContent = "Закрыть";
        if (isUncertain(error)) {
          msg.textContent = "Связь с Bybit оборвалась, неизвестно, выполнено ли действие. Проверьте «Мой счёт» и не повторяйте вслепую.";
        } else {
          msg.textContent = errorText(error);
          ok.disabled = false;
        }
      }
    };
    cancel.onclick = () => { if (!busy) finish(false); };
    dialog.oncancel = (event) => { if (busy) event.preventDefault(); else finish(false); };
    dialog.showModal();
  });
}

export function createAccount({ kind = "real", root, getById, getCreds, requestKey, onChange, onOpen }) {
  const demo = kind === "demo";
  const minis = createMiniCharts();
  const st = { data: null, error: null, notice: "", noticeTimer: null, loading: false, timer: null, shown: false, token: 0 };

  const decimals = (symbol) => {
    const inst = getById(`${symbol}.P`);
    return inst ? decimalsOf(inst.tick) : 2;
  };
  const price = (symbol, v) => (finite(v) && v > 0
    ? v.toLocaleString("en-US", { minimumFractionDigits: decimals(symbol), maximumFractionDigits: decimals(symbol) })
    : "—");
  const kv = (name, value, cls = "") => h("div", { class: "kv" }, h("span", { text: name }), h("span", { class: cls, text: value }));

  let pendingMinis = [];

  function render() {
    const creds = getCreds();
    if (!creds) {
      fill(root, h("div", { class: "block" },
        h("h4", { text: demo ? "Ключ демо-счёта Bybit" : "Ключ Bybit" }),
        h("p", { class: "hint", text: demo
          ? "Создайте на Bybit ключ в режиме «Demo Trading» и добавьте его здесь. Это учебный счёт: настоящие деньги не используются."
          : "Чтобы видеть счёт и торговать, добавьте ключ. Нужны права «Контракты → Ордера и позиции» без права вывода." }),
        h("button", { class: "btn primary", type: "button", text: "Подключить ключ", onclick: () => requestKey(kind) })));
      return;
    }
    const d = st.data;
    const parts = [];
    parts.push(h("div", { class: "acc-head" },
      h("span", { class: "hint", text: st.loading && !d ? "Загружаю…" : d ? `Обновлено ${new Date(d.at).toLocaleTimeString("ru-RU")}` : "" }),
      h("button", { class: "btn", type: "button", text: "Обновить", onclick: () => refresh() })));
    if (st.error) parts.push(h("p", { class: "msg", text: st.error }));
    if (st.notice) parts.push(h("p", { class: "msg", text: st.notice }));
    if (d) {
      const w = d.wallet;
      parts.push(h("div", { class: "block" },
        h("h4", { text: "Баланс, USDT" }),
        kv("Всего на счёте", money(w.equity)),
        kv("Доступно", money(w.available)),
        kv("В позициях (маржа)", money(w.margin)),
        kv("Нереализованный PnL", money(w.pnl, true), w.pnl > 0 ? "up" : w.pnl < 0 ? "down" : "")));
      parts.push(h("h4", { class: "acc-title", text: `Позиции (${d.positions.length})${demo ? " · ДЕМО" : ""}` }));
      if (!d.positions.length) parts.push(h("p", { class: "hint", text: "Открытых позиций нет." }));
      const keep = new Set();
      for (const p of d.positions) {
        const key = `${p.symbol}|${p.positionIdx}|${p.side}`;
        const inst = getById(`${p.symbol}.P`);
        if (inst) keep.add(key);
        parts.push(positionCard(p, inst ? minis.box(key, inst) : null));
      }
      minis.prune(keep);
      pendingMinis = d.positions.filter((p) => keep.has(`${p.symbol}|${p.positionIdx}|${p.side}`));
      parts.push(h("h4", { class: "acc-title", text: `Активные ордера (${d.orders.length})` }));
      if (!d.orders.length) parts.push(h("p", { class: "hint", text: "Активных ордеров нет." }));
      for (const o of d.orders) parts.push(orderCard(o));
    }
    fill(root, parts);
    for (const p of pendingMinis) minis.update(`${p.symbol}|${p.positionIdx}|${p.side}`, positionModel(p, demo));
    pendingMinis = [];
  }

  function positionCard(p, miniBox) {
    const roe = finite(p.value) && finite(p.leverage) && p.leverage > 0 && p.value > 0 ? (p.pnl / (p.value / p.leverage)) * 100 : Number.NaN;
    const long = p.side === "long";
    return h("div", {
      class: "pos clickable",
      onclick: (event) => { if (!event.target.closest(".pos-actions") && onOpen) onOpen(p); },
    },
      h("div", { class: "pos-head" },
        h("b", { text: `${p.symbol}.P` }),
        h("span", { class: `badge ${long ? "long" : "short"}`, text: long ? "ЛОНГ" : "ШОРТ" }),
        h("span", { class: "hint", text: `${finite(p.leverage) ? `${p.leverage}x` : ""} ${p.isolated ? "изолир." : "кросс"}` }),
        h("span", { class: "open-hint", text: "График ›" })),
      kv("Открыта", when(finite(p.opened) && p.opened > 0 ? p.opened : p.created)),
      kv("Размер", p.sizeText),
      kv("Цена входа", price(p.symbol, p.entry)),
      kv("Текущая цена", price(p.symbol, p.mark)),
      kv("PnL", `${money(p.pnl, true)}${finite(roe) ? ` (${roe >= 0 ? "+" : "−"}${Math.abs(roe).toFixed(1)}%)` : ""}`, p.pnl > 0 ? "up" : p.pnl < 0 ? "down" : ""),
      kv("Ликвидация", price(p.symbol, p.liq)),
      kv("Стоп-лосс", price(p.symbol, p.sl)),
      kv("Тейк-профит", price(p.symbol, p.tp)),
      miniBox ? h("div", { class: "mini-wrap" }, miniBox) : null,
      h("div", { class: "pos-actions" },
        h("button", { class: "btn", type: "button", text: "SL/TP", onclick: () => editStops(p) }),
        h("button", { class: "btn", type: "button", text: "1:1 50%", onclick: () => halfIt(p) }),
        h("button", { class: "btn danger", type: "button", text: "Закрыть", onclick: () => closeIt(p) })));
  }

  function orderCard(o) {
    const long = o.side === "long";
    const kind = o.type === "Limit" ? "Лимитный" : o.type === "Market" ? "Рыночный" : o.type;
    return h("div", { class: "pos" },
      h("div", { class: "pos-head" },
        h("b", { text: `${o.symbol}.P` }),
        h("span", { class: `badge ${long ? "long" : "short"}`, text: long ? "ПОКУПКА" : "ПРОДАЖА" }),
        o.reduceOnly ? h("span", { class: "hint", text: "закрытие" }) : null),
      kv("Создан", when(o.created)),
      kv("Тип", o.stopType ? `${kind} · ${o.stopType}` : kind),
      kv("Размер", o.qtyText),
      kv(o.price > 0 ? "Цена" : "Цена срабатывания", price(o.symbol, o.price > 0 ? o.price : o.trigger)),
      h("div", { class: "pos-actions" },
        h("button", { class: "btn danger", type: "button", text: "Отменить ордер", onclick: () => cancelIt(o) })));
  }

  async function act(config) {
    const ok = await confirmRun(demo ? { ...config, title: `ДЕМО · ${config.title}` } : config);
    if (ok) {
      await refresh();
      if (onChange) onChange();
    }
  }

  function closeIt(p) {
    return act({
      title: "Закрыть позицию?",
      rows: [
        ["Монета", `${p.symbol}.P`],
        ["Сторона", p.side === "long" ? "Лонг" : "Шорт"],
        ["Размер", p.sizeText],
        ["Как", "рыночным ордером, целиком"],
        ["Текущий PnL", `${money(p.pnl, true)} USDT`],
      ],
      okText: "Закрыть позицию",
      danger: true,
      run: () => closePosition(getCreds(), p),
    });
  }

  function notify(text) {
    st.notice = text;
    clearTimeout(st.noticeTimer);
    st.noticeTimer = text ? setTimeout(() => { st.notice = ""; if (st.shown) render(); }, NOTICE_MS) : null;
    if (st.shown) render();
  }

  /** Лимитный ордер на закрытие половины позиции по цене, зеркальной стоп-лоссу (1:1 по цене). */
  function halfIt(p) {
    notify("");
    const inst = getById(`${p.symbol}.P`);
    const rules = inst ? { tick: Number(inst.tick) || 0.01, qtyStep: Number(inst.qtyStep) || 0.001, minQty: Number(inst.minQty) || 0.001 } : null;
    const plan = planHalf(p, rules, st.data ? st.data.orders : []);
    if (!plan.ok) { notify(`${p.symbol}.P: ${plan.error}`); return Promise.resolve(); }
    const long = p.side === "long";
    return act({
      title: "Закрыть половину по 1:1?",
      rows: [
        ["Монета", `${p.symbol}.P`],
        ["Позиция", `${long ? "Лонг" : "Шорт"}, размер ${p.sizeText}`],
        ["Ордер", `Лимитный, ${long ? "продажа" : "покупка"}, только закрытие`],
        ["Количество (50%)", plan.qtyText],
        ["Цена", `${plan.priceText} (стоп ${price(p.symbol, p.sl)}, вход ${price(p.symbol, p.entry)})`],
        ["Прибыль на закрытой части", `≈ ${money(plan.profit, true)} USDT`],
        ["Риск по стопу на всю позицию", `${money(-plan.risk)} USDT`],
        ["Останется в позиции", plan.remainingText],
      ],
      note: plan.immediate ? "Цена уже достигнута: ордер исполнится сразу." : "",
      okText: "Разместить ордер",
      run: () => closeLimit(getCreds(), p, { qty: plan.qtyText, price: plan.priceText }),
    });
  }

  function cancelIt(o) {
    return act({
      title: "Отменить ордер?",
      rows: [
        ["Монета", `${o.symbol}.P`],
        ["Сторона", o.side === "long" ? "Покупка" : "Продажа"],
        ["Размер", o.qtyText],
        ["Цена", price(o.symbol, o.price > 0 ? o.price : o.trigger)],
      ],
      okText: "Отменить ордер",
      danger: true,
      run: () => cancelOrder(getCreds(), o),
    });
  }

  function editStops(p) {
    const dialog = $("dlg-sltp");
    const sl = $("sltp-sl");
    const tp = $("sltp-tp");
    $("dlg-sltp-title").textContent = `${demo ? "ДЕМО · " : ""}${p.symbol}.P: SL / TP`;
    $("sltp-hint").textContent = `Вход ${price(p.symbol, p.entry)}, сейчас ${price(p.symbol, p.mark)}. Пустое поле убирает уровень.`;
    const initial = (v) => (finite(v) && v > 0 ? String(v) : "");
    sl.value = initial(p.sl);
    tp.value = initial(p.tp);
    $("sltp-msg").textContent = "";
    $("sltp-cancel").onclick = () => dialog.close();
    $("sltp-ok").onclick = () => {
      const slText = sl.value.trim().replace(",", ".");
      const tpText = tp.value.trim().replace(",", ".");
      const slV = slText === "" ? 0 : Number(slText);
      const tpV = tpText === "" ? 0 : Number(tpText);
      const long = p.side === "long";
      let problem = "";
      if (!finite(slV) || !finite(tpV) || slV < 0 || tpV < 0) problem = "Введите числа";
      else if (slV > 0 && finite(p.mark) && (long ? slV >= p.mark : slV <= p.mark)) problem = long ? "Для лонга стоп-лосс должен быть ниже текущей цены" : "Для шорта стоп-лосс должен быть выше текущей цены";
      else if (tpV > 0 && finite(p.mark) && (long ? tpV <= p.mark : tpV >= p.mark)) problem = long ? "Для лонга тейк-профит должен быть выше текущей цены" : "Для шорта тейк-профит должен быть ниже текущей цены";
      if (problem) { $("sltp-msg").textContent = problem; return; }
      dialog.close();
      act({
        title: "Изменить SL/TP?",
        rows: [
          ["Монета", `${p.symbol}.P`],
          ["Сторона", long ? "Лонг" : "Шорт"],
          ["Стоп-лосс", slV > 0 ? `${price(p.symbol, p.sl)} → ${slText}` : p.sl > 0 ? `${price(p.symbol, p.sl)} → убрать` : "не задан"],
          ["Тейк-профит", tpV > 0 ? `${price(p.symbol, p.tp)} → ${tpText}` : p.tp > 0 ? `${price(p.symbol, p.tp)} → убрать` : "не задан"],
        ],
        okText: "Применить",
        run: () => setStops(getCreds(), p, { sl: slV > 0 ? slText : "", tp: tpV > 0 ? tpText : "" }),
      });
    };
    dialog.showModal();
  }

  async function refresh() {
    const creds = getCreds();
    if (!creds) { render(); return; }
    if (st.loading) return;
    st.loading = true;
    const token = st.token;
    try {
      const data = await loadAccount(creds);
      if (token !== st.token) return;
      st.data = data;
      st.error = null;
    } catch (error) {
      if (token !== st.token) return;
      st.error = errorText(error);
    } finally {
      st.loading = false;
    }
    if (st.shown) render();
  }

  const api = {
    show() {
      st.shown = true;
      render();
      refresh();
      clearInterval(st.timer);
      st.timer = setInterval(() => { if (!document.hidden) refresh(); }, REFRESH_MS);
    },
    hide() {
      st.shown = false;
      clearInterval(st.timer);
      st.timer = null;
    },
    /** Ключ добавлен, удалён или заблокирован. */
    reset() {
      minis.destroy();
      st.token += 1;
      st.data = null;
      st.error = null;
      st.loading = false;
      if (st.shown) api.show();
    },
    refresh,
  };
  return api;
}
