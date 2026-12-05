import { useState } from "react";
import { ArrowLeft, Check, Delete, Gamepad2, Globe2 } from "lucide-react";
import { EditorDialog } from "./LibraryEditor";
import type { PadCommand, PadStyle } from "../lib/gamepad";

export type PadEdit = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

const letters = {
  ru: ["йцукенгшщзх", "фывапролджэ", "ячсмитьбюъё"],
  en: ["qwertyuiop", "asdfghjkl", "zxcvbnm"],
};
const extras = ["1234567890", "-_./:@+?&=%", "\\,'\"()#[]!"];

export function GamepadEditor({ target, close, commit }: {
  target: PadEdit;
  close: () => void;
  commit: (value: string) => void;
}) {
  const label = target.getAttribute("aria-label") || target.labels?.[0]?.querySelector("span")?.textContent ||
    target.getAttribute("placeholder") || (target instanceof HTMLSelectElement ? "Выбор значения" : "Ввод текста");
  const [value, setValue] = useState(target.value);
  const [language, setLanguage] = useState<"ru" | "en" | "symbols">(() =>
    target instanceof HTMLInputElement && ["url", "email", "password"].includes(target.type) ? "en" : "ru");
  const [upper, setUpper] = useState(false);
  if (target instanceof HTMLSelectElement) {
    return <EditorDialog name={label} className="pad-picker" close={close}>
      <div className="pad-options">
        {Array.from(target.options).map((option, index) => (
          <button key={index} className="secondary" aria-pressed={target.selectedIndex === index}
            data-pad-initial={target.selectedIndex === index ? "" : undefined}
            disabled={option.disabled || option.parentElement instanceof HTMLOptGroupElement && option.parentElement.disabled}
            onClick={() => commit(option.value)}>
            <span>{option.label}</span>{target.selectedIndex === index && <Check />}
          </button>
        ))}
      </div>
    </EditorDialog>;
  }
  const maximum = target.maxLength > 0 ? target.maxLength : 4096;
  const numeric = target instanceof HTMLInputElement && target.type === "number";
  const keys = numeric ? [extras[0], ".,+-"] : language === "symbols" ? extras : letters[language];
  const append = (next: string) => setValue(previous => (previous + next).slice(0, maximum));
  return <EditorDialog name={label} className="pad-keyboard" close={close}>
    <form onSubmit={event => { event.preventDefault(); commit(value); }}>
      <input className="pad-draft" data-pad-keyboard-draft aria-label="Ввод с экранной клавиатуры"
        type={target instanceof HTMLInputElement && target.type === "password" ? "password" : "text"}
        autoComplete="off" value={value} maxLength={maximum} onChange={event => setValue(event.target.value)} />
      <div className="pad-keys" aria-label="Экранная клавиатура">
        {keys.map((row, index) => <div className="pad-key-row" key={index}>
          {[...row].map((letter, column) => {
            const glyph = upper ? letter.toUpperCase() : letter;
            return <button type="button" className="secondary"
              data-pad-initial={index === 0 && column === 0 ? "" : undefined}
              key={letter} onClick={() => append(glyph)}>{glyph}</button>;
          })}
        </div>)}
        <div className="pad-key-row pad-key-actions">
          {!numeric && <>
            <button type="button" className="secondary" aria-label="Сменить раскладку" onClick={() =>
              setLanguage(current => current === "ru" ? "en" : current === "en" ? "symbols" : "ru")}><Globe2 />
              {language === "ru" ? "РУ" : language === "en" ? "EN" : "123"}</button>
            {language !== "symbols" && <button type="button" className="secondary" aria-pressed={upper}
              onClick={() => setUpper(!upper)}>Регистр</button>}
            <button type="button" className="secondary pad-space" onClick={() => append(" ")}>Пробел</button>
          </>}
          <button type="button" className="secondary" aria-label="Стереть символ"
            onClick={() => setValue(previous => [...previous].slice(0, -1).join(""))}><Delete /></button>
          <button type="button" className="secondary" onClick={() => setValue("")}>Очистить</button>
          <button className="primary" data-pad-accept type="submit"><Check /> Готово</button>
        </div>
      </div>
    </form>
  </EditorDialog>;
}

const glyphs = {
  xbox: { accept: "A", back: "B", actions: "X", search: "Y", previous: "LB", next: "RB", mode: "☰" },
  playstation: { accept: "✕", back: "○", actions: "□", search: "△", previous: "L1", next: "R1", mode: "≡" },
};

export function GamepadHints({ style, scoped, gameActions, waiting, settings, exit }: {
  style?: PadStyle; scoped: boolean; gameActions: boolean; waiting: boolean; settings?: boolean; exit: () => void;
}) {
  const symbols = glyphs[style ?? "xbox"];
  const hint = (command: keyof typeof symbols, text: string) =>
    <span><kbd>{symbols[command]}</kbd>{text}</span>;
  return <footer className="pad-hints" data-pad-skip data-pad-style={style ?? "xbox"} aria-label="Управление геймпадом">
    <div>
      {!waiting && <><span className="pad-accept-select"><kbd>{symbols.accept}</kbd>Выбрать</span>
        <span className="pad-accept-play"><kbd>{symbols.accept}</kbd>Играть</span></>}
      {!scoped && gameActions && hint("actions", "Действия с игрой")}
      {!scoped && !waiting && hint("search", settings ? "Поиск настроек" : "Поиск игр")}
    </div>
    <div>
      {!scoped && !waiting && <span><kbd>{symbols.previous}</kbd><kbd>{symbols.next}</kbd>Разделы</span>}
      {hint("back", waiting ? "Отменить ожидание" : "Назад")}
      {!scoped && !waiting && <button onClick={exit} title="Выйти из режима геймпада"><kbd>{symbols.mode}</kbd><ArrowLeft /> Рабочий стол</button>}
      {!style && !scoped && <span className="pad-device" title="Нажмите кнопку на подключённом контроллере"><Gamepad2 /> Ожидание геймпада</span>}
    </div>
  </footer>;
}

export const keyboardCommands: Readonly<Record<string, PadCommand | undefined>> = {
  ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down",
  Enter: "accept", Escape: "back", PageUp: "previous", PageDown: "next",
};
