import { useEffect, useMemo, useState } from "react";
import type { CSSProperties } from "react";
import { ArrowUpRight, BarChart3, ChartPie, Clock3, Flame, Gamepad2, History, LibraryBig,
  ListFilter, Medal, Timer, Trophy } from "lucide-react";
import { motion } from "motion/react";
import type { ArtworkIndex } from "../lib/artwork";
import { achievements, complete, displayDate, methodLabels, percent, rarityLabels } from "../lib/achievements";
import type { Overview, Statistics } from "../lib/achievements";
import type { Game, Library } from "../lib/platform";
import { addDays, bandLabels, calendarDays, dateFull, dateRange, dayStart, duration, epoch,
  groupDays, localDate, monthName, ranges, statistics, weekIndex, weekdays } from "../lib/statistics";
import type { Activity, DateRange, Earned, Group, LocalDay, Rank, RangeKey } from "../lib/statistics";
import { ActivityCalendar, ActivityChart, Distribution } from "./StatisticsCharts";
import { AwardList, DayDetails, GameArt, StatsHistory } from "./StatisticsHistory";

const panels = [["overview", "Обзор"], ["activity", "Активность"], ["awards", "Достижения"], ["history", "История"]] as const;
const blocks = [["chart", "График времени"], ["ranking", "Рейтинг игр"], ["distribution", "Распределение времени"],
  ["patterns", "Аналитика"], ["calendar", "Календарь"]] as const;
type Block = (typeof blocks)[number][0];
type Panel = (typeof panels)[number][0];
const divisions = [["games", "По играм"], ["genres", "По жанрам"], ["sources", "По источникам"], ["collections", "По коллекциям"]] as const;
type Division = (typeof divisions)[number][0];
const emptyDays: LocalDay[] = [];

function useActivity(days: LocalDay[], enabled: boolean, awards: boolean, revision: number, method = "all") {
  const [summary, setSummary] = useState<{ days: LocalDay[]; method: string; value: Activity }>();
  const [failure, setFailure] = useState<{ days: LocalDay[]; method: string; message: string }>();
  useEffect(() => {
    if (!enabled || !days.length) return;
    let live = true;
    void statistics.activity(days, awards, method).then(result => {
      if (live && result) { setFailure(undefined); setSummary({ days, method, value: result }); }
    }).catch(error => { if (live) setFailure({ days, method, message: String(error) }); });
    return () => { live = false; };
  }, [awards, days, enabled, method, revision]);
  return { data: summary?.days === days && summary.method === method ? summary.value : undefined,
    problem: failure?.days === days && failure.method === method ? failure.message : "" };
}

function sourceLabel(game: Game, library: Library) {
  const entry = library.entries[game.id];
  if (!entry) return "Демо";
  if (entry.kind === "exe") return "Локальные EXE";
  if (entry.target.startsWith("steam:")) return "Steam";
  if (entry.target.startsWith("com.epicgames.launcher:")) return "Epic Games";
  return "Ссылки запуска";
}

function distributions(games: Game[], ranking: Record<string, Rank>, library: Library, type: Division) {
  const totals = new Map<string, number>();
  for (const game of games) {
    const seconds = ranking[game.id]?.seconds ?? 0;
    if (!seconds) continue;
    const collections = type === "collections" ? library.collections.filter(item => item.gameIds.includes(game.id)) : [];
    const labels = type === "genres" ? [game.genre || "Без жанра"] : type === "sources" ? [sourceLabel(game, library)]
      : type === "collections" ? collections.length ? collections.map(item => item.name) : ["Без коллекции"] : [game.title];
    for (const label of labels) totals.set(label, (totals.get(label) ?? 0) + seconds / labels.length);
  }
  const sorted = [...totals].map(([label, seconds]) => ({ label, seconds })).sort((a, b) => b.seconds - a.seconds);
  if (sorted.length <= 7) return sorted;
  const prominent = sorted.slice(0, 6);
  const other = sorted.slice(6).reduce((sum, item) => sum + item.seconds, 0);
  const namedOther = prominent.find(item => item.label === "Остальные");
  if (namedOther) namedOther.seconds += other;
  else prominent.push({ label: "Остальные", seconds: other });
  return prominent;
}

