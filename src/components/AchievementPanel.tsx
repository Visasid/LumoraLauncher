import { useEffect, useMemo, useRef, useState } from "react";
import { HelpCircle, Plus, RefreshCw, Trophy, X } from "lucide-react";
import { achievements, complete, displayDate, methodLabels, percent, rarityLabels, rarityRank } from "../lib/achievements";
import type { Binding, Change, Custom, Detail, Entry, Preferences } from "../lib/achievements";
import type { Game } from "../lib/platform";

const empty: Custom = { title: "", description: "", requirement: "", category: "", secret: false };
const dateInput = (time: number | null) => {
  if (!time) return "";
  const date = new Date(time * 1000);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};

export function AchievementIcon({ id, locked = false, available = true, revision = 0, label = "" }: {
  id: number; locked?: boolean; available?: boolean; revision?: number; label?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    setUrl(null);
    if (!available || !ref.current) return;
    let mounted = true;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        observer.disconnect();
        void achievements.icon(id, locked).then(url => mounted && setUrl(url)).catch(() => {});
      }
    });
    observer.observe(ref.current);
    return () => { mounted = false; observer.disconnect(); };
  }, [available, id, locked, revision]);
  return <span ref={ref} className="ach-icon" data-locked={locked}>
    {url ? <img src={url} alt={label} onError={() => setUrl(null)} /> : <Trophy aria-hidden="true" />}
  </span>;
}

