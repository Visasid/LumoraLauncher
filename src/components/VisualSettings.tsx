import { useRef, useState } from "react";
import { Check, ChevronDown, GalleryHorizontal, ImagePlus, Library, Rocket, Swords, Zap } from "lucide-react";
import type { CardDisplay, VisualPreferences } from "../lib/visual";
import { saveWallpaper, visualDefaults } from "../lib/visual";
import { resetIfChanged, SettingRange, SettingSelect, SettingSwitch } from "./SettingControls";

const backgrounds = [["animated", "Анимированный Lumora"], ["static", "Статичный Lumora"],
  ["solid", "Однотонный"], ["custom", "Пользовательское изображение"]] as const;
const fonts = [["classic", "Georgia"], ["manrope", "Manrope"], ["golos", "Golos Text"]] as const;
const titles = [["overlay", "Поверх обложки"], ["below", "Под обложкой"],
  ["focus", "При наведении или выборе"], ["hidden", "Скрыты"]] as const;
const details = [
  ["genre", "Жанр"], ["source", "Источник установки"], ["favorite", "Избранное"],
  ["time", "Игровое время"], ["progress", "Прогресс достижений"], ["completed", "Рамка завершения"],
] as const;

export function VisualSettings({ value, change, image, setImage }: {
  value: VisualPreferences; change: (value: VisualPreferences) => void; image?: string; setImage: (url: string) => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const field = <K extends keyof VisualPreferences>(key: K) => {
    const update = (next: VisualPreferences[K]) => change({ ...value, [key]: next });
    return { value: value[key], change: update, reset: resetIfChanged(value[key], visualDefaults[key], update) };
  };
  async function pick(file: File) {
    setBusy(true);
    setError("");
    try {
      setImage(await saveWallpaper(file));
    } catch (problem) { setError(String(problem)); }
    finally { setBusy(false); }
  }
  return <>
    <h3>Фон разделов</h3>
    <SettingSelect label="Фон Lumora" options={backgrounds.filter(([key]) => key !== "custom" || image)}
      {...field("background")} value={value.background === "custom" && !image ? "static" : value.background} />
    <button type="button" className="secondary" disabled={busy} onClick={() => picker.current?.click()}>
      <ImagePlus /> Выбрать изображение фона
    </button>
    <input ref={picker} type="file" hidden accept="image/png,image/jpeg,image/webp,image/gif,image/avif" onChange={event => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (file) void pick(file);
    }} />
    {error && <p className="editor-error" role="alert">{error}</p>}
    {value.background === "custom" && image && <img className="visual-image-preview" src={image} alt="Предпросмотр пользовательского фона" />}
    <h3>Типографика</h3>
    <SettingSelect label="Шрифт заголовков разделов" options={fonts} {...field("headings")} />
    <div className="font-previews" aria-label="Сравнение шрифтов">
      {fonts.map(([key, title]) => <button type="button" key={key} data-heading-font={key}
        aria-pressed={value.headings===key} onClick={()=>field("headings").change(key)}>
        <span>{title}{value.headings===key && <Check/>}</span><strong>Библиотека игр</strong>
      </button>)}
    </div>
    <h3>Отображение игр</h3>
    {(["library", "home"] as const).map(section => {
      const card = value[section];
      function set<K extends keyof CardDisplay>(key: K, next: CardDisplay[K]) {
        change({ ...value, [section]: { ...card, [key]: next } });
      }
      const home = section === "home";
      const format = home ? value.carousel : "poster";
      return <details className="card-settings" key={section}>
        <summary>
          {home ? <GalleryHorizontal/> : <Library/>}
          <span><strong>{home ? "Карусель на главной" : "Карточки библиотеки"}</strong>
            <small>{home ? "Вид и размер карточек · "+value.carouselScale+"%" : "Названия, жанры и прогресс игр"}</small>
          </span>
          <span aria-hidden="true" className="card-samples" data-format={format}
            style={{"--sample-scale":home ? value.carouselScale/100 : 1} as React.CSSProperties}>
            {format==="icon" ? <><Swords/><Zap/><Rocket/></> :
              ["rpg","cyber","space"].map(name=><img key={name} alt="" src={"/art/"+name+"-cover.webp"}/>)}
          </span>
          <ChevronDown/>
        </summary>
        {section === "home" && <SettingSelect label="Вид игр на главной" {...field("carousel")}
          options={[["wide", "Горизонтальные баннеры"], ["poster", "Вертикальные баннеры"], ["icon", "Квадратные иконки"]]} />}
        {home && <SettingRange label="Размер карточек на главной" min={75} max={140} step={5} {...field("carouselScale")} />}
        <SettingSelect label="Названия игр" options={titles} value={card.titles} change={next => set("titles", next)}
          reset={resetIfChanged(card.titles, visualDefaults[section].titles, next => set("titles", next))} />
        {details.map(([key, label]) => <SettingSwitch key={key} label={label} value={card[key]} change={next => set(key, next)}
          reset={resetIfChanged(card[key], visualDefaults[section][key], next => set(key, next))} />)}
      </details>;
    })}
  </>;
}
