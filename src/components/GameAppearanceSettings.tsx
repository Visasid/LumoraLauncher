import { useState } from "react";
import { Film, ImagePlus, RotateCcw, SlidersHorizontal } from "lucide-react";
import { saveAppearance, selectBackgroundVideo } from "../lib/appearance";
import type { Appearance, GameAppearance } from "../lib/appearance";

const fields = [
  ["parallax", "Параллакс", 0, 100, 25, "%"],
  ["zoom", "Масштаб фона", 100, 150, 100, "%"],
  ["backgroundX", "Положение фона по горизонтали", 0, 100, 65, "%"],
  ["backgroundY", "Положение фона по вертикали", 0, 100, 46, "%"],
  ["darkness", "Затемнение фона", 0, 65, 0, "%"],
  ["logoSize", "Размер логотипа", 60, 140, 100, "%"],
] as const;

export function GameAppearanceSettings({ id, value, defaultParallax, update }: {
  id: string;
  value?: GameAppearance;
  defaultParallax: number;
  update: (value: GameAppearance) => void;
}) {
  const [draft, setDraft] = useState<Appearance>(value?.options ?? {});
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");

  async function run(action: () => Promise<GameAppearance | null>, message: string) {
    setPending(true);
    setError("");
    setStatus("");
    try {
      const result = await action();
      if (result) {
        update(result);
        setStatus(message);
      }
    } catch (error) {
      setError(String(error));
    } finally {
      setPending(false);
    }
  }

  return <details className="game-appearance-settings">
    <summary><SlidersHorizontal size={16} /> Оформление главного экрана</summary>
    <form onSubmit={event => {
      event.preventDefault();
      void run(() => saveAppearance(id, draft), "Оформление сохранено.");
    }}>
      <label className="setting">
        <span>Акцентный цвет</span>
        <span className="inline">
          <input type="checkbox" className="switch" aria-label="Свой акцентный цвет"
            checked={Boolean(draft.accent)} onChange={event => setDraft({ ...draft, accent: event.target.checked ? "#c4b5fd" : null })} />
          <input type="color" aria-label="Выбор акцентного цвета" value={draft.accent ?? "#c4b5fd"}
            disabled={!draft.accent} onChange={event => setDraft({ ...draft, accent: event.target.value })} />
        </span>
      </label>
      {fields.map(([field, label, min, max, initial, unit]) =>
        <label className="setting" key={field}>
          <span>{label}</span>
          <span className="inline">
            <input type="range" min={min} max={max} value={draft[field] ?? (field === "parallax" ? defaultParallax : initial)}
              onChange={event => setDraft({ ...draft, [field]: event.target.valueAsNumber })} />
            <span className="setting-value" aria-hidden="true">{draft[field] == null && field === "parallax" ? "Авто" : (draft[field] ?? initial) + unit}</span>
          </span>
        </label>)}
      <label className="setting">
        <span>Логотип по центру блока</span>
        <input type="checkbox" className="switch" checked={draft.centerLogo ?? false}
          onChange={event => setDraft({ ...draft, centerLogo: event.target.checked })} />
      </label>
      <label className="setting">
        <span>Живой фон</span>
        <select value={draft.liveBackground == null ? "" : String(draft.liveBackground)}
          onChange={event => setDraft({ ...draft, liveBackground: event.target.value ? event.target.value === "true" : null })}>
          <option value="">Как в общих настройках</option>
          <option value="true">Включён</option>
          <option value="false">Выключен</option>
        </select>
      </label>
      <div className="art-actions">
        <button type="submit" className="primary" disabled={pending}>Сохранить оформление</button>
        <button type="button" className="secondary" disabled={pending} onClick={() => setDraft({})}><RotateCcw /> Сбросить параметры</button>
      </div>
    </form>
    <div className="art-actions">
      <button className="secondary" type="button" disabled={pending} onClick={() =>
        void run(() => selectBackgroundVideo(id, false), "Видео выбрано.")}>
        <Film /> {value?.video ? "Заменить видео" : "Выбрать видео MP4 или WebM"}
      </button>
      {value?.video && <button className="secondary" type="button" disabled={pending} onClick={() =>
        void run(() => selectBackgroundVideo(id, true), "Видеофон отключён.")}>Убрать видео</button>}
      {!value?.video && <small><ImagePlus aria-hidden="true" /> Для анимированного фона выберите GIF или WebP во вкладке «Фон».</small>}
    </div>
    {status && <p className="art-status" role="status">{status}</p>}
    {error && <p className="editor-error" role="alert">{error}</p>}
  </details>;
}
