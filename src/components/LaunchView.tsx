import { useEffect, useRef, useState } from "react";
import { AlertCircle, Gamepad2, House, Play, Settings2, Trophy, X } from "lucide-react";
import { motion } from "motion/react";
import { appDate, playTime } from "../lib/platform";
import type { Game, Startup } from "../lib/platform";
import type { LaunchPreferences, LaunchStatus, Recap } from "../lib/gameLaunch";
import { rarityLabels, rarityRank } from "../lib/achievements";
import type { Preferences } from "../lib/achievements";
import { playAchievementCue } from "./AchievementWidgets";
import { AchievementIcon } from "./AchievementPanel";
import { ArtImage } from "./ArtImage";

interface StatusProps {
  status: LaunchStatus | { phase: "launching" };
  game: Game;
  logo?: string;
  mode: Startup;
  centeredLogo: boolean;
  indicator: boolean;
  cancel: () => void;
  retry: () => void;
  edit: () => void;
  close: () => void;
  home: () => void;
}

export function LaunchView({ status, game, logo, mode, centeredLogo, indicator, cancel, retry, edit, close, home }: StatusProps) {
  const [broken, setBroken] = useState("");
  const failed = status.phase === "failed";
  const waiting = status.phase === "launching" || status.phase === "waitingForProcess";
  const held = status.phase === "running" || status.phase === "returning";
  if (held && mode === "off") return null;
  if (waiting || held) {
    return (
      <div className="launch-view" data-mode={mode} data-centered-logo={centeredLogo}>
        {mode !== "off" && !centeredLogo && (
          <div className={"launch-title wordmark " + game.wordmark}>
            {logo && logo !== broken
              ? <img src={logo} alt={game.title} onError={() => setBroken(logo)} /> : game.title}
          </div>
        )}
        {waiting && <div className="launch-status" role="status">
          {indicator && <span className="launch-indicator"><img src="/brand/symbol.svg" alt="" /></span>}
          <span>
            <strong>Запуск…</strong>
            {status.phase === "waitingForProcess" && <small>Ожидаем игровой процесс</small>}
          </span>
        </div>}
        {status.phase === "waitingForProcess" &&
          <button className="secondary" onClick={cancel}>Отменить ожидание</button>}
        {status.phase === "running" && (
          <button className="secondary launch-home" data-pad-initial onClick={home}>
            <House /> На главную
          </button>
        )}
      </div>
    );
  }
  const message = failed ? status.message : status.phase === "cancelled"
    ? "Ожидание игрового процесса отменено."
    : "Ссылка отправлена магазину. Для отслеживания процесса можно указать EXE игры.";
  return (
    <aside className="notice launch-notice" role={failed ? "alert" : "status"}>
      <AlertCircle />
      <div>
        <strong>{failed ? "Не удалось запустить «" + game.title + "»" : game.title}</strong>
        <p>{message}</p>
        {failed && <div className="launch-notice-actions">
          <button className="secondary" onClick={retry}><Play /> Повторить</button>
          <button className="secondary" onClick={edit}><Settings2 /> Настройки игры</button>
        </div>}
      </div>
      <button aria-label="Закрыть сообщение о запуске" onClick={close}><X /></button>
    </aside>
  );
}

