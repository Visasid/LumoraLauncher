import { useState } from "react";
import { KeyRound } from "lucide-react";
import { artClean, artSetKey, artTestKey } from "../lib/artwork";
import type { Settings } from "../lib/platform";

export function ArtworkSettings({
  hasKey,
  changeKey,
  coverMotion,
  changeMotion,
}: {
  hasKey: boolean;
  changeKey: (v: boolean) => void;
  coverMotion: Settings["coverMotion"];
  changeMotion: (value: Settings["coverMotion"]) => void;
}) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  async function change(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await action();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="settings-panel backup-panel art-settings">
      <h2>
        <KeyRound /> SteamGridDB и обложки
      </h2>
      <p>
        {hasKey
          ? "Ключ сохранён в диспетчере учётных данных Windows."
          : "Ключ API можно получить в настройках профиля на steamgriddb.com."}
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void change(async () => {
            await artSetKey(key);
            setKey("");
            changeKey(true);
            setMessage("Ключ сохранён.");
          });
        }}
      >
        <label>
          Ключ API SteamGridDB
          <input
            type="password"
            autoComplete="off"
            maxLength={128}
            required
            value={key}
            onChange={(e) => setKey(e.target.value)}
          />
        </label>
        <div className="art-actions">
          <button
            className="primary"
            type="submit"
            disabled={busy || !key.trim()}
          >
            Сохранить ключ
          </button>
          <button
            type="button"
            className="secondary"
            disabled={busy || !hasKey}
            onClick={() =>
              void change(async () => {
                await artTestKey();
                setMessage("SteamGridDB принял ключ.");
              })
            }
          >
            Проверить ключ
          </button>
          {hasKey && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() =>
                void change(async () => {
                  await artSetKey(null);
                  setKey("");
                  changeKey(false);
                  setMessage("Ключ удалён.");
                })
              }
            >
              Удалить ключ
            </button>
          )}
        </div>
      </form>
      <label className="setting">
        <span>Анимация обложек</span>
        <select
          aria-label="Анимация обложек"
          value={coverMotion}
          onChange={(e) =>
            changeMotion(e.target.value as Settings["coverMotion"])
          }
        >
          <option value="off">Выключено</option>
          <option value="selected">Только выбранная игра</option>
          <option value="visible">Все видимые игры</option>
        </select>
      </label>
      <button
        className="secondary"
        disabled={busy}
        onClick={() =>
          void change(async () =>
            setMessage("Удалено файлов без привязки: " + (await artClean())),
          )
        }
      >
        Очистить неиспользуемый кеш
      </button>
      {message && (
        <p className="art-status" role="status">
          {message}
        </p>
      )}
      {error && (
        <p className="editor-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