export function AchievementPanel({ game, prefs, revision, close }: {
  game: Game; prefs: Preferences; revision: number; close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const [detail, setDetail] = useState<Detail>();
  const [binding, setBinding] = useState<Binding>();
  const [appId, setAppId] = useState("");
  const [candidates, setCandidates] = useState<number[]>([]);
  const [candidateError, setCandidateError] = useState("");
  const [busy, setBusy] = useState(false);
  const [bindingDirty, setBindingDirty] = useState(false);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("all");
  const [sort, setSort] = useState("default");
  const [query, setQuery] = useState("");
  const [revealed, setRevealed] = useState<Set<number>>(() => new Set());
  const [selected, setSelected] = useState<number | null>(null);
  const [editing, setEditing] = useState<{ id?: number; value: Custom } | null>(null);
  const [date, setDate] = useState("");
  const [remove, setRemove] = useState(false);
  const [start, setStart] = useState(0);
  const [iconRevision, setIconRevision] = useState(0);

  useEffect(() => { ref.current?.showModal(); }, []);
  useEffect(() => {
    let current = true;
    void achievements.detail(game.id).then(value => {
      if (!current) return;
      setDetail(value);
      if (!bindingDirty) {
        setBinding(value.binding);
        setAppId(String(value.binding.appId ?? ""));
      }
    }).catch(e => current && setError(String(e)));
    return () => { current = false; };
  }, [game.id, revision, bindingDirty]);
  useEffect(() => {
    if (!detail || detail.binding.appId) return;
    let current = true;
    void achievements.candidates(game.id).then(value => {
      if (current) setCandidates(value.appIds);
    }).catch(e => current && setCandidateError(String(e)));
    return () => { current = false; };
  }, [game.id, detail?.binding.appId, Boolean(detail)]);
  const spoilers = detail?.binding.spoilers ?? prefs.spoilers;
  const hidden = (entry: Entry) => spoilers && entry.secret && !entry.earned && !revealed.has(entry.id);
  const entries = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    const result = (detail?.entries ?? []).filter(entry => {
      const concealed = hidden(entry);
      const haystack = concealed ? "секретное достижение" : [entry.title, entry.description, entry.category, entry.requirement].join(" ").toLocaleLowerCase();
      return haystack.includes(needle) && (filter === "all" ||
        (filter === "earned" && entry.earned) || (filter === "locked" && !entry.earned) ||
        (filter === "secret" && entry.secret) || (filter === "rare" && !concealed && rarityRank(entry.rarity) >= 2) ||
        (filter === "custom" && entry.source === "custom") || (filter === "excluded" && entry.excluded));
    });
    if (sort === "date") result.sort((a, b) => (b.earnedAt ?? 0) - (a.earnedAt ?? 0));
    if (sort === "rarity") result.sort((a, b) => (hidden(a) ? 101 : a.rarity ?? 101) - (hidden(b) ? 101 : b.rarity ?? 101));
    if (sort === "title") result.sort((a, b) => (hidden(a) ? "Секретное достижение" : a.title).localeCompare(hidden(b) ? "Секретное достижение" : b.title, "ru"));
    if (sort === "earned") result.sort((a, b) => Number(b.earned) - Number(a.earned));
    return result;
  }, [detail, query, filter, sort, spoilers, revealed]);
  useEffect(() => {
    setStart(0);
    if (viewport.current) viewport.current.scrollTop = 0;
  }, [filter, query, sort]);
  const item = detail?.entries.find(entry => entry.id === selected);
  const summary = detail?.summary;
  const rowHeight = 62;
  const actualStart = Math.min(start, Math.max(0, entries.length - 6));
  const end = Math.min(actualStart + 18, entries.length);

  async function run(operation: () => Promise<void>) {
    setBusy(true);
    setError("");
    try { await operation(); }
    catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }
  async function change(value: Change) {
    const result = await achievements.change(game.id, value);
    setDetail(result.detail);
    return result.id;
  }
  const mutate = (value: Change) => void run(async () => { await change(value); });
  function focus(entry: Entry) {
    setSelected(entry.id); setEditing(null); setRemove(false); setDate(dateInput(entry.earnedAt));
  }
  function mark(earned: boolean, unknown = false) {
    if (!item) return;
    const seconds = date ? Math.floor(new Date(date).getTime() / 1000) : undefined;
    mutate({ type: "mark", id: item.id, earned, date: seconds, unknown });
  }
  return <dialog ref={ref} className="editor-dialog ach-dialog" onCancel={e => { e.preventDefault(); close(); }} aria-labelledby="ach-title">
    <button className="icon close-dialog" onClick={close} aria-label="Закрыть достижения"><X /></button>
    <h2 id="ach-title">Достижения игры</h2>
    <p>{game.title}</p>
    {summary && <div className="ach-overview" data-completed={complete(summary)}>
      <div className="ach-overview-progress">
        <strong>{summary.earned} <span>/ {summary.total}</span></strong>
        <span>{percent(summary)}%</span>
        <progress className="achievement-progress" aria-label="Прогресс достижений"
          max={summary.total || 1} value={summary.earned} />
      </div>
      <p>Steam · {summary.officialEarned} / {summary.officialTotal}{summary.customized && " · прогресс с учётом ваших изменений"}</p>
      {complete(summary) && <p className="ach-complete"><Trophy /> Полностью завершена{summary.completedAt ? " · " + displayDate(summary.completedAt) : ""}</p>}
    </div>}
    <div className="ach-actions">
      <button className="secondary" disabled={busy || !binding?.appId} onClick={() => void run(async () => {
        await achievements.refresh(game.id);
        setDetail(await achievements.detail(game.id));
      })}><RefreshCw size={15} /> {detail?.binding.mode === "manual" ? "Импортировать список Steam" : "Синхронизировать Steam"}</button>
      <button className="secondary" disabled={busy} onClick={() => { setEditing({ value: empty }); setSelected(null); setRemove(false); }}><Plus size={16} /> Своё достижение</button>
    </div>
    {detail?.sync.progressAt && <p>Синхронизация прогресса · {displayDate(detail.sync.progressAt)}</p>}
    {detail?.sync.error && <p className="ach-error" role="status">{detail.sync.error}</p>}
    {binding && <details className="ach-binding" open={!binding.appId || undefined}>
      <summary>Привязка Steam и настройки игры</summary>
      <form onSubmit={e => {
        e.preventDefault();
        void run(async () => {
          await change({ type: "configure", value: { ...binding, appId: appId ? Number(appId) : null } });
          setBindingDirty(false);
          void achievements.infer(game.id).catch(() => {});
        });
      }}>
        <div className="ach-settings-grid">
          <label>Steam AppID <input type="number" min="1" max="4294967295" value={appId} onChange={e => { setAppId(e.target.value); setBindingDirty(true); }} /></label>
          {candidates.length > 0 && <label>Связанные Steam AppID <select value={candidates.includes(Number(appId)) ? appId : ""} onChange={e => { setAppId(e.target.value); setBindingDirty(true); }}>
            <option value="">Выберите версию</option>{candidates.map(id => <option key={id} value={id}>{id}</option>)}
          </select></label>}
          <label>Режим <select value={binding.mode} onChange={e => { setBinding({ ...binding, mode: e.target.value as Binding["mode"] }); setBindingDirty(true); }}>
            <option value="manual">Ручные отметки</option><option value="automatic">Автоматически через Steam</option>
          </select></label>
          <label>Интервал, мин <input type="number" min="2" max="120" placeholder={String(prefs.sessionMinutes)} value={binding.autoMinutes ?? ""} onChange={e => { setBinding({ ...binding, autoMinutes: e.target.value ? e.target.valueAsNumber : null }); setBindingDirty(true); }} /></label>
          <label>Спойлеры <select value={binding.spoilers === null ? "default" : String(binding.spoilers)} onChange={e => { setBinding({ ...binding, spoilers: e.target.value === "default" ? null : e.target.value === "true" }); setBindingDirty(true); }}>
            <option value="default">Как в общих настройках</option><option value="true">Скрывать</option><option value="false">Показывать</option>
          </select></label>
          <label><input type="checkbox" checked={binding.widget} onChange={e => { setBinding({ ...binding, widget: e.target.checked }); setBindingDirty(true); }} /> Виджет на главной</label>
        </div>
        <button className="secondary" disabled={busy || !bindingDirty}>Сохранить привязку</button>
        {candidates.length > 1 && <p>Выберите AppID нужного издания игры.</p>}
        {candidateError && <p className="ach-error">{candidateError}</p>}
      </form>
    </details>}
    {error && <p role="alert" className="ach-error">{error}</p>}
    {!detail && !error && <p role="status">Загрузка достижений…</p>}
    <div className="ach-controls">
      <input aria-label="Поиск достижений" placeholder="Поиск достижений" value={query} onChange={e => setQuery(e.target.value)} />
      <select aria-label="Фильтр достижений" value={filter} onChange={e => setFilter(e.target.value)}>
        <option value="all">Все</option><option value="earned">Полученные</option><option value="locked">Неполученные</option>
        <option value="secret">Секретные</option><option value="rare">Редкие и выше</option><option value="custom">Пользовательские</option><option value="excluded">Исключённые</option>
      </select>
      <select aria-label="Сортировка достижений" value={sort} onChange={e => setSort(e.target.value)}>
        <option value="default">Исходный порядок</option><option value="date">По дате</option><option value="rarity">По редкости</option><option value="title">По названию</option><option value="earned">По статусу</option>
      </select>
    </div>
    {detail && !entries.length && <p className="quiet-empty"><Trophy aria-hidden="true" />
      {detail.entries.length ? "По этому фильтру ничего не найдено." : "Достижений пока нет. Импортируйте список Steam или добавьте своё."}
    </p>}
    {entries.length > 0 && <div className="ach-scroll" ref={viewport} onScroll={e => setStart(Math.max(0, Math.floor(e.currentTarget.scrollTop / rowHeight) - 4))} aria-label="Список достижений">
      <div style={{ height: actualStart * rowHeight }} />
      {entries.slice(actualStart, end).map(entry => {
        const conceal = hidden(entry);
        const rank = prefs.rarity && !conceal ? rarityRank(entry.rarity) : -1;
        return <button key={entry.id} className="ach-row" data-rarity={rank} aria-pressed={selected === entry.id} style={{ height: rowHeight }} onClick={() => focus(entry)}>
          {conceal ? <span className="ach-icon"><HelpCircle /></span> : <AchievementIcon id={entry.id} locked={!entry.earned} available={entry.hasIcon} revision={iconRevision} />}
          <span><strong>{conceal ? "Секретное достижение" : entry.title}</strong><small>{entry.excluded ? "Исключено · " : ""}{entry.earned ? "Получено" : "Не получено"} · {methodLabels[entry.method]}</small></span>
          {rank >= 0 && <span className="ach-rarity">{rarityLabels[rank]} · {entry.rarity?.toLocaleString("ru-RU", { maximumFractionDigits: 3 })}%</span>}
          {rank < 0 && prefs.rarity && !conceal && <span className="ach-rarity">Редкость неизвестна</span>}
        </button>;
      })}
      <div style={{ height: (entries.length - end) * rowHeight }} />
    </div>}
    {item && !editing && <div className="ach-inspect">
      <h3>{hidden(item) ? "Секретное достижение" : item.title}</h3>
      {hidden(item) ? <button className="secondary" onClick={() => setRevealed(previous => new Set([...previous, item.id]))}>Раскрыть</button> :
        <><p>{item.description}</p>{item.requirement && <p>Условие · {item.requirement}</p>}{item.category && <p>Категория · {item.category}</p>}</>}
      {item.earned && <p>Получено · {displayDate(item.earnedAt)}</p>}
      <div className="ach-actions">
        {item.method !== "automatic" && <>
          <label>Дата и время <input type="datetime-local" max={dateInput(Date.now() / 1000)} value={date} onChange={e => setDate(e.target.value)} /></label>
          <button className="secondary" disabled={busy} onClick={() => mark(true)}>{item.earned ? "Сохранить дату" : "Отметить полученным"}</button>
          <button className="secondary" disabled={busy} onClick={() => mark(true, true)}>Без точной даты</button>
          {item.earned && <button className="secondary" disabled={busy} onClick={() => mark(false)}>Снять отметку</button>}
        </>}
        {item.source === "steam" ? <button className="secondary" disabled={busy} onClick={() => mutate({ type: "exclude", id: item.id, excluded: !item.excluded })}>{item.excluded ? "Учитывать в прогрессе" : "Исключить из прогресса"}</button> : <>
          <button className="secondary" disabled={busy} onClick={() => setEditing({ id: item.id, value: { title: item.title, description: item.description, requirement: item.requirement, category: item.category, secret: item.secret } })}>Редактировать</button>
          <button className="secondary" disabled={busy} onClick={() => void run(async () => { await achievements.pickIcon(game.id, item.id); setIconRevision(x => x + 1); })}>Выбрать иконку</button>
          {item.hasIcon && <button className="secondary" disabled={busy} onClick={() => void run(async () => { await change({ type: "removeIcon", id: item.id }); setIconRevision(x => x + 1); })}>Убрать иконку</button>}
          <button className="secondary" disabled={busy} onClick={() => mutate({ type: "move", id: item.id, direction: -1 })}>Выше</button>
          <button className="secondary" disabled={busy} onClick={() => mutate({ type: "move", id: item.id, direction: 1 })}>Ниже</button>
          <button className="secondary" disabled={busy} onClick={() => setRemove(true)}>Удалить</button>
        </>}
      </div>
      {remove && <div className="ach-actions"><span>Удалить это достижение и его отметки?</span>
        <button className="secondary" disabled={busy} onClick={() => void run(async () => { await change({ type: "remove", id: item.id }); setSelected(null); setRemove(false); })}>Подтвердить удаление</button>
        <button className="secondary" onClick={() => setRemove(false)}>Отмена</button></div>}
    </div>}
    {editing && <form className="ach-inspect" onSubmit={e => {
      e.preventDefault();
      void run(async () => {
        const id = await change({ type: "custom", id: editing.id, value: editing.value });
        setSelected(id); setEditing(null);
      });
    }}>
      <h3>{editing.id ? "Редактирование достижения" : "Новое достижение"}</h3>
      <label>Название <input required maxLength={160} value={editing.value.title} onChange={e => setEditing({ ...editing, value: { ...editing.value, title: e.target.value } })} /></label>
      {(["description", "requirement", "category"] as const).map((field, i) => <label key={field}>{["Описание", "Условие получения", "Категория"][i]}
        <textarea rows={field === "category" ? 1 : 2} maxLength={field === "category" ? 80 : 3000} value={editing.value[field]} onChange={e => setEditing({ ...editing, value: { ...editing.value, [field]: e.target.value } })} />
      </label>)}
      <label><input type="checkbox" checked={editing.value.secret} onChange={e => setEditing({ ...editing, value: { ...editing.value, secret: e.target.checked } })} /> Секретное достижение</label>
      <div className="ach-actions"><button className="primary" disabled={busy} type="submit">Сохранить достижение</button><button className="secondary" type="button" onClick={() => setEditing(null)}>Отмена</button></div>
    </form>}
  </dialog>;
}
