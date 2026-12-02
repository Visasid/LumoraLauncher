import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowUpRight, Medal, Trophy } from "lucide-react";
import { achievements, complete, displayDate, methodLabels, percent, rarityLabels, rarityRank } from "../lib/achievements";
import type { Award, Overview, Preferences, Statistics, Summary } from "../lib/achievements";
import type { Game } from "../lib/platform";
import { AchievementIcon } from "./AchievementPanel";

export function AchievementWidget({ summary, gameId, revision, showRarity, open }: {
  summary?: Summary; gameId: string; revision: number; showRarity: boolean; open: () => void;
}) {
  const [icons, setIcons] = useState<Awaited<ReturnType<typeof achievements.preview>>>([]);
  useEffect(() => {
    let mounted = true;
    if (summary?.earned) void achievements.preview(gameId).then(value => mounted && setIcons(value)).catch(() => {});
    else setIcons([]);
    return () => { mounted = false; };
  }, [gameId, revision, summary?.earned]);
  const earned = summary?.earned ?? 0;
  const total = summary?.total ?? 0;
  const completed = complete(summary);
  return (
    <button className="widget ach-widget" data-completed={completed} onClick={open}>
      <span className="widget-label">
        <Trophy className="ach-widget-trophy" /> Достижения <ArrowUpRight />
      </span>
      <span className="ach-widget-main">
        <span className="ach-widget-count"><strong>{earned}</strong> <span>/ {total}</span></span>
        {icons.length ? (
          <span className="ach-widget-icons">
            {icons.map(icon => {
              const rank = showRarity ? rarityRank(icon.rarity) : -1;
              const caption = rank < 0 ? icon.title : icon.title + " · " + rarityLabels[rank];
              return (
                <span key={icon.id} title={caption} data-rarity={rank}>
                  <AchievementIcon id={icon.id} available={icon.hasIcon} revision={revision} label={icon.title} />
                </span>
              );
            })}
          </span>
        ) : <Medal className="ach-widget-empty" aria-hidden="true" />}
      </span>
      <span className="ach-widget-footer">
        <span>{completed ? "Полностью завершена" : total ? "Получено" : "Импортировать или создать"}</span>
        {total > 0 && <strong>{percent(summary)}%</strong>}
        <progress aria-label="Прогресс достижений" max={total || 1} value={earned} />
      </span>
    </button>
  );
}

