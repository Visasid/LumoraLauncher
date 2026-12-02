import { Trophy } from "lucide-react";
import { useEffect, useState } from "react";
import { achievements, rarityLabels } from "../lib/achievements";
import type { Preferences, SteamConnection } from "../lib/achievements";

const displayOptions = [
  ["enabled", "Система достижений"],
  ["rarity", "Показывать редкость"],
  ["spoilers", "Защита от спойлеров"],
  ["rareEffects", "Эффекты редких достижений"],
  ["frames", "Рамки завершённых игр"],
  ["cardProgress", "Прогресс на карточках"],
  ["hideEmpty", "Скрывать пустые виджеты"],
] as const;
const syncOptions = [
  ["automatic", "Автоматическая синхронизация"],
  ["retryOffline", "Повторять синхронизацию после сбоя"],
] as const;
const notificationOptions = [
  ["notifications", "Уведомления"],
  ["sound", "Звук уведомлений"],
  ["muteWhenPlaying", "Без уведомлений во время игры"],
  ["systemWhenHidden", "Системные уведомления при свёрнутом окне"],
] as const;
const intervals = [
  ["sessionMinutes", "Обновление во время игры, мин", 2, 120],
  ["cacheHours", "Обновление при выборе, ч", 1, 168],
  ["rarityDays", "Обновление редкости, дн", 1, 30],
] as const;
type SwitchOption =
  | (typeof displayOptions)[number]
  | (typeof syncOptions)[number]
  | (typeof notificationOptions)[number];
type NumberOption = readonly [
  field: "sessionMinutes" | "cacheHours" | "rarityDays" | "toastSeconds",
  label: string,
  min: number,
  max: number,
];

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
    setStatus("");
    setError("");
    try {
      const status = await achievements.connect(type === "disconnect" ? { type } : { type, account, key });
      const updated = await achievements.connection();
      setConnection(updated);
      if (type !== "check") setKey("");
      setStatus(status ? status.name + (status.public ? " · открытый профиль" : " · закрытый профиль. Steam может скрывать игровой прогресс.") : "Steam отключён. Локальные данные сохранены.");
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  const switchRow = ([field, label]: SwitchOption) => (
    <label className="setting" key={field}>
      <span>{label}</span>
      <input
        className="switch"
        type="checkbox"
        checked={draft[field]}
        onChange={e => setDraft({ ...draft, [field]: e.target.checked })}
      />
    </label>
  );
  const numberRow = ([field, label, min, max]: NumberOption) => (
    <label className="setting" key={field}>
      <span>{label}</span>
      <input
        type="number"
        required
        min={min}
        max={max}
        value={Number.isNaN(draft[field]) ? "" : draft[field]}
        onChange={e => setDraft({ ...draft, [field]: e.target.valueAsNumber })}
      />
    </label>
  );

  return (
    <section className="settings-panel" aria-labelledby="achievement-settings-title">
      <h2 id="achievement-settings-title"><Trophy /> Достижения</h2>
      <form onSubmit={e => {
        e.preventDefault();
        setError("");
        setStatus("");
        void achievements.preferences(draft)
          .then(() => setStatus("Настройки сохранены."))
          .catch(e => setError(String(e)));
      }}>
        {displayOptions.map(switchRow)}

        <h3>Синхронизация</h3>
        {syncOptions.map(switchRow)}
        {intervals.map(numberRow)}

        <h3>Уведомления</h3>
        {notificationOptions.map(switchRow)}
        {numberRow(["toastSeconds", "Длительность уведомления, с", 3, 15])}
        <label className="setting">
          <span>Громкость уведомлений</span>
          <span className="inline">
            <input
              type="range"
              min={0}
              max={100}
              value={draft.volume}
              onChange={e => setDraft({ ...draft, volume: e.target.valueAsNumber })}
            />
            <span className="setting-value" aria-hidden="true">{draft.volume}%</span>
          </span>
        </label>
        <label className="setting">
          <span>Положение уведомлений</span>
          <select value={draft.toastPosition} onChange={e => setDraft({ ...draft, toastPosition: e.target.value })}>
            <option value="bottomRight">Справа снизу</option>
            <option value="bottomLeft">Слева снизу</option>
            <option value="topRight">Справа сверху</option>
            <option value="topLeft">Слева сверху</option>
          </select>
        </label>
        <label className="setting">
          <span>Минимальная редкость</span>
          <select value={draft.minimumRarity} onChange={e => setDraft({ ...draft, minimumRarity: Number(e.target.value) })}>
            <option value={0}>Любая</option>
            {rarityLabels.slice(1).map((label, i) => <option value={i + 1} key={label}>{label}</option>)}
          </select>
        </label>
        <div className="settings-actions">
          <button className="secondary" type="submit">Сохранить настройки достижений</button>
        </div>
      </form>

      <h3>Подключение Steam</h3>
      <p className="settings-hint">{connection?.config.enabled && connection.hasKey
        ? "Steam подключён."
        : "Укажите SteamID64 и личный ключ Steam Web API."}</p>
      {Boolean(connection?.localAccounts.length) && (
        <label className="setting">
          <span>Аккаунт на этом ПК</span>
          <select
            className="settings-credential"
            value={connection?.localAccounts.some(a => a.id === account) ? account : ""}
            onChange={e => setAccount(e.target.value)}
          >
            <option value="">Выберите аккаунт</option>
            {connection?.localAccounts.map(a => <option key={a.id} value={a.id}>{a.name || a.id}</option>)}
          </select>
        </label>
      )}
      <label className="setting">
        <span>SteamID64</span>
        <input
          className="settings-credential"
          type="text"
          inputMode="numeric"
          maxLength={17}
          value={account}
          onChange={e => setAccount(e.target.value)}
        />
      </label>
      <label className="setting">
        <span>Ключ Steam Web API</span>
        <input
          className="settings-credential"
          type="password"
          maxLength={32}
          autoComplete="off"
          value={key}
          placeholder={connection?.hasKey ? "Ключ сохранён в Windows" : ""}
          onChange={e => setKey(e.target.value)}
        />
      </label>
      <div className="settings-actions">
        <button className="secondary" disabled={busy} onClick={() => void link("check")}>Проверить</button>
        <button className="secondary" disabled={busy} onClick={() => void link("connect")}>Подключить</button>
        {connection?.config.enabled && (
          <button className="secondary" disabled={busy} onClick={() => void link("disconnect")}>Отключить</button>
        )}
      </div>
      {error && <p role="alert" className="editor-error">{error}</p>}
      {status && <p role="status" className="art-status">{status}</p>}
    </section>
  );
}
