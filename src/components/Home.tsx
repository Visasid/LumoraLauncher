import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { statuses } from "./SteamImport";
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
import type { Game, Library } from "../lib/platform";
import type { CardDisplay } from "../lib/visual";
import { CardCaption } from "./CardCaption";
import { playTime } from "../lib/platform";
import { artUrl } from "../lib/artwork";
import type { ArtworkIndex } from "../lib/artwork";
import type { Settings } from "../lib/platform";
import { ArtImage } from "./ArtImage";
import { GameIcon } from "./GameIcon";
import { complete } from "../lib/achievements";
import type { Overview } from "../lib/achievements";
import type { Appearance } from "../lib/appearance";
import type { ReactNode } from "react";

const visibleSlots = 8;

export function HomeSlots({ games }: { games: number }) {
  return Array.from({ length: Math.max(0, visibleSlots - games) }, (_, index) => (
    <span className="tile-slot" key={index} aria-hidden="true">
      <img src="/brand/symbol.svg" alt="" draggable={false} />
    </span>
  ));
}

export interface HomeProps {
  games: Game[];
  library: Library;
  display: CardDisplay;
  carousel: Settings["visual"]["carousel"];
  carouselScale: number;
  artwork: ArtworkIndex;
  coverMotion: Settings["coverMotion"];
  game: Game;
  widgets: boolean;
  gamepad?: boolean;
  smooth: boolean;
  select: (id: string) => void;
  panorama: () => void;
  details: (game: Game) => void;
  playable: boolean;
  playing: boolean;
  launching?: boolean;
  seconds: number;
  count: number;
  menu: (game: Game, event: MouseEvent) => void;
  favorites: () => void;
  achievements?: Overview;
  achievementWidget?: ReactNode;
  gamepadAchievements?: () => void;
  appearance?: Appearance;
  launchScene?: "enter" | "prepare" | "reveal";
}
export function Home({
  games,
  library,
  display,
  carousel,
  carouselScale,
  artwork,
  coverMotion,
  game,
  widgets,
  gamepad,
  smooth,
  select,
  panorama,
  details,
  playable,
  playing,
  launching,
  seconds,
  count,
  menu,
  favorites,
  achievements,
  achievementWidget,
  gamepadAchievements,
  appearance,
  launchScene,
}: HomeProps) {
  const strip = useRef<HTMLDivElement>(null);
  const word = useRef<HTMLSpanElement>(null);
  const index = games.findIndex((g) => g.id === game.id);
  const art = artwork[game.id]?.assets;
  const [invalidLogo, setInvalidLogo] = useState("");
  const logo = artUrl(art?.logo?.file);
  const favoriteCount = games.filter((g) => g.favorite).length;
  useLayoutEffect(() => {
    const node = word.current;
    if (!node || !launchScene || launchScene === "reveal") return;
    const measure = (element: HTMLSpanElement) => {
      // Read the original layout before applying the transform to the same element.
      const transform = element.style.transform;
      element.style.transition = "none";
      element.style.transform = "none";
      const box = element.getBoundingClientRect();
      const inheritedScale = (appearance?.logoSize ?? 100) / 100;
      const ratio = Math.min(1.38, innerWidth * 0.83 / Math.max(box.width, 1), innerHeight * 0.31 / Math.max(box.height, 1));
      element.style.setProperty("--launch-x", (innerWidth / 2 - box.left - box.width / 2) / inheritedScale + "px");
      element.style.setProperty("--launch-y", (innerHeight * 0.45 - box.top - box.height / 2) / inheritedScale + "px");
      element.style.setProperty("--launch-scale", String(ratio));
      element.style.transform = transform;
      element.style.transition = "";
    };
    // The inactive transform is the start frame for the flight.
    const frame = requestAnimationFrame(() => measure(node));
    const fit = () => measure(node);
    window.addEventListener("resize", fit);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", fit);
    };
  }, [appearance?.logoSize, game.id, invalidLogo, launchScene, logo]);
  useEffect(() => {
    const node = strip.current;
    node?.querySelector('[aria-pressed="true"]')?.scrollIntoView({
      block: "nearest",
      inline: "nearest",
      behavior: smooth ? "smooth" : "instant",
    });
  }, [game.id, index, smooth, carousel, carouselScale, gamepad]);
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
    <main className="home" inert={Boolean(launchScene)}>
      <section className="rail" data-pad-region="rail" aria-label="Карусель игр">
        <button
          className="rail-arrow"
          aria-label="Предыдущая игра"
          onClick={() => step(-1)}
        >
          <ChevronLeft />
        </button>
        <div className="strip" ref={strip} data-carousel={carousel}
          style={{ "--tile-scale": carouselScale / 100 } as React.CSSProperties}>
          {games.map((g) => {
            const art = artwork[g.id]?.assets;
            const cover = carousel === "poster" ? art?.grid ?? art?.wide : art?.wide ?? art?.grid;
            const caption = <CardCaption game={g} library={library} display={display} achievements={achievements} />;
            const tile = (
              <button
                key={g.id}
                className="tile"
                title={carousel === "wide" ? undefined : g.title}
                data-titles={display.titles}
                aria-label={g.title}
                data-pad-game={g.id}
                data-pad-id={"rail-" + g.id}
                data-completed={achievements?.preferences.frames && complete(achievements.summaries[g.id])}
                aria-pressed={g.id === game.id}
                onClick={() => select(g.id)}
                onFocus={gamepad ? () => select(g.id) : undefined}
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
                {carousel === "icon" ? <GameIcon game={g} artwork={artwork} /> : <ArtImage
                  still={artUrl(cover?.thumbnail)}
                  motion={artUrl(cover?.animation)}
                  fallback={g.cover}
                  animateCover={
                    coverMotion === "visible" ||
                    (coverMotion === "selected" && g.id === game.id)
                  }
                  alt=""
                  draggable={false}
                />}
                {carousel !== "icon" && art?.icon && (
                  <img
                    className="art-card-icon"
                    src={artUrl(art.icon.thumbnail)}
                    alt=""
                    onError={(e) => (e.currentTarget.hidden = true)}
                  />
                )}
                {display.titles !== "below" && caption}
                {display.completed && achievements?.preferences.frames && complete(achievements.summaries[g.id]) &&
                  <img className="ach-cover-mark" src="/brand/symbol.svg" alt="Завершено на 100%" />}
                {display.favorite && g.favorite && (
                  <Heart className="tile-heart" fill="currentColor" />
                )}
              </button>
            );
            return display.titles === "below" ? <div key={g.id} className="home-tile-item">{tile}{caption}</div> : tile;
          })}
          <HomeSlots games={games.length} />
        </div>
        <button
          className="rail-arrow"
          aria-label="Следующая игра"
          onClick={() => step(1)}
        >
          <ChevronRight />
        </button>
      </section>
      <section className="hero-copy" key={game.id} data-pad-region="hero" data-center-logo={appearance?.centerLogo}>
        <div className="genre">
          <span /> {game.genre}
        </div>
        <h1 className={"wordmark " + game.wordmark} style={{
          scale: (appearance?.logoSize ?? 100) / 100,
        }}>
          <span className="wordmark-content" ref={word}>
            {logo && logo !== invalidLogo ? (
              <img className="game-logo" src={logo} alt={game.title}
                onError={() => setInvalidLogo(logo)} />
            ) : game.title}
          </span>
        </h1>
        <div className="ornament" aria-hidden="true">
          <i />◆<i />
        </div>
        <p className="hero-desc">{game.description}</p>
        <div className="hero-actions">
          <button
            className={"primary " + (!playable ? "demo-play" : "")}
            data-pad-id="hero-play"
            disabled={!playable || playing || launching}
            title={playable ? undefined : "У демо-игры нет исполняемого файла"}
            onClick={() => details(game)}
          >
            <Play fill="currentColor" /> {playing ? "В игре" : launching ? "Запуск…" : "Играть"}
          </button>
          <button
            className="secondary"
            data-pad-id="hero-panorama"
            onClick={panorama}
            aria-label="Открыть панораму"
          >
            <Expand /> Панорама
          </button>
          <button
            className="secondary more"
            data-pad-id="hero-actions"
            aria-label="Действия с игрой"
            onClick={(e) => menu(game, e)}
          >
            <Ellipsis />
          </button>
          {gamepad && gamepadAchievements && <button className="secondary" data-pad-id="hero-achievements" onClick={gamepadAchievements}>
            Достижения
          </button>}
        </div>
        <div className="meta">
          <span>
            <Monitor />{" "}
            {library.steam?.[game.id] ? "Steam · " + statuses[library.steam[game.id].status]
              : playable ? "Добавлена пользователем" : "Демо · запуск недоступен"}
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
      <div className="dots" data-pad-skip={gamepad ? "" : undefined} aria-label="Быстрый выбор игры">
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
