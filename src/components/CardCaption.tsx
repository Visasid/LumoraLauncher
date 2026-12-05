import type { CardDisplay } from "../lib/visual";
import type { Game, Library } from "../lib/platform";
import { playTime } from "../lib/platform";
import type { Overview } from "../lib/achievements";

export function CardCaption({ game, library, display, achievements }: {
  game: Game; library: Library; display: CardDisplay; achievements?: Overview;
}) {
  const progress = achievements?.summaries[game.id];
  const kind = library.entries[game.id]?.kind;
  const seconds = library.totals[game.id]?.seconds;
  const tags = [
    display.genre && game.genre,
    display.source && (kind === "exe" ? "Локальная" : kind === "uri" ? "Магазин" : "Демо"),
    display.time && seconds != null && playTime(seconds),
  ].filter(Boolean);
  return <span className="card-caption">
    {tags.length > 0 && <small>{tags.join(" · ")}</small>}
    {display.titles !== "hidden" && <b>{game.title}</b>}
    {display.progress && achievements?.preferences.cardProgress && progress && progress.total > 0 &&
      <progress className="achievement-progress ach-card-progress" aria-label="Прогресс достижений"
        title={`${progress.earned} / ${progress.total} достижений`} max={progress.total} value={progress.earned} />}
  </span>;
}