export function SessionRecap({ recap, title, cover, fallback, accent, smooth, automatic,
  achievementPreferences, openAchievements, close }: {
  recap: Recap; title: string; cover?: string; fallback: string; accent: string;
  smooth: boolean; automatic: boolean; achievementPreferences?: Preferences;
  openAchievements: () => void; close: () => void;
}) {
  const sounded = useRef(-2);
  useEffect(() => {
    if (!automatic || !recap.awards.length || !achievementPreferences?.sound) return;
    const rank = Math.max(...recap.awards.map(award => rarityRank(award.rarity)));
    const priority = recap.completed ? 5 : rank;
    if (sounded.current >= priority) return;
    sounded.current = priority;
    playAchievementCue(rank, achievementPreferences.volume, recap.completed);
  }, [achievementPreferences, automatic, recap]);
  const progress = recap.total ? Math.min(100, recap.earnedAfter / recap.total * 100) : 0;
  return (
    <motion.aside className="session-recap" aria-label="Итоги игровой сессии"
      style={{ "--widget-accent": accent } as React.CSSProperties}
      data-completed={recap.completed}
      initial={smooth ? { opacity: 0, y: 14 } : false} animate={{ opacity: 1, y: 0 }}>
      <header>
        <img src="/brand/symbol.svg" alt="" />
        <strong>{automatic ? "С возвращением!" : "Итоги игровой сессии"}</strong>
        <button onClick={close} aria-label="Закрыть итоги"><X /></button>
      </header>
      <div className="recap-game">
        <ArtImage still={cover} fallback={fallback} alt="" />
        <div>
          <h2>{title}</h2>
          <time>{appDate(recap.endedAt)}</time>
        </div>
      </div>
      <dl className="recap-times">
        <div><dt>В этой сессии</dt><motion.dd initial={smooth ? { opacity: 0.4, y: 5 } : false}
          animate={{ opacity: 1, y: 0 }}>{playTime(recap.seconds)}</motion.dd></div>
        <div><dt>Всего на момент выхода</dt><motion.dd initial={smooth ? { opacity: 0.4, y: 5 } : false}
          animate={{ opacity: 1, y: 0 }}>{playTime(recap.totalSeconds)}</motion.dd></div>
      </dl>
      {recap.awards.length > 0 && (
        <section className="recap-awards" aria-label="Достижения в этой сессии">
          <h3><Trophy /> {recap.completed ? "Игра завершена на 100%" : "Новые достижения"} <b>+{recap.awards.length}</b></h3>
          {recap.total > 0 && (
            <div className="recap-progress">
              <div aria-hidden="true"><motion.i
                initial={smooth ? { width: Math.min(100, recap.earnedBefore / recap.total * 100) + "%" } : false}
                animate={{ width: progress + "%" }} transition={{ duration: smooth ? 0.54 : 0 }}
              /></div>
              <motion.span key={recap.earnedAfter} initial={smooth ? { opacity: 0.45 } : false}
                animate={{ opacity: 1 }}>{recap.earnedBefore} → {recap.earnedAfter} / {recap.total}</motion.span>
            </div>
          )}
          <ul>
            {recap.awards.map(award => {
              const rank = rarityRank(award.rarity);
              return <li key={award.id} data-rarity={achievementPreferences?.rarity ? rank : -1}>
                <AchievementIcon id={award.id} available={award.hasIcon} />
                <span><strong>{award.title}</strong>
                  {achievementPreferences?.rarity && rank >= 0 && <small>{rarityLabels[rank]}</small>}</span>
              </li>;
            })}
          </ul>
        </section>
      )}
      {(recap.syncing || recap.syncError) && <small className="recap-sync" role="status">
        {recap.syncError ? "Steam временно недоступен. Итоги можно посмотреть позже в статистике." : "Lumora уточняет достижения Steam…"}
      </small>}
      {recap.manual && <button className="secondary" onClick={openAchievements}><Trophy /> Открыть достижения</button>}
    </motion.aside>
  );
}

export function LaunchSettings({ value, change, preview }: {
  value: LaunchPreferences; change: (next: LaunchPreferences) => void;
  preview: (which: "gameLaunch" | "gameReturn") => void;
}) {
  const modes = [["full", "Полная"], ["fast", "Ускоренная"], ["off", "Без анимации"]] as const;
  const switches = [
    ["animateReturn", "Анимация возвращения"],
    ["zoom", "Приближение фона"],
    ["dim", "Затемнение фона"],
    ["vignette", "Виньетка"],
    ["indicator", "Фирменный индикатор запуска"],
    ["launchSound", "Звук запуска игры"],
    ["returnSound", "Звук возвращения из игры"],
    ["minimize", "Свернуть Lumora после обнаружения игры"],
    ["autoOpen", "Открывать Lumora после завершения игры"],
    ["showRecaps", "Показывать итоги игровой сессии"],
  ] as const;
  return (
    <div className="settings-panel">
      <h2><Gamepad2 /> Запуск игр</h2>
      <div className="setting">
        <span>Анимация запуска игры</span>
        <div className="segmented" role="group" aria-label="Анимация запуска игры">
          {modes.map(([mode, label]) => <button key={mode} aria-pressed={value.mode === mode}
            onClick={() => change({ ...value, mode })}>{label}</button>)}
        </div>
      </div>
      {switches.map(([key, label]) => <label key={key} className="setting">
        <span>{label}</span><input type="checkbox" className="switch" checked={value[key]}
          onChange={event => change({ ...value, [key]: event.target.checked })} />
      </label>)}
      {([["launchVolume", "Громкость запуска игры"], ["returnVolume", "Громкость возвращения"]] as const).map(([key, label]) =>
        <label className="setting" key={key}>
          <span>{label}</span>
          <span className="inline"><input type="range" min="0" max="100" value={value[key]}
            onChange={event => change({ ...value, [key]: event.target.valueAsNumber })} />{value[key]}%</span>
        </label>)}
      <label className="setting">
        <span>Время отображения итогов</span>
        <span className="inline"><input type="range" min="5" max="120" value={value.recapSeconds}
          onChange={event => change({ ...value, recapSeconds: event.target.valueAsNumber })} />{value.recapSeconds} с</span>
      </label>
      <label className="setting">
        <span>Время ожидания игрового процесса</span>
        <span className="inline"><input type="range" min="5" max="300" step="5" value={value.timeout}
          onChange={event => change({ ...value, timeout: event.target.valueAsNumber })} />{value.timeout} с</span>
      </label>
      <div className="dialog-controls">
        <button className="secondary" onClick={() => preview("gameLaunch")}><Play /> Прослушать запуск</button>
        <button className="secondary" onClick={() => preview("gameReturn")}><Play /> Прослушать возвращение</button>
      </div>
    </div>
  );
}
