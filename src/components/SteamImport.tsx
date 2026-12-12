import { useEffect, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Download, FolderOpen, Gamepad2, RefreshCw, Search } from "lucide-react";
import { pickPath } from "../lib/platform";
import type { Snapshot, SteamInstall } from "../lib/platform";
import type { ArtworkIndex } from "../lib/artwork";
import { EditorDialog } from "./LibraryEditor";
import { SettingSwitch } from "./SettingControls";

type Preferences = { path: string; detect: boolean; startup: boolean; hidePrograms: boolean;
  hideSystem: boolean; art: boolean; achievements: boolean; refresh: boolean };
type Row = SteamInstall & { added: boolean; matches: Record<string, string>; icon?: string };
type Report = { rows: Row[]; online: number; unavailable: number; invalid: number;
  links: Record<string, SteamInstall>; new: number[] };
const types: Record<string,string> = { game: "Игра", unknown: "Тип неизвестен", software: "Программа",
  system: "Компонент", tool: "Инструмент", demo: "Демоверсия", test: "Тестовая версия",
  sdk: "SDK", dlc: "Дополнение", music: "Саундтрек" };
export const statuses: Record<string,string> = { installed: "Установлена", missing: "Не установлена",
  invalid: "Ошибка манифеста", partial: "Установка не завершена", offline: "Диск недоступен" };
const preferences = (value?: Preferences) => invoke<Preferences>("import_preferences", { value });
const scan = (startup: boolean) => invoke<Report>("scan_steam", { startup });
type Update = Dispatch<SetStateAction<Snapshot>>;
function updateLinks(update: Update, report: Report) {
  update(data => ({ ...data, library: { ...data.library, steam: report.links } }));
}

export function useSteamImport(enabled: boolean, update: Update) {
  const [open, setOpen] = useState(false);
  const [ids, setIds] = useState<number[]>([]);
  const [progress, setProgress] = useState("");
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    let timer: number | undefined;
    void preferences().then(async p => {
      if (!live || !p?.startup) return;
      const report = await scan(true);
      if (live && report) {
        updateLinks(update, report);
        setIds(report.new);
      }
    }).catch(() => {});
    const progressListener = listen<[number,number]>("import-progress", ({payload: [done,total]}) => {
      setProgress(done === total ? "" : "Обновление данных Steam · " + done + " / " + total);
    });
    const listener = listen("import-art", () => {
      if (timer !== undefined) return;
      timer = window.setTimeout(() => {
        timer = undefined;
        void invoke<ArtworkIndex>("import_artwork").then(artwork => {
          if (live && artwork) update(data => ({ ...data, artwork }));
        }).catch(() => {});
      }, 350);
    });
    return () => {
      live = false;
      window.clearTimeout(timer);
      void listener.then(stop => stop()).catch(() => {});
      void progressListener.then(stop => stop()).catch(() => {});
    };
  }, [enabled, update]);
  return { open, progress, show() { setIds([]); setOpen(true); }, close() { setOpen(false); }, ids,
    later() { setIds([]); }, async ignore() { await invoke("ignore_steam", { ids }); setIds([]); } };
}

const switches = [
  ["detect", "Автоматически находить Steam"],
  ["startup", "Проверять новые игры при запуске Lumora"],
  ["hidePrograms", "Скрывать программы и дополнительные материалы"],
  ["hideSystem", "Скрывать системные компоненты"],
  ["refresh", "Обновлять сведения об установках при сканировании"],
  ["art", "Загружать недостающее оформление из SteamGridDB"],
  ["achievements", "Синхронизировать достижения после импорта"],
] as const;
export function SteamImportSettings({ show }: { show: () => void }) {
  const [prefs, setPrefs] = useState<Preferences>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { void preferences().then(setPrefs).catch(e => setError(String(e))); }, []);
  async function save(change: Partial<Preferences>) {
    if (!prefs) return;
    setBusy(true);
    setError("");
    try { setPrefs(await preferences({ ...prefs, ...change })); }
    catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }
  return <section className="settings-panel">
    <h2 data-setting-search="библиотеки сканирование"><Download /> Импорт игр Steam</h2>
    <p className="settings-hint">Поиск установленных игр работает без ключа Steam Web API. Добавление только после подтверждения.</p>
    {prefs && <>
      <div className="settings-actions">
        <button className="secondary" disabled={busy} onClick={() => void pickPath("directory")
          .then(path => path ? save({ path }) : undefined).catch(e => setError(String(e)))}><FolderOpen /> Указать папку Steam</button>
        {prefs.path && <button className="secondary" disabled={busy} onClick={() => void save({ path: "" })}>Убрать путь</button>}
        <button className="secondary" disabled={busy} onClick={show}>Импорт игр</button>
      </div>
      {prefs.path && <p className="settings-hint steam-path">{prefs.path}</p>}
      {switches.map(([key, label]) => <SettingSwitch key={key} label={label} disabled={busy}
        value={prefs[key]} change={value => void save({ [key]: value })} />)}
    </>}
    {error && <p className="editor-error" role="alert">{error}</p>}
  </section>;
}

