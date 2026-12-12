import { ExternalLink, Trophy } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { achievements, rarityLabels } from "../lib/achievements";
import type { Preferences, SteamConnection } from "../lib/achievements";
import { resetIfChanged, SettingField, SettingRange, SettingSelect, SettingSwitch } from "./SettingControls";
import { AchievementToast } from "./AchievementWidgets";
import { useSettingsSectionActive } from "./SettingsView";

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

export function AchievementSettings({ preferences, standard }: { preferences: Preferences; standard?: Preferences }) {
  const [draft, setDraft] = useState(preferences);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [preview, setPreview] = useState(false);
  const lastSaved = useRef(preferences);
  const active = useSettingsSectionActive();
  const dismiss = useCallback(() => setPreview(false), []);
  useEffect(() => {
    if (JSON.stringify(lastSaved.current) === JSON.stringify(preferences)) return;
    lastSaved.current = preferences;
    setDraft(preferences);
  }, [preferences]);
  useEffect(() => { if (!active) dismiss(); }, [active, dismiss]);
  function field<K extends keyof Preferences>(key: K) {
    const change = (value: Preferences[K]) => setDraft(current => ({ ...current, [key]: value }));
    return { value: draft[key], change, reset: standard && resetIfChanged(draft[key], standard[key], change) };
  }
  const switchRow = ([key, label]: SwitchOption) => <SettingSwitch key={key} label={label} {...field(key)} />;
  const numberRow = ([key, label, min, max]: NumberOption) => {
    const control = field(key);
    return <SettingField key={key} label={label} reset={control.reset}>{id =>
      <input id={id} type="number" required min={min} max={max}
        value={Number.isNaN(control.value) ? "" : control.value}
        onChange={e => control.change(e.target.valueAsNumber)} />
    }</SettingField>;
  };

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
        <SettingRange label="Громкость уведомлений" {...field("volume")} />
        <SettingSelect label="Положение уведомлений" {...field("toastPosition")} options={[
          ["bottomRight", "Справа снизу"], ["bottomLeft", "Слева снизу"],
          ["topRight", "Справа сверху"], ["topLeft", "Слева сверху"],
        ]} />
        <SettingSelect label="Минимальная редкость" {...field("minimumRarity")}
          options={[[0, "Любая"], ...rarityLabels.slice(1).map((label, i) => [i + 1, label] as const)]} />
        <button className="secondary" type="button" onClick={() => setPreview(true)}>Предпросмотр уведомления</button>
        <div className="settings-actions">
          <button className="secondary" type="submit">Сохранить настройки достижений</button>
        </div>
      </form>

      {error && <p role="alert" className="editor-error">{error}</p>}
      {status && <p role="status" className="art-status">{status}</p>}
      {preview && <AchievementToast awards={sampleAward} preferences={{ ...draft, toastSeconds: draft.toastSeconds || 6 }}
        glass glassStyle={{}} foreground preview dismiss={dismiss} />}
    </section>
  );
}

const sampleAward = [{ id: 0, gameId: "", gameTitle: "Lumora", title: "Первое достижение",
  description: "Предпросмотр уведомления", rarity: 8, completed: false }];

export function SteamSettings() {
  const [connection, setConnection] = useState<SteamConnection>();
  const [account, setAccount] = useState("");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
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


  return (
    <section className="settings-panel">
      <h2><Trophy /> Подключение Steam</h2>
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
        <button type="button" className="secondary" onClick={() => {
          setError("");
          void achievements.openKeyPage().catch(e => setError(String(e)));
        }}><ExternalLink /> Получить ключ Steam Web API</button>
        {connection?.config.enabled && (
          <button className="secondary" disabled={busy} onClick={() => void link("disconnect")}>Отключить</button>
        )}
      </div>
      {error && <p role="alert" className="editor-error">{error}</p>}
      {status && <p role="status" className="art-status">{status}</p>}
    </section>
  );
}
