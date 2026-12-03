import { useState } from "react";
import type { CSSProperties } from "react";
import { Film, ImagePlus, RotateCcw, SlidersHorizontal } from "lucide-react";
import { paletteKey, saveAppearance, selectBackgroundVideo, usePalette } from "../lib/appearance";
import type { Appearance, GameAppearance } from "../lib/appearance";
import type { GameArtwork } from "../lib/artwork";
import { artUrl, videoUrl } from "../lib/artwork";
import type { Game, Settings } from "../lib/platform";
import { GameBackdrop } from "./GameBackdrop";
import type { Startup } from "../lib/platform";

const fields = [
  ["parallax", "Параллакс", 0, 100, 25, "%"],
  ["zoom", "Масштаб фона", 100, 150, 100, "%"],
  ["backgroundX", "Положение фона по горизонтали", 0, 100, 65, "%"],
  ["backgroundY", "Положение фона по вертикали", 0, 100, 46, "%"],
  ["darkness", "Затемнение фона", 0, 65, 0, "%"],
  ["logoSize", "Размер логотипа", 60, 140, 100, "%"],
] as const;

export function GameAppearanceSettings({ game, media, value, settings, foreground, reduced, update }: {
  game: Game;
  media?: GameArtwork["assets"];
  value?: GameAppearance;
  settings: Settings;
  foreground: boolean;
  reduced: boolean;
  update: (value: GameAppearance) => void;
}) {
  const [draft, setDraft] = useState<Appearance>(value?.options ?? {});
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [open, setOpen] = useState(false);
  const [failedLogo, setFailedLogo] = useState("");
  const autoAccent = usePalette(game.id, paletteKey(media), open && settings.adaptiveColors && !draft.accent);
  const previewAccent = draft.accent ?? (settings.adaptiveColors ? autoAccent ?? game.accent : "#c4b5fd");
  const logo = artUrl(media?.logo?.file);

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

  return <details className="game-appearance-settings" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><SlidersHorizontal size={16} /> Оформление главного экрана</summary>
    {open && <figure className="appearance-preview" aria-label="Предпросмотр оформления"
      data-centered={draft.centerLogo ?? false} style={{ "--accent": previewAccent } as CSSProperties}>
      <GameBackdrop hero={artUrl(media?.hero?.file) ?? game.hero} fallback={game.hero}
        animation={artUrl(media?.hero?.animation)} video={videoUrl(value?.video)}
        active={open} smooth={false} foreground={foreground}
        live={!reduced && (draft.liveBackground ?? settings.liveBackgrounds)}
        parallax={reduced ? 0 : draft.parallax ?? settings.parallax} parallaxDistance={4} options={draft} />
      <figcaption className="appearance-preview-title" style={{ scale: (draft.logoSize ?? 100) / 100 }}>
        {logo && logo !== failedLogo ? <img src={logo} alt={game.title} onError={() => setFailedLogo(logo)} /> : game.title}
      </figcaption>
    </figure>}
    <form onSubmit={event => {
      event.preventDefault();
      void run(() => saveAppearance(game.id, draft), "Оформление сохранено.");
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
            <input type="range" min={min} max={max} value={draft[field] ?? (field === "parallax" ? settings.parallax : initial)}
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
      <label className="setting">
        <span>Анимация запуска этой игры</span>
        <select value={draft.launchMode ?? ""} onChange={event =>
          setDraft({ ...draft, launchMode: (event.target.value || null) as Startup | null })}>
          <option value="">Как в общих настройках</option>
          <option value="full">Полная</option>
          <option value="fast">Ускоренная</option>
          <option value="off">Без анимации</option>
        </select>
      </label>
      <div className="art-actions">
        <button type="submit" className="primary" disabled={pending}>Сохранить оформление</button>
        <button type="button" className="secondary" disabled={pending} onClick={() => setDraft({})}><RotateCcw /> Сбросить параметры</button>
      </div>
    </form>
    <div className="art-actions">
      <button className="secondary" type="button" disabled={pending} onClick={() =>
        void run(() => selectBackgroundVideo(game.id, false), "Видео выбрано.")}>
        <Film /> {value?.video ? "Заменить видео" : "Выбрать видео MP4 или WebM"}
      </button>
      {value?.video && <button className="secondary" type="button" disabled={pending} onClick={() =>
        void run(() => selectBackgroundVideo(game.id, true), "Видеофон отключён.")}>Убрать видео</button>}
      {!value?.video && <small><ImagePlus aria-hidden="true" /> Для анимированного фона выберите GIF или WebP во вкладке «Фон».</small>}
    </div>
    {status && <p className="art-status" role="status">{status}</p>}
    {error && <p className="editor-error" role="alert">{error}</p>}
  </details>;
}