function available(row: Row) { return row.status === "installed" && !row.added; }
export function SteamImport({ close, update, done }: { close: () => void; update: Update; done: (count: number) => void }) {
  const [report, setReport] = useState<Report>();
  const [query, setQuery] = useState("");
  const [programs, setPrograms] = useState(true);
  const [system, setSystem] = useState(true);
  const [unknown, setUnknown] = useState(false);
  const [added, setAdded] = useState(true);
  const [chosen, choose] = useState<Record<number,string>>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("Сканирование…");
  async function refresh(first = false) {
    setBusy("Сканирование…");
    setError("");
    choose({});
    try {
      if (first) {
        const prefs = await preferences();
        setPrograms(prefs.hidePrograms);
        setSystem(prefs.hideSystem);
      }
      const result = await scan(false);
      setReport(result);
      updateLinks(update, result);
    } catch (e) { setError(String(e)); }
    finally { setBusy(""); }
  }
  useEffect(() => { void refresh(true); }, []);
  const rows = report?.rows ?? [];
  const needle = query.trim().toLowerCase();
  const visible = rows.filter(row => !(added && row.added) &&
    (row.kind === "game" || (row.kind === "unknown" ? unknown : row.kind === "system" ? !system : !programs)) &&
    (row.title + " " + row.app).toLowerCase().includes(needle))
    .sort((a,b) => a.title.localeCompare(b.title,"ru"));
  const selected = Object.entries(chosen).filter(([,value]) => value).map(([app,value]) =>
    ({ app: Number(app), separate: value === "separate", link: ["new", "separate"].includes(value) ? null : value }));
  const hidden = selected.length - visible.filter(r => chosen[r.app]).length;
  function all() {
    const next: Record<number,string> = {};
    for (const row of visible) if (available(row)) {
      next[row.app] = Object.keys(row.matches).length ? chosen[row.app] || "" : "new";
    }
    choose(next);
  }
  async function confirm() {
    setBusy("Добавление…");
    setError("");
    try {
      const result = await invoke<Snapshot>("import_steam", { selected });
      update(prev => ({ ...prev, games: result.games, library: result.library, selectedId: result.selectedId }));
      done(selected.length);
    } catch (e) { setError(String(e)); setBusy(""); }
  }
  const filters = [
    ["Скрывать программы", programs, setPrograms], ["Скрывать компоненты", system, setSystem],
    ["Показать неизвестные", unknown, setUnknown], ["Скрывать добавленные", added, setAdded],
  ] as const;
  return <EditorDialog className="steam-import" name="Импорт игр из Steam" close={() => { if (busy !== "Добавление…") close(); }}>
    <div className="steam-summary" role="status">{busy || (report &&
      <>Приложений · {rows.filter(r => r.status === "installed").length}　 Игр · {rows.filter(r => r.kind === "game" && r.status === "installed").length}　 Уже в Lumora · {rows.filter(r => r.added).length}
      {!!report.invalid && " · Повреждено файлов: " + report.invalid}{!!report.unavailable && " · Недоступно библиотек: " + report.unavailable}</>)}</div>
    <div className="steam-tools">
      <div className="library-inline-search"><Search /><input type="search" data-pad-initial aria-label="Поиск в Steam" placeholder="Название или AppID" value={query} onChange={e => setQuery(e.target.value)} /></div>
      <button className="secondary" disabled={!!busy} onClick={() => void refresh()}><RefreshCw /> Повторить сканирование</button>
    </div>
    <div className="steam-tools">{filters.map(([label,value,set]) => <label key={label}>
      <input className="switch" type="checkbox" checked={value} onChange={e => set(e.target.checked)} />{label}</label>)}</div>
    <div className="steam-list" aria-busy={!!busy} inert={!!busy}>
      {!visible.length && !busy && <p className="empty">{!report?.online ? "Библиотека Steam недоступна. Укажите папку в настройках → Интеграции." : "Нет совпадений. Проверьте фильтры или покажите приложения неизвестного типа."}</p>}
      {visible.map(row => {
        const matches = Object.entries(row.matches);
        const value = chosen[row.app] || "";
        return <div className="steam-row" key={row.app} data-selected={!!value}>
          {row.icon ? <img alt="" src={row.icon} loading="lazy"/> : <Gamepad2 />}
          <div><strong title={row.title}>{row.title}</strong>
            <small>{types[row.kind]} · AppID {row.app} · {statuses[row.status]}{row.added && " · В Lumora"}
              {row.build && " · Сборка " + row.build}</small>
            <small title={row.path}>{row.library}</small>
            {matches.length > 0 && <small className="steam-link">
              {row.matches[value] ? "Привязать к «" + row.matches[value] + "»" : "В библиотеке · " + Object.values(row.matches).join(", ")}
            </small>}
          </div>
          <span>{row.size ? (row.size / 1073741824).toLocaleString("ru",{maximumFractionDigits:2}) + " ГиБ" : "—"}</span>
          {matches.length && available(row) ? <select value={value} aria-label={"Совпадение: " + row.title}
            onChange={e => choose({ ...chosen, [row.app]: e.target.value })}>
            <option value="">Оставить без изменений</option>
            {matches.map(([id,title]) => <option value={id} key={id}>{matches.length === 1 ? "Привязать запись" : "Привязать · " + title}</option>)}
            <option value="separate">Создать отдельно</option>
          </select> : <input className="switch" type="checkbox" aria-label={row.title} disabled={!available(row)}
            checked={!!value} onChange={e => choose({ ...chosen, [row.app]: e.target.checked ? "new" : "" })} />}
        </div>;
      })}
    </div>
    {error && <p role="alert" className="editor-error">{error}</p>}
    {visible.some(r => available(r) && Object.keys(r.matches).length > 0) && <small>Для совпадений выберите действие отдельно. Привязка сохранит команду запуска и данные игры.</small>}
    <div className="steam-tools steam-footer">
      <button className="secondary" disabled={!!busy} onClick={all}>Выбрать все видимые игры</button>
      <button className="secondary" disabled={!selected.length || !!busy} onClick={() => choose({})}>Снять выбор</button>
      {!!hidden && <small>Скрыто из выбранных · {hidden}</small>}
      <button className="primary" disabled={!selected.length || !!busy} onClick={() => void confirm()}>
        <Download /> Импортировать выбранные · {selected.length}</button>
    </div>
  </EditorDialog>;
}