export function AchievementStatistics({ overview, games, revision, open }: {
  overview: Overview; games: Game[]; revision: number; open: (game: string) => void;
}) {
  const [stats, setStats] = useState<Statistics>();
  const [error, setError] = useState("");
  const [method, setMethod] = useState("all");
  const [period, setPeriod] = useState("week");
  useEffect(() => {
    let mounted = true;
    setError("");
    void achievements.stats(method, period).then(value => mounted && setStats(value))
      .catch(e => mounted && setError(String(e)));
    return () => { mounted = false; };
  }, [method, period, revision]);
  const rows = games.flatMap(game => {
    const summary = overview.summaries[game.id];
    return summary?.total ? [{ game, summary }] : [];
  }).sort((a, b) => percent(b.summary) - percent(a.summary) || b.summary.earned - a.summary.earned);
  const total = rows.reduce((sum, { summary }) => sum + summary.total, 0);
  const earned = rows.reduce((sum, { summary }) => sum + summary.earned, 0);
  const avg = rows.length ? Math.round(rows.reduce((sum, { summary }) => sum + 100 * summary.earned / summary.total, 0) / rows.length) : 0;
  const max = Math.max(1, ...(stats?.chart.map(point => point.count) ?? []));
  return <section className="ach-stat">
    <h2><Trophy /> Достижения</h2>
    <div className="stats-grid">
      {[["Получено / доступно", earned + " / " + total], ["Средний прогресс", avg + "%"], ["Завершено игр", rows.filter(row => complete(row.summary)).length]].map(([title, value]) =>
        <div className="stat" key={title}><small>{title}</small><strong>{value}</strong></div>)}
    </div>
    <div className="ach-stat-lists">
      {[["Наибольший прогресс", rows.filter(row => row.summary.earned > 0)], ["Близки к завершению", rows.filter(row => percent(row.summary) >= 90 && !complete(row.summary))]].map(([title, list]) =>
        <section key={String(title)}><h3>{String(title)}</h3>{(list as typeof rows).length ? <ul>{(list as typeof rows).slice(0, 6).map(({ game, summary }) =>
          <li key={game.id}><button className="secondary" onClick={() => open(game.id)}>{game.title} · {percent(summary)}%</button></li>)}</ul> : <p>Пока нет игр.</p>}</section>)}
    </div>
    <h3>История получения</h3>
    <div className="ach-controls">
      <label>Источник <select value={method} onChange={e => setMethod(e.target.value)}><option value="all">Все способы</option>
        {Object.entries(methodLabels).map(([id, title]) => <option key={id} value={id}>{title}</option>)}</select></label>
      <label>Период <select value={period} onChange={e => setPeriod(e.target.value)}><option value="day">По дням</option><option value="week">По неделям</option><option value="month">По месяцам</option></select></label>
    </div>
    {error && <p role="alert" className="ach-error">{error}</p>}
    {stats && <>
      <div className="ach-stat-lists">
        <section><h3>По способу получения</h3><ul>{stats.totals.map(({ method, earned, unknownDate }) =>
          <li key={method}>{methodLabels[method]} · {earned}{unknownDate > 0 && <small> · без даты {unknownDate}</small>}</li>)}</ul>{!stats.totals.length && <p>Пока нет полученных достижений.</p>}</section>
        {overview.preferences.rarity && <section><h3>По редкости</h3><ul>{stats.rarityCounts.slice(2).map((count, i) => <li data-rarity={i + 2} key={i}>{rarityLabels[i + 2]} · {count}</li>)}</ul></section>}
      </div>
      {stats.chart.length ? <div className="ach-chart" aria-label="Полученные достижения по времени">
        {stats.chart.map(point => <div key={point.label}><span>{point.label}</span><meter min={0} max={max} value={point.count} aria-label={point.label} /><b>{point.count}</b></div>)}
      </div> : <p>За выбранный период нет достижений с известной датой.</p>}
      <div className="ach-stat-lists">
        {overview.preferences.rarity && <section><h3>Самые редкие</h3>{stats.rarest.length ? <ul>{stats.rarest.map((item, i) => <li key={i}><strong>{item.title}</strong><small>{item.game} · {item.rarity.toLocaleString("ru-RU")}%</small></li>)}</ul> : <p>Пока нет данных.</p>}</section>}
        <section><h3>Последние полученные</h3>{stats.recent.length ? <ul>{stats.recent.map((item, i) => <li key={i}><strong>{item.title}</strong><small>{item.game} · {displayDate(item.date)}</small></li>)}</ul> : <p>Пока нет достижений с известной датой.</p>}</section>
      </div>
      <h3>История 100% прогресса</h3>
      {stats.history.length ? <ul className="ach-completion-list">{stats.history.map((item, i) => <li key={i}><strong>{item.game}</strong><small>
        {item.kind === "official" ? "Официальный список" : "С учётом настроек"} · {methodLabels[item.mode]} · {item.active ? "Актуально" : "Прежний результат"} · {displayDate(item.date)}
      </small></li>)}</ul> : <p>Завершённых игр пока нет.</p>}
    </>}
  </section>;
}

let audio: AudioContext | undefined;
function chime(rank: number, volume: number) {
  window.dispatchEvent(new CustomEvent("lumora:achievement-sound", { detail: { rank, volume } }));
  try {
    audio ??= new AudioContext();
    void audio.resume().catch(() => {});
    const start = audio.currentTime;
    const gain = audio.createGain();
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(volume / 100 * 0.09, start + 0.035);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.85);
    gain.connect(audio.destination);
    const notes = rank >= 2 ? [392, 523, 659, 784] : [523, 659, 784];
    for (const [index, frequency] of notes.entries()) {
      const tone = audio.createOscillator();
      tone.type = "sine";
      tone.frequency.value = frequency;
      tone.connect(gain);
      tone.start(start + index * 0.095);
      tone.stop(start + 0.82);
    }
    setTimeout(() => gain.disconnect(), 900);
  } catch { /* Audio is optional. */ }
}
export function AchievementToast({ awards, preferences, dismiss }: {
  awards: Award[]; preferences: Preferences; dismiss: () => void;
}) {
  const rank = Math.max(...awards.map(award => rarityRank(award.rarity)));
  useEffect(() => {
    if (preferences.sound && preferences.volume > 0) chime(rank, preferences.volume);
    const timeout = setTimeout(dismiss, preferences.toastSeconds * 1000);
    return () => clearTimeout(timeout);
  }, [awards, dismiss, preferences.sound, preferences.toastSeconds, preferences.volume, rank]);
  const award = awards.find(value => value.completed) ?? awards[0];
  const target = document.querySelector("dialog[open]:modal") ?? document.body;
  return createPortal(<div role="status" className="ach-toast" data-position={preferences.toastPosition}
    data-rarity={preferences.rarity ? rank : -1} data-effects={preferences.rareEffects} data-completed={award.completed}>
    <AchievementIcon id={award.id} />
    <div><small>{award.completed ? "Игра завершена на 100%" : "Новое достижение"}{awards.length > 1 && " · ещё " + (awards.length - 1)}</small>
      <strong>{award.title}</strong><small>{award.gameTitle}{preferences.rarity && rank >= 0 ? " · " + rarityLabels[rank] : ""}</small>
      {award.description && <p>{award.description}</p>}</div>
    <img src="/brand/symbol.svg" alt="" />
  </div>, target);
}
