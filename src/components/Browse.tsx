import {
  ArrowUpRight,
  Clock3,
  FolderHeart,
  Heart,
  LibraryBig,
} from "lucide-react";
import type { Game } from "../lib/platform";
export function Browse({
  section,
  games,
  query,
  favoritesOnly,
  setFavoritesOnly,
  open,
  favorite,
}: {
  section: "library" | "collections" | "stats";
  games: Game[];
  query: string;
  favoritesOnly: boolean;
  setFavoritesOnly: (v: boolean) => void;
  open: (g: Game) => void;
  favorite: (g: Game) => void;
}) {
  const favs = games.filter((g) => g.favorite);
  if (section === "stats")
    return (
      <section className="page">
        <p className="eyebrow">
          <Clock3 /> Игровая активность
        </p>
        <h1>Статистика</h1>
        <div className="stats-grid">
          {[
            ["Общее время", "0 ч"],
            ["Игровые сессии", "0"],
            ["Игры в библиотеке", games.length],
          ].map(([label, value]) => (
            <div className="stat" key={label}>
              <small>{label}</small>
              <strong>{value}</strong>
            </div>
          ))}
        </div>
        <h2>История запусков</h2>
        <div className="empty">
          <Clock3 />
          <h3>Сессий пока нет</h3>
          <p>Демонстрационные игры не записывают игровое время.</p>
        </div>
      </section>
    );
  const collection = section === "collections";
  const filtered = (collection || favoritesOnly ? favs : games).filter((g) =>
    (g.title + " " + g.genre + " " + g.subtitle)
      .toLocaleLowerCase()
      .includes(query.trim().toLocaleLowerCase()),
  );
  return (
    <section className="page">
      <p className="eyebrow">
        {collection ? <FolderHeart /> : <LibraryBig />} Личная библиотека
      </p>
      <h1>{collection ? "Коллекции" : "Библиотека"}</h1>
      {collection ? (
        <h2>
          <Heart /> Избранное <small>{favs.length}</small>
        </h2>
      ) : (
        <div className="filters segmented">
          <button
            aria-pressed={!favoritesOnly}
            onClick={() => setFavoritesOnly(false)}
          >
            Все игры · {games.length}
          </button>
          <button
            aria-pressed={favoritesOnly}
            onClick={() => setFavoritesOnly(true)}
          >
            Избранное · {favs.length}
          </button>
        </div>
      )}
      {filtered.length ? (
        <div className="library-grid">
          {filtered.map((g) => (
            <article key={g.id}>
              <button className="poster" onClick={() => open(g)}>
                <img loading="lazy" src={g.hero} alt="" />
                <span>
                  <small>{g.genre}</small>
                  <b>{g.title}</b>
                </span>
                <ArrowUpRight />
              </button>
              <button
                className="fav"
                aria-label={"Избранное: " + g.title}
                aria-pressed={g.favorite}
                onClick={() => favorite(g)}
              >
                <Heart fill={g.favorite ? "currentColor" : "none"} />
              </button>
            </article>
          ))}
        </div>
      ) : (
        <div className="empty">
          <FolderHeart />
          <h3>{query ? "Ничего не найдено" : "Здесь появятся любимые игры"}</h3>
          <p>
            {query
              ? "Попробуйте другое название или жанр."
              : "Нажмите сердечко на обложке в библиотеке."}
          </p>
        </div>
      )}
    </section>
  );
}
