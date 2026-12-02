import { useEffect, useRef, useState } from "react";
import type { MouseEvent } from "react";
import {
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Ellipsis,
  Expand,
  Heart,
  Images,
  Layers3,
  Monitor,
  Play,
} from "lucide-react";
import type { Game } from "../lib/platform";
import { playTime } from "../lib/platform";
import { artUrl } from "../lib/artwork";
import type { ArtworkIndex } from "../lib/artwork";
import type { Settings } from "../lib/platform";
import { ArtImage } from "./ArtImage";
import { complete } from "../lib/achievements";
import type { Overview } from "../lib/achievements";
import type { Appearance } from "../lib/appearance";
import type { ReactNode } from "react";

export interface HomeProps {
  games: Game[];
  artwork: ArtworkIndex;
  coverMotion: Settings["coverMotion"];
  game: Game;
  widgets: boolean;
  smooth: boolean;
  select: (id: string) => void;
  panorama: () => void;
  details: (game: Game) => void;
  playable: boolean;
  playing: boolean;
  seconds: number;
  count: number;
  menu: (game: Game, event: MouseEvent) => void;
  favorites: () => void;
  achievements?: Overview;
  achievementWidget?: ReactNode;
  appearance?: Appearance;
}
export function Home({
  games,
  artwork,
  coverMotion,
  game,
  widgets,
  smooth,
  select,
  panorama,
  details,
  playable,
  playing,
  seconds,
  count,
  menu,
  favorites,
  achievements,
  achievementWidget,
  appearance,
}: HomeProps) {
  const strip = useRef<HTMLDivElement>(null);
  const index = games.findIndex((g) => g.id === game.id);
  const art = artwork[game.id]?.assets;
  const [invalidLogo, setInvalidLogo] = useState("");
  const logo = artUrl(art?.logo?.file);
  const favoriteCount = games.filter((g) => g.favorite).length;
  useEffect(() => {
    const node = strip.current;
    node?.querySelector('[aria-pressed="true"]')?.scrollIntoView({
      block: "nearest",
      inline: "nearest",
      behavior: smooth ? "smooth" : "instant",
    });
  }, [game.id, smooth]);
  useEffect(() => {
    const node = strip.current;
    function wheel(e: WheelEvent) {
      if (
        !node ||
        Math.abs(e.deltaX) > Math.abs(e.deltaY) ||
        node.scrollWidth <= node.clientWidth
      )
        return;
      e.preventDefault();
      node.scrollLeft += e.deltaY;
    }
    node?.addEventListener("wheel", wheel, { passive: false });
    return () => node?.removeEventListener("wheel", wheel);
  }, []);
  const step = (offset: number) =>
    select(games[(index + offset + games.length) % games.length].id);
  return (
    <main className="home">
      <section className="rail" aria-label="Карусель игр">
        <button
          className="rail-arrow"
          aria-label="Предыдущая игра"
          onClick={() => step(-1)}
        >
          <ChevronLeft />
        </button>
        <div className="strip" ref={strip}>
          {games.map((g) => {
            const art = artwork[g.id]?.assets;
            const cover = art?.wide ?? art?.grid;
            return (
              <button
                key={g.id}
                className="tile"
                data-completed={achievements?.preferences.frames && complete(achievements.summaries[g.id])}
                aria-pressed={g.id === game.id}
                onClick={() => select(g.id)}
                onDoubleClick={() => details(g)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    select(g.id);
                    details(g);
                  }
                }}
                onContextMenu={(e) => menu(g, e)}
              >
                <ArtImage
                  still={artUrl(cover?.thumbnail)}
                  motion={artUrl(cover?.animation)}
                  fallback={g.cover}
                  animateCover={
                    coverMotion === "visible" ||
                    (coverMotion === "selected" && g.id === game.id)
                  }
                  alt=""
                  draggable={false}
                />
                {art?.icon && (
                  <img
                    className="art-card-icon"
                    src={artUrl(art.icon.thumbnail)}
                    alt=""
                    onError={(e) => (e.currentTarget.hidden = true)}
                  />
                )}
                <b>{g.title}</b>
                {achievements?.preferences.frames && complete(achievements.summaries[g.id]) &&
                  <img className="ach-cover-mark" src="/brand/symbol.svg" alt="Завершено на 100%" />}
                {g.favorite && (
                  <Heart className="tile-heart" fill="currentColor" />
                )}
              </button>
            );
          })}
        </div>
        <button
          className="rail-arrow"
          aria-label="Следующая игра"
          onClick={() => step(1)}
        >
          <ChevronRight />
        </button>
      </section>
      <section className="hero-copy" key={game.id} data-center-logo={appearance?.centerLogo}>
        <div className="genre">
          <span /> {game.genre}
        </div>
        <h1 className={"wordmark " + game.wordmark} style={{
          scale: (appearance?.logoSize ?? 100) / 100,
        }}>
          {logo && logo !== invalidLogo ? (
            <img
              className="game-logo"
              src={logo}
              alt={game.title}
              onError={() => setInvalidLogo(logo)}
            />
          ) : (
            game.title
          )}
        </h1>
        <div className="ornament" aria-hidden="true">
          <i />◆<i />
        </div>
        <p className="hero-desc">{game.description}</p>
        <div className="hero-actions">
          <button
            className={"primary " + (!playable ? "demo-play" : "")}
            disabled={!playable || playing}
            title={playable ? undefined : "У демо-игры нет исполняемого файла"}
            onClick={() => details(game)}
          >
            <Play fill="currentColor" /> {playing ? "В игре" : "Играть"}
          </button>
          <button
            className="secondary"
            onClick={panorama}
            aria-label="Открыть панораму"
          >
            <Expand /> Панорама
          </button>
          <button
            className="secondary more"
            aria-label="Действия с игрой"
            onClick={(e) => menu(game, e)}
          >
            <Ellipsis />
          </button>
        </div>
        <div className="meta">
          <span>
            <Monitor />{" "}
            {playable ? "Добавлена пользователем" : "Демо · запуск недоступен"}
          </span>
          <span>
            <Play /> {count ? "Запусков: " + count : "Нет запусков"}
          </span>
        </div>
      </section>
      {widgets && (
        <div className={"widgets" + (achievementWidget ? " with-achievements" : "")}>
          {achievementWidget}
          <button className="widget fav-widget" onClick={favorites}>
            <span className="widget-label">
              <Heart /> Избранное <ArrowUpRight />
            </span>
            <span className="widget-body">
              <span>
                <strong>{favoriteCount}</strong>
                <small>из {games.length} игр в библиотеке</small>
              </span>
              <span className="mini-covers" aria-hidden="true">
                {(favoriteCount ? games.filter((g) => g.favorite) : games)
                  .slice(0, 3)
                  .map((g) => (
                    <ArtImage
                      key={g.id}
                      still={artUrl(
                        (
                          artwork[g.id]?.assets.wide ??
                          artwork[g.id]?.assets.grid
                        )?.thumbnail,
                      )}
                      fallback={g.cover}
                      alt=""
                    />
                  ))}
              </span>
            </span>
          </button>
          <div className="widget">
            <span className="widget-label">
              <Clock3 /> Время в игре
            </span>
            <span className="widget-body">
              <span>
                <strong>{playTime(seconds)}</strong>
                <small>
                  {count
                    ? "Игровых сессий: " + count
                    : "Игровых сессий пока нет"}
                </small>
              </span>
              <Layers3 className="quiet-icon" />
            </span>
          </div>
          <button className="widget art-widget" onClick={panorama}>
            <ArtImage
              still={artUrl(art?.hero?.thumbnail)}
              fallback={game.cover}
              alt=""
            />
            <span className="widget-label">
              <Images /> Арт игры <ArrowUpRight />
            </span>
            <span className="art-title">{game.subtitle}</span>
          </button>
        </div>
      )}
      <div className="dots" aria-label="Быстрый выбор игры">
        {games.map((g) => (
          <button
            key={g.id}
            aria-label={"Выбрать " + g.title}
            aria-current={g.id === game.id ? "true" : undefined}
            onClick={() => select(g.id)}
          />
        ))}
      </div>
    </main>
  );
}
