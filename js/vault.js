// Ключи Bybit на телефоне: два слота, «real» (реальный счёт) и «demo» (демо-счёт Bybit).
// Ключи хранятся в браузере телефона как есть, без пароля. Они ни при каких условиях не уходят никуда,
// кроме Bybit, и не попадают в логи. Поэтому нужен отдельный ключ БЕЗ права вывода средств.

import { store } from "./store.js";

export const KINDS = ["real", "demo"];
const slot = (kind) => `keys.${kind}`;
const LEGACY = "vault"; // прежнее хранилище, зашифрованное паролем

const read = (kind) => {
  const value = store.get(slot(kind), null);
  return value && typeof value.key === "string" && typeof value.secret === "string" && value.key && value.secret ? value : null;
};

/** Ключи слота или `null`. У демо-ключа `demo: true`: запросы уходят на api-demo.bybit.com. */
export function credentials(kind = "real") {
  const value = read(kind);
  return value ? { key: value.key, secret: value.secret, demo: kind === "demo" } : null;
}

export const hasKey = (kind = "real") => read(kind) !== null;

/** Сохраняет ключ слота. Возвращает false, если браузер не разрешил запись. */
export function save(kind, creds) {
  return store.set(slot(kind), { key: creds.key, secret: creds.secret });
}

export function forget(kind) {
  store.remove(slot(kind));
}

/** Удаляет ключи всех слотов и старое зашифрованное хранилище. */
export function forgetAll() {
  for (const kind of KINDS) store.remove(slot(kind));
  store.remove(LEGACY);
}

/** Остался ли ключ, зашифрованный паролем в прежней версии (прочитать его без пароля нельзя). */
export const hasLegacy = () => Boolean(store.get(LEGACY, null));

export const dropLegacy = () => store.remove(LEGACY);