type Props = {
  games: Game[]; library: Library; artwork: ArtworkIndex; selected: Game; accent: string; overview?: Overview;
  native: boolean; smooth: boolean; inert: boolean; revision: number; achievementRevision: number;
  open: (game: Game) => void; recap?: (id: number) => void; openAward: (id: string) => void;
};

export function StatsView({ games, library, artwork, selected, accent, overview, native, smooth, inert,
  revision, achievementRevision, open, recap, openAward }: Props) {
  const today = useMemo(() => dayStart(new Date()), []);
  const [tab, setTab] = useState<Panel>("overview");
  const [rangeKey, setRangeKey] = useState<RangeKey>("30");
  const [origin, setOrigin] = useState<number | null>(null);
  const [originError, setOriginError] = useState("");
  const [from, setFrom] = useState(localDate(addDays(today, -29)));
  const [to, setTo] = useState(localDate(today));
  const [group, setGroup] = useState<Group | "auto">("auto");
  const [method, setMethod] = useState("all");
  const [division, setDivision] = useState<Division>("games");
  const [sort, setSort] = useState<"seconds" | "sessions" | "lastStart">("seconds");
  const [year, setYear] = useState("rolling");
  const [day, setDay] = useState<LocalDay>();
  const [hidden, setHidden] = useState<Block[]>(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem("lumora.stats.hidden") ?? "[]");
      return Array.isArray(saved) ? saved.filter((item): item is Block => blocks.some(([key]) => key === item)) : [];
    } catch { return []; }
  });
  const lookup = useMemo(() => new Map(games.map(game => [game.id, game])), [games]);
  const showAwards = Boolean(overview?.preferences.enabled);
  const hasData = native && !inert;
  const historyRevision = revision + achievementRevision;

  useEffect(() => {
    if (!native) return;
    let live = true;
    void statistics.origin().then(value => {
      if (live) { setOrigin(typeof value === "number" ? value : null); setOriginError(""); }
    }).catch(error => { if (live) setOriginError(String(error)); });
    return () => { live = false; };
  }, [native, revision]);

  const range = useMemo(() => dateRange(rangeKey, today, origin, from, to), [rangeKey, today, origin, from, to]);
  const days = useMemo(() => range ? calendarDays(range) : emptyDays, [range]);
  const calendar = useMemo(() => {
    if (tab !== "activity" || hidden.includes("calendar")) return emptyDays;
    const current = today.getFullYear();
    if (year === "rolling") {
      return calendarDays({ start: new Date(current - 1, today.getMonth(), today.getDate() + 1), end: addDays(today, 1) });
    }
    const value = Number(year);
    return calendarDays({ start: new Date(value, 0, 1), end: new Date(value + 1, 0, 1) });
  }, [hidden, tab, today, year]);
  const years = Array.from({ length: Math.min(150, Math.max(1, today.getFullYear() -
    (origin == null ? today.getFullYear() : new Date(origin * 1000).getFullYear()) + 1)) }, (_, i) => today.getFullYear() - i);

  const { data, problem } = useActivity(days, hasData && tab !== "history", showAwards && tab === "awards",
    historyRevision, tab === "awards" ? method : "all");
  const calendarData = useActivity(calendar, hasData, showAwards, historyRevision);
  const groupBy = group === "auto" ? days.length <= 31 ? "day" : days.length <= 120 ? "week"
    : days.length <= 900 ? "month" : "year" : group;
  const points = useMemo(() => groupDays(days, data?.days ?? [], groupBy), [days, data, groupBy]);
  const totals = rangeKey === "all" ? Object.fromEntries(Object.entries(library.totals).map(([id, total]) =>
    [id, { seconds: total.seconds, sessions: total.count,
      lastStart: Date.parse(total.lastPlayed.replace(" ", "T") + "Z") / 1000 || 0 }])) : data?.games ?? {};
  const totalTime = rangeKey === "all" ? library.totalSeconds : data?.seconds ?? 0;
  const launched = rangeKey === "all" ? Object.keys(library.lastLaunched ?? {}).length : Object.keys(data?.games ?? {}).length;
  const rankings = games.filter(game => totals[game.id]?.seconds || totals[game.id]?.sessions)
    .sort((a, b) => totals[b.id][sort] - totals[a.id][sort] || a.title.localeCompare(b.title, "ru"));
  const awards = Object.values(overview?.summaries ?? {});
  const active = Boolean(data?.seconds);

  function showHistory(start: Date, end: Date) {
    setFrom(localDate(start));
    setTo(localDate(addDays(end, -1) > today ? today : addDays(end, -1)));
    setRangeKey("custom");
    setTab("history");
  }

  function toggleBlock(block: Block) {
    const next = hidden.includes(block) ? hidden.filter(value => value !== block) : [...hidden, block];
    setHidden(next);
    try { localStorage.setItem("lumora.stats.hidden", JSON.stringify(next)); } catch {}
  }

  function chart(forAwards = false) {
    return <>
      <ActivityChart points={points.slice(-180)} achievements={forAwards}
        open={forAwards ? undefined : point => showHistory(point.first, addDays(point.last, 1))} />
      {points.length > 180 && <p className="stats-muted">На графике последние 180 точек. Выберите более крупный интервал для всего периода.</p>}
    </>;
  }

  return <section className="page stats-page" inert={inert} style={{ "--stats-accent": accent } as CSSProperties}>
    <header className="stats-header">
      <GameArt game={selected} artwork={artwork} banner className="stats-header-art" />
      <div><p className="eyebrow"><BarChart3 /> Игровая активность</p><h1>Статистика</h1></div>
      <details className="stats-blocks">
        <summary><ListFilter /> Отображение блоков</summary>
        {blocks.map(([key, title]) => <label key={key}><input type="checkbox" className="switch" checked={!hidden.includes(key)}
          onChange={() => toggleBlock(key)} /> {title}</label>)}
      </details>
    </header>
    <div className="stats-toolbar" data-material="frosted">
      <div className="segmented" role="group" aria-label="Раздел статистики">
        {panels.filter(([key]) => key !== "awards" || showAwards).map(([key, title]) =>
          <button key={key} aria-pressed={tab === key} onClick={() => setTab(key)}>{title}</button>)}
      </div>
      <div className="stats-range-fields">
        <label>Период <select value={rangeKey} onChange={event => setRangeKey(event.target.value as RangeKey)}>
          {ranges.map(([key, title]) => <option key={key} value={key}>{title}</option>)}
        </select></label>
        {rangeKey === "custom" && <>
          <label>С <input aria-label="Начало периода" maxLength={10} value={from} placeholder="ГГГГ-ММ-ДД" onChange={e => setFrom(e.target.value)} /></label>
          <label>По <input aria-label="Конец периода" maxLength={10} value={to} placeholder="ГГГГ-ММ-ДД" onChange={e => setTo(e.target.value)} /></label>
        </>}
      </div>
    </div>
    {range && <p className="stats-range-caption">{dateFull.format(range.start)} – {dateFull.format(addDays(range.end, -1))}</p>}
    {(!range || !days.length) && <p className="editor-error" role="alert">Укажите даты в формате ГГГГ-ММ-ДД. Конец периода должен быть не раньше начала и не позже сегодня.</p>}
    {(problem || originError) && <p className="editor-error" role="alert">{problem || originError}</p>}
    {range && days.length > 0 && tab !== "history" && native && !data && !problem && <p className="stats-muted" role="status">Загружаем статистику…</p>}

    {range && days.length > 0 && tab === "overview" && <>
      <div className="stats-kpis">
        <Metric title={rangeKey === "all" ? "Общее игровое время" : "Игровое время за период"} value={duration(totalTime)} icon={Clock3} smooth={smooth} />
        <Metric title="Игровые сессии" value={String(rangeKey === "all" ? library.sessionCount : data?.sessions ?? 0)} icon={History} smooth={smooth} />
        <Metric title={rangeKey === "all" ? "Запущенные игры" : "Игры с сессиями за период"} value={String(launched)} icon={Gamepad2} smooth={smooth} />
        <Metric title="Игры в библиотеке" value={String(games.length)} icon={LibraryBig} scope="Вся библиотека" smooth={smooth} />
        <Metric title="Средняя сессия" value={data?.sessions ? duration(data.seconds / data.sessions) : "—"} icon={Timer} smooth={smooth} />
        <Metric title="Самая долгая сессия" value={data?.longest[0] ? duration(data.longest[0].seconds) : "—"} icon={Flame} smooth={smooth} />
        {showAwards && <>
          <Metric title="Получено достижений" value={String(awards.reduce((sum, item) => sum + item.earned, 0))} icon={Medal} scope="Вся библиотека" smooth={smooth} />
          <Metric title="Завершено игр" value={String(awards.filter(complete).length)} icon={Trophy} scope="Вся библиотека" smooth={smooth} />
        </>}
      </div>
      {rangeKey === "all" && Object.values(library.totals).length > 0 && <p className="stats-muted">
        Ручная корректировка входит в общее время и рейтинг. Графики и история показывают отслеживаемые сессии.
      </p>}
      {!hidden.includes("chart") && <section className="stats-panel" data-material="frosted">
        <div className="stats-panel-title"><h2><BarChart3 /> Динамика игрового времени</h2>
          <GroupSelect value={group} change={setGroup} /></div>
        {chart()}
      </section>}
      <div className="stats-overview-grid">
        {!hidden.includes("ranking") && <section className="stats-panel" data-material="frosted">
          <div className="stats-panel-title"><h2><Trophy /> Рейтинг игр</h2>
            <select aria-label="Сортировка рейтинга" value={sort} onChange={e => setSort(e.target.value as typeof sort)}>
              <option value="seconds">По времени</option><option value="sessions">По сессиям</option><option value="lastStart">По последнему запуску</option>
            </select>
          </div>
          {rankings.length > 0 ? <ol className="stats-ranking">
            {rankings.slice(0, 8).map(game => {
              const rank = totals[game.id], award = overview?.summaries[game.id];
              return <li key={game.id}><button className="stats-rank" onClick={() => open(game)} data-completed={complete(award)}>
                <GameArt game={game} artwork={artwork} banner />
                <span><strong>{game.title}</strong><small>{rank.sessions} сесс. {rank.lastStart ? "· " + dateFull.format(rank.lastStart * 1000) : ""}</small>
                  {award?.total ? <progress className="achievement-progress" aria-label={"Достижения " + game.title} value={award.earned} max={award.total} /> : null}
                </span>
                <span><b>{duration(rank.seconds)}</b><small>{totalTime ? Math.round(rank.seconds / totalTime * 100) : 0}% времени</small>
                  {award?.total ? <small>{award.earned} / {award.total} достиж.</small> : null}
                </span><ArrowUpRight />
              </button></li>;
            })}
          </ol> : <p className="stats-muted">За этот период ещё нет игр в рейтинге.</p>}
        </section>}
        {!hidden.includes("distribution") && <section className="stats-panel" data-material="frosted">
          <div className="stats-panel-title"><h2><ChartPie /> Распределение времени</h2>
            <select aria-label="Группировка времени" value={division} onChange={e => setDivision(e.target.value as Division)}>
              {divisions.map(([key, title]) => <option key={key} value={key}>{title}</option>)}
            </select>
          </div>
          <Distribution values={distributions(games, totals, library, division)} />
          {division === "collections" && <p className="stats-muted">Время игры делится поровну между её коллекциями.</p>}
        </section>}
      </div>
    </>}

    {range && days.length > 0 && tab === "activity" && <>
      {!hidden.includes("patterns") && <section className="stats-panel" data-material="frosted">
        <div className="stats-panel-title"><h2><Flame /> Аналитика периода</h2></div>
        {active && data ? <Patterns data={data} days={days} lookup={lookup} recap={recap} /> :
          <p className="stats-muted">Запустите игру, чтобы увидеть распределение времени и серии игровых дней.</p>}
      </section>}
      {!hidden.includes("calendar") && <section className="stats-panel" data-material="frosted">
        <ActivityCalendar days={calendar} values={calendarData.data?.days ?? []} year={year} years={years}
          chooseYear={value => { setYear(value); setDay(undefined); }} selected={day?.key} chooseDay={setDay} />
        {calendarData.problem && <p role="alert" className="editor-error">{calendarData.problem}</p>}
        {day && <DayDetails key={day.key} day={day} native={native} includeAwards={showAwards} lookup={lookup}
          artwork={artwork} open={open} recap={recap} openAward={openAward} revision={historyRevision}
          more={() => showHistory(day.date, addDays(day.date, 1))} />}
      </section>}
    </>}

    {range && days.length > 0 && tab === "awards" && overview && <AchievementTab native={native} lookup={lookup} overview={overview}
      revision={achievementRevision} range={range} artwork={artwork} open={openAward} method={method}
      chart={<><div className="stats-panel-title"><h2><BarChart3 /> Динамика получения</h2>
        <div className="stats-range-fields">
          <select aria-label="Способ получения достижений" value={method} onChange={e => setMethod(e.target.value)}>
            <option value="all">Все способы</option>
            {Object.entries(methodLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select><GroupSelect value={group} change={setGroup} />
        </div></div>
        {chart(true)}</>} />}
    {range && days.length > 0 && tab === "history" && <StatsHistory games={games} artwork={artwork}
      start={epoch(range.start)} end={epoch(range.end)} native={native} open={open} recap={recap} revision={historyRevision} />}
  </section>;
}

function Metric({ title, value, icon: Icon, scope, smooth }: {
  title: string; value: string; icon: typeof Clock3; scope?: string; smooth: boolean;
}) {
  return <article className="stats-kpi" data-material="frosted">
    <Icon /><span>{title}</span>
    <motion.strong key={value} initial={smooth ? { opacity: .5, y: 3 } : false} animate={{ opacity: 1, y: 0 }}
      transition={{ duration: smooth ? .19 : 0 }}>{value}</motion.strong>
    {scope && <small>{scope}</small>}
  </article>;
}

function GroupSelect({ value, change }: { value: Group | "auto"; change: (group: Group | "auto") => void }) {
  return <select aria-label="Интервал графика" value={value} onChange={e => change(e.target.value as Group | "auto")}>
    <option value="auto">Автоматически</option><option value="day">По дням</option><option value="week">По неделям</option>
    <option value="month">По месяцам</option><option value="year">По годам</option>
  </select>;
}

function Patterns({ data, days, lookup, recap }: {
  data: Activity; days: LocalDay[]; lookup: Map<string, Game>; recap?: (id: number) => void;
}) {
  const week = Array<number>(7).fill(0);
  for (const [i, day] of days.entries()) week[weekIndex(day.date)] += data.days[i]?.seconds ?? 0;
  const peak = (groupDays(days, data.days, "month")).sort((a, b) => b.seconds - a.seconds)[0];
  const bandMax = Math.max(1, ...data.bands);
  return <>
    <div className="stats-patterns">
      <div><small>Активный день недели</small><strong>{weekdays[week.indexOf(Math.max(...week))]}</strong></div>
      <div><small>Активный месяц</small><strong>{peak ? monthName.format(peak.first) : "—"}</strong></div>
      <div><small>В среднем в день</small><strong>{duration(data.seconds / days.length)}</strong></div>
      <div><small>Игровые дни подряд к концу периода</small><strong>{data.currentStreak}</strong></div>
      <div><small>Максимум дней подряд</small><strong>{data.longestStreak}</strong></div>
      <div><small>Впервые запущено игр</small><strong>{data.firstLaunches}</strong></div>
    </div>
    <div className="stats-detail-grid">
      <section><h3>Время суток</h3><div className="stats-band-chart">
        {data.bands.map((seconds, index) => <label key={bandLabels[index]}>
          <span>{bandLabels[index]}</span><progress className="achievement-progress" aria-label={bandLabels[index]} value={seconds} max={bandMax} />
          <span>{duration(seconds)}</span></label>)}
      </div></section>
      <section><h3>Самые долгие сессии</h3>
        <ol className="stats-longest">{data.longest.map(item => <li key={item.id}>
          <span><strong>{lookup.get(item.gameId)?.title}</strong><small>{dateFull.format(item.start * 1000)}</small></span>
          <b>{duration(item.seconds)}</b>
          {recap && <button className="secondary" onClick={() => recap(item.id)}>Итоги</button>}
        </li>)}</ol>
      </section>
    </div>
  </>;
}

function AchievementTab({ native, lookup, overview, revision, range, artwork, open, chart, method }: {
  native: boolean; lookup: Map<string, Game>; overview: Overview; revision: number; range: DateRange;
  artwork: ArtworkIndex; open: (id: string) => void; chart: React.ReactNode; method: string;
}) {
  const [summary, setSummary] = useState<Statistics>();
  const [lists, setLists] = useState<{ recent: Earned[]; rare: Earned[] }>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (!native) return;
    let live = true;
    void achievements.stats(method, "month").then(stats => { if (live && stats) setSummary(stats); })
      .catch(problem => { if (live) setError(String(problem)); });
    return () => { live = false; };
  }, [method, native, revision]);
  useEffect(() => {
    if (!native) return;
    let live = true;
    const from = epoch(range.start), to = epoch(range.end);
    setLists(undefined);
    void Promise.all([statistics.earned(from, to, false, method),
      overview.preferences.rarity ? statistics.earned(from, to, true, method) : Promise.resolve([])])
      .then(([recent, rare]) => { if (live) setLists({ recent, rare }); })
      .catch(problem => { if (live) setError(String(problem)); });
    return () => { live = false; };
  }, [method, native, overview.preferences.rarity, range, revision]);
  const entries = [...lookup.values()].filter(game => overview.summaries[game.id]?.total);
  const count = entries.reduce((sum, game) => {
    const item = overview.summaries[game.id];
    return { earned: sum.earned + item.earned, total: sum.total + item.total };
  }, { earned: 0, total: 0 });
  const finished = entries.filter(game => complete(overview.summaries[game.id]));
  const close = entries.filter(game => !complete(overview.summaries[game.id]) && percent(overview.summaries[game.id]) >= 90)
    .sort((a, b) => percent(overview.summaries[b.id]) - percent(overview.summaries[a.id]));

  return <>
    {error && <p role="alert" className="editor-error">{error}</p>}
    <section className="stats-panel" data-material="frosted">
      <div className="stats-panel-title"><h2><Trophy /> Прогресс достижений</h2><small>Вся библиотека</small></div>
      <div className="stats-achievement-progress"><strong>{count.earned} / {count.total}</strong>
        <progress className="achievement-progress" aria-label="Общий прогресс достижений" max={count.total || 1} value={count.earned} />
      </div>
      {summary && <div className="stats-detail-grid">
        <section><h3>Способ получения</h3>
          <ul className="stats-line-list">{summary.totals.map(item => <li key={item.method}><span>{methodLabels[item.method]}
            {item.unknownDate > 0 && <small>Без точной даты: {item.unknownDate}</small>}</span><b>{item.earned}</b></li>)}</ul>
        </section>
        {overview.preferences.rarity && <section><h3>Редкость полученных</h3><ul className="stats-line-list">
          {summary.rarityCounts.map((value, index) => <li key={index} data-rarity={index}><span>{rarityLabels[index]}</span><b>{value}</b></li>)}
        </ul></section>}
      </div>}
    </section>
    <section className="stats-panel" data-material="frosted">{chart}</section>
    <div className="stats-overview-grid">
      <section className="stats-panel" data-material="frosted"><h2>Последние достижения за период</h2>
        {lists?.recent.length ? <AwardList values={lists.recent.slice(0, 8)} lookup={lookup} open={open} revision={revision} />
          : <p className="stats-muted">Нет достижений с известной датой получения.</p>}</section>
      {overview.preferences.rarity && <section className="stats-panel" data-material="frosted"><h2>Самые редкие за период</h2>
        {lists?.rare.length ? <AwardList values={lists.rare.slice(0, 8)} lookup={lookup} open={open} revision={revision} />
          : <p className="stats-muted">Нет достижений с указанной редкостью.</p>}</section>}
      {[["Завершённые игры", finished], ["Близки к 100%", close]].map(([title, list]) =>
        <section key={String(title)} className="stats-panel" data-material="frosted"><h2>{String(title)}</h2>
          {(list as Game[]).length ? <ul className="stats-ranking">{(list as Game[]).slice(0, 8).map(game => <li key={game.id}>
            <button className="stats-rank" onClick={() => open(game.id)} data-completed={complete(overview.summaries[game.id])}>
              <GameArt game={game} artwork={artwork} banner /><strong>{game.title}</strong>
              <b>{percent(overview.summaries[game.id])}%</b><ArrowUpRight />
            </button>
          </li>)}</ul> : <p className="stats-muted">Пока нет игр.</p>}
        </section>)}
    </div>
    {summary?.history.length ? <details className="stats-panel" data-material="frosted">
      <summary>История завершённых игр</summary>
      <ul className="stats-line-list">{summary.history.map((item, i) => <li key={i}><span>{item.game}<small>
        {item.kind === "official" ? "Официальный список" : "С учётом настроек"} · {methodLabels[item.mode]} ·
        {" "}{item.active ? "Актуально" : "Прежний результат"} · {displayDate(item.date)}
      </small></span></li>)}</ul>
    </details> : null}
  </>;
}
