import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, Award, Clock3, Search } from "lucide-react";
import { ArtImage } from "./ArtImage";
import { AchievementIcon } from "./AchievementPanel";
import { artUrl } from "../lib/artwork";
import type { ArtworkIndex } from "../lib/artwork";
import { displayDate, rarityLabels, rarityRank } from "../lib/achievements";
import type { Game } from "../lib/platform";
import { clock, dateFull, duration, localDate, statistics } from "../lib/statistics";
import type { Earned, History, HistoryEntry, HistoryFilter, LocalDay } from "../lib/statistics";

export function GameArt({ game, artwork, banner = false, className }: {
  game: Game; artwork: ArtworkIndex; banner?: boolean; className?: string;
}) {
  const assets = artwork[game.id]?.assets;
  return <ArtImage className={className} alt="" loading="lazy"
    still={artUrl(banner ? (assets?.wide ?? assets?.hero ?? assets?.grid)?.thumbnail
      : (assets?.grid ?? assets?.icon)?.thumbnail)}
    fallback={banner ? game.hero : game.cover} />;
}

const statuses: Record<HistoryEntry["status"], string> = {
  active: "В процессе", completed: "Завершена", interrupted: "Прервана", adjusted: "Уточнена",
};

export function HistoryRow({ item, game, date, artwork, open, recap }: {
  item: HistoryEntry; game?: Game; date?: string; artwork: ArtworkIndex;
  open: (game: Game) => void; recap?: (id: number) => void;
}) {
  const time = item.start * 1000;
  return <article className="stats-history-row">
    {game ? <button className="stats-history-game" onClick={() => open(game)}>
      <ArtImage alt="" loading="lazy" still={artUrl(artwork[game.id]?.assets.icon?.thumbnail)} fallback="/brand/symbol.svg" />
      <span><small>{date ?? clock.format(time)}</small><strong>{game.title}</strong></span>
    </button> : <strong>Удалённая игра</strong>}
    <div className="stats-history-time"><b>{duration(item.seconds)}</b><small>{statuses[item.status]}
      {date && " · " + clock.format(time)}</small></div>
    <span className="stats-history-awards" title={item.awardTitles?.join(", ")}>
      {item.awardCount > 0 && <><Award /> {item.awardCount}</>}
    </span>
    {recap && item.canRecap && <button className="secondary" aria-label={"Итоги сессии " + (game?.title ?? "")}
      onClick={() => recap(item.id)}>Итоги</button>}
  </article>;
}

export function StatsHistory({ games, artwork, start, end, native, open, recap, revision }: {
  games: Game[]; artwork: ArtworkIndex; start: number; end: number; native: boolean;
  open: (game: Game) => void; recap?: (id: number) => void; revision: number;
}) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<HistoryEntry["status"] | "">("");
  const [game, setGame] = useState("");
  const lookup = useMemo(() => new Map(games.map(value => [value.id, value])), [games]);
  const ids = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase("ru");
    return needle || game ? games.filter(item => (!game || item.id === game)
      && item.title.toLocaleLowerCase("ru").includes(needle)).map(item => item.id) : undefined;
  }, [games, game, query]);
  const filter = useMemo(() => ({ start, end, status: status || undefined, games: ids }), [start, end, status, ids]);

  return <section className="stats-panel" data-material="frosted">
    <div className="stats-panel-title"><h2><Clock3 /> История сессий</h2></div>
    <div className="stats-history-filters">
      <label><Search /><input value={query} onChange={e => setQuery(e.target.value)}
        aria-label="Поиск в истории" placeholder="Название игры" /></label>
      <select aria-label="Игра в истории" value={game} onChange={e => setGame(e.target.value)}>
        <option value="">Все игры</option>{games.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
      </select>
      <select aria-label="Статус сессий" value={status} onChange={e => setStatus(e.target.value as typeof status)}>
        <option value="">Все сессии</option>{Object.entries(statuses).map(([value, title]) => <option key={value} value={value}>{title}</option>)}
      </select>
    </div>
    <HistoryFeed key={JSON.stringify(filter) + revision} filter={filter} native={native} lookup={lookup}
      artwork={artwork} open={open} recap={recap} />
  </section>;
}

