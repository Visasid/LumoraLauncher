import { useEffect, useState } from "react";
import { achievements, rarityLabels } from "../lib/achievements";
import type { Preferences, SteamConnection } from "../lib/achievements";

const toggles = [
  ["enabled", "Система достижений"], ["automatic", "Автоматическая синхронизация"],
  ["rarity", "Показывать редкость"], ["spoilers", "Защита от спойлеров"],
  ["rareEffects", "Эффекты редких достижений"], ["frames", "Рамки завершённых игр"],
  ["cardProgress", "Прогресс на карточках"], ["hideEmpty", "Скрывать пустые виджеты"],
  ["notifications", "Уведомления"], ["sound", "Звук уведомлений"],
  ["muteWhenPlaying", "Без уведомлений во время игры"], ["systemWhenHidden", "Системные уведомления при свёрнутом окне"],
  ["retryOffline", "Повторять синхронизацию после сбоя"],
] as const;
const numbers = [
  ["sessionMinutes", "Во время игры, мин", 2, 120],
  ["cacheHours", "Обновлять при выборе, ч", 1, 168],
  ["rarityDays", "Обновлять редкость, дн", 1, 30],
  ["toastSeconds", "Длительность уведомления, с", 3, 15],
  ["volume", "Громкость, %", 0, 100],
] as const;

export function AchievementSettings({ preferences }: { preferences: Preferences }) {
  const [draft, setDraft] = useState(preferences);
  const [connection, setConnection] = useState<SteamConnection>();
  const [account, setAccount] = useState("");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  useEffect(() => setDraft(preferences), [preferences]);
  useEffect(() => {
    let current = true;
    void achievements.connection().then(value => {
      if (!current) return;
      setConnection(value);
      setAccount(value.config.account);
    }).catch(e => current && setError(String(e)));
    return () => { current = false; };
  }, []);
  async function link(type: "check" | "connect" | "disconnect") {
    setBusy(true);
    setStatus(""); setError("");
    try {
      const status = await achievements.connect(type === "disconnect" ? { type } : { type, account, key });
      const updated = await achievements.connection();
      setConnection(updated);
      if (type !== "check") setKey("");
      setStatus(status ? status.name + (status.public ? " · открытый профиль" : " · закрытый профиль. Steam может скрывать игровой прогресс.") : "Steam отключён. Локальные данные сохранены.");
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }
  return <section className="settings-panel ach-settings">
    <h2>Достижения</h2>
    <form onSubmit={e => {
      e.preventDefault(); setError(""); setStatus("");
      void achievements.preferences(draft).then(() => setStatus("Настройки сохранены.")).catch(e => setError(String(e)));
    }}>
      <div className="ach-settings-grid">
        {toggles.map(([field, label]) => <label key={field}><input type="checkbox" checked={draft[field]} onChange={e => setDraft({ ...draft, [field]: e.target.checked })} /> {label}</label>)}
        {numbers.map(([field, label, min, max]) => <label key={field}>{label} <input type="number" required min={min} max={max} value={Number.isNaN(draft[field]) ? "" : draft[field]} onChange={e => setDraft({ ...draft, [field]: e.target.valueAsNumber })} /></label>)}
        <label>Положение <select value={draft.toastPosition} onChange={e => setDraft({ ...draft, toastPosition: e.target.value })}>
          <option value="bottomRight">Справа снизу</option><option value="bottomLeft">Слева снизу</option>
          <option value="topRight">Справа сверху</option><option value="topLeft">Слева сверху</option>
        </select></label>
        <label>Минимальная редкость <select value={draft.minimumRarity} onChange={e => setDraft({ ...draft, minimumRarity: Number(e.target.value) })}>
          <option value={0}>Любая</option>{rarityLabels.slice(1).map((label, i) => <option value={i + 1} key={label}>{label}</option>)}
        </select></label>
      </div>
      <button className="secondary" type="submit">Сохранить настройки достижений</button>
    </form>
    <h3>Подключение Steam</h3>
    <p>{connection?.config.enabled && connection.hasKey ? "Steam подключён." : "Укажите SteamID64 и личный ключ Steam Web API."}</p>
    <div className="ach-settings-grid">
      <label>SteamID64 <input value={account} onChange={e => setAccount(e.target.value)} inputMode="numeric" maxLength={17} /></label>
      {Boolean(connection?.localAccounts.length) && <label>Аккаунт на этом ПК <select value={account} onChange={e => setAccount(e.target.value)}>
        <option value="">Выберите аккаунт</option>{connection?.localAccounts.map(a => <option key={a.id} value={a.id}>{a.name || a.id}</option>)}
      </select></label>}
      <label>Ключ Steam Web API <input type="password" maxLength={32} autoComplete="off" value={key} placeholder={connection?.hasKey ? "Ключ сохранён в Windows" : ""} onChange={e => setKey(e.target.value)} /></label>
    </div>
    <div className="ach-actions">
      <button className="secondary" disabled={busy} onClick={() => void link("check")}>Проверить</button>
      <button className="secondary" disabled={busy} onClick={() => void link("connect")}>Подключить</button>
      {connection?.config.enabled && <button className="secondary" disabled={busy} onClick={() => void link("disconnect")}>Отключить</button>}
    </div>
    {error && <p role="alert" className="ach-error">{error}</p>}
    {status && <p role="status">{status}</p>}
  </section>;
}
