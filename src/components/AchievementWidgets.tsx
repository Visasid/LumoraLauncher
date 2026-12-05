import { useEffect, useState } from "react";
import type { CSSProperties } from "react";
import { createPortal } from "react-dom";
import { ArrowUpRight, Medal, Trophy } from "lucide-react";
import { achievements, complete, percent, rarityLabels, rarityRank } from "../lib/achievements";
import type { Award, Preferences, Summary } from "../lib/achievements";
import { AchievementIcon } from "./AchievementPanel";
import { audio } from "../lib/audio";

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
        <progress className="achievement-progress" aria-label="Прогресс достижений" max={total || 1} value={earned} />
      </span>
    </button>
  );
}

export function playAchievementCue(rank: number, volume: number, completed: boolean) {
  window.dispatchEvent(new CustomEvent("lumora:achievement-sound", { detail: { rank, volume } }));
  const cue = completed ? "gameCompletion" : rank >= 4 ? "legendaryAchievement"
    : rank === 3 ? "epicAchievement" : rank === 2 ? "rareAchievement" : "achievement";
  if (!document.hidden) void audio.cue(cue, volume).catch(() => {});
}
export function AchievementToast({ awards, preferences, glass, glassStyle, foreground, dismiss, preview = false }: {
  awards: Award[]; preferences: Preferences; glass: boolean; glassStyle: CSSProperties; foreground: boolean; dismiss: () => void;
  preview?: boolean;
}) {
  const rank = Math.max(...awards.map(award => rarityRank(award.rarity)));
  const award = awards.find(value => value.completed) ?? awards[0];
  useEffect(() => {
    if (preferences.sound && preferences.volume > 0) playAchievementCue(rank, preferences.volume, award.completed);
    const timeout = setTimeout(dismiss, preferences.toastSeconds * 1000);
    return () => clearTimeout(timeout);
  }, [award.completed, awards, dismiss, preferences.sound, preferences.toastSeconds, preferences.volume, rank]);
  const target = document.querySelector("dialog[open]:modal") ?? document.body;
  return createPortal(<div role="status" className={"ach-toast" + (glass ? " glass" : "")}
    data-position={preferences.toastPosition} data-glass={glass} data-glass-active={foreground} style={glassStyle}
    data-rarity={preferences.rarity ? rank : -1} data-effects={preferences.rareEffects} data-completed={award.completed}>
    <AchievementIcon id={award.id} available={!preview} />
    <div><small>{award.completed ? "Игра завершена на 100%" : "Новое достижение"}{awards.length > 1 && " · ещё " + (awards.length - 1)}</small>
      <strong>{award.title}</strong><small>{award.gameTitle}{preferences.rarity && rank >= 0 ? " · " + rarityLabels[rank] : ""}</small>
      {award.description && <p>{award.description}</p>}</div>
    <img src="/brand/symbol.svg" alt="" />
  </div>, target);
}