function HistoryFeed({ filter, native, lookup, artwork, open, recap }: {
  filter: HistoryFilter; native: boolean; lookup: Map<string, Game>; artwork: ArtworkIndex;
  open: (game: Game) => void; recap?: (id: number) => void;
}) {
  const [history, setHistory] = useState<History>({ entries: [], next: null });
  const [problem, setProblem] = useState("");
  const [loading, setLoading] = useState(native);
  const viewport = useRef<HTMLDivElement>(null);
  const mounted = useRef(true);
  const [position, setPosition] = useState(0);
  const [height, setHeight] = useState(540);
  const rowHeight = 72;
  const start = Math.max(0, Math.floor(position / rowHeight) - 6);
  const end = Math.min(history.entries.length, Math.ceil((position + height) / rowHeight) + 6);

  useEffect(() => {
    mounted.current = true;
    if (!native) return;
    const timer = window.setTimeout(() => {
      void statistics.history(filter).then(value => { if (mounted.current) setHistory(value); })
        .catch(error => { if (mounted.current) setProblem(String(error)); })
        .finally(() => { if (mounted.current) setLoading(false); });
    }, 120);
    return () => { mounted.current = false; window.clearTimeout(timer); };
  }, [filter, native]);

  useEffect(() => {
    const node = viewport.current;
    if (!node) return;
    const observer = new ResizeObserver(() => setHeight(node.clientHeight));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  async function older() {
    if (loading || !history.next) return;
    setLoading(true);
    setProblem("");
    try {
      const page = await statistics.history({ ...filter, before: history.next });
      if (mounted.current) setHistory({ entries: [...history.entries, ...page.entries], next: page.next });
    } catch (error) {
      if (mounted.current) setProblem(String(error));
    } finally {
      if (mounted.current) setLoading(false);
    }
  }

  return <>
    <div ref={viewport} className="stats-history-scroll" aria-label="Список игровых сессий"
      onScroll={e => setPosition(e.currentTarget.scrollTop)}>
      {history.entries.length > 0 && <div style={{ height: history.entries.length * rowHeight, position: "relative" }}>
        <div style={{ position: "absolute", inset: "0 0 auto", transform: "translateY(" + start * rowHeight + "px)" }}>
          {history.entries.slice(start, end).map((item, index) => {
            const previous = history.entries[start + index - 1];
            const date = new Date(item.start * 1000);
            const group = !previous || localDate(date) !== localDate(new Date(previous.start * 1000));
            return <HistoryRow key={item.id} item={item} game={lookup.get(item.gameId)} artwork={artwork}
              date={group ? dateFull.format(date) : undefined} open={open} recap={recap} />;
          })}
        </div>
      </div>}
    </div>
    {problem && <p role="alert" className="editor-error">{problem}</p>}
    {loading && <p role="status" className="stats-muted">Загружаем сессии…</p>}
    {!loading && !problem && !history.entries.length && <p className="quiet-empty">
      <Clock3 aria-hidden="true" /> За этот период сессий по фильтрам нет.
    </p>}
    {history.next && <button className="secondary" disabled={loading} onClick={() => void older()}>Показать более ранние сессии</button>}
  </>;
}

export function AwardList({ values, lookup, open, revision }: {
  values: Earned[]; lookup: Map<string, Game>; open: (id: string) => void; revision: number;
}) {
  return <ul className="stats-awards-list">{values.map(item => {
    const rank = rarityRank(item.rarity);
    return <li key={item.id}><button type="button" onClick={() => open(item.gameId)} data-rarity={rank}>
      <AchievementIcon id={item.id} available={item.hasIcon} revision={revision} label="" />
      <span><strong>{item.title}</strong><small>
        {lookup.get(item.gameId)?.title} · {displayDate(item.date)}
      </small></span>
      {rank >= 0 && <small title={rarityLabels[rank]}>{item.rarity?.toLocaleString("ru")}%</small>}
      <ArrowUpRight />
    </button></li>;
  })}</ul>;
}

export function DayDetails({ day, native, includeAwards, lookup, artwork, open, recap, openAward, revision, more }: {
  day: LocalDay; native: boolean; includeAwards: boolean; lookup: Map<string, Game>; artwork: ArtworkIndex;
  open: (game: Game) => void; recap?: (id: number) => void; openAward: (id: string) => void; revision: number; more: () => void;
}) {
  const [details, setDetails] = useState<{ history: History; awards: Earned[] }>();
  const [problem, setProblem] = useState("");
  useEffect(() => {
    if (!native) return;
    let live = true;
    const end = day.bands[3];
    void Promise.all([statistics.history({ start: day.start, end }),
      includeAwards ? statistics.earned(day.start, end) : Promise.resolve([])])
      .then(([history, awards]) => { if (live) setDetails({ history, awards }); })
      .catch(error => { if (live) setProblem(String(error)); });
    return () => { live = false; };
  }, [day, includeAwards, native, revision]);
  return <div className="stats-day-details">
    <h3>{dateFull.format(day.date)}</h3>
    {problem && <p role="alert" className="editor-error">{problem}</p>}
    {native && !problem && !details && <p role="status">Загружаем данные дня…</p>}
    {details && <div className="stats-detail-grid">
      <section>
        <h4>Игровые сессии</h4>
        {details.history.entries.slice(0, 5).map(item => <HistoryRow key={item.id} item={item} game={lookup.get(item.gameId)}
          artwork={artwork} open={open} recap={recap} />)}
        {!details.history.entries.length && <p className="stats-muted">Игровых сессий не было.</p>}
        {details.history.entries.length > 5 && <button className="secondary" onClick={more}>Все сессии дня</button>}
      </section>
      {includeAwards && <section><h4>Достижения</h4>
        {details.awards.length ? <AwardList values={details.awards} lookup={lookup} open={openAward} revision={revision} />
          : <p className="stats-muted">Нет достижений с известной датой получения.</p>}
      </section>}
    </div>}
  </div>;
}
