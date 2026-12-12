import { useState } from "react";
import type { Game } from "../lib/platform";
import { artUrl, type ArtworkIndex } from "../lib/artwork";

export function GameIcon({ game, artwork }: { game: Game; artwork: ArtworkIndex }) {
  const icon = artwork[game.id]?.assets.icon;
  const [failed, setFailed] = useState<string[]>([]);
  const src = [artUrl(icon?.thumbnail), artUrl(icon?.file)].find(url => url && !failed.includes(url));
  if (src) return <img className="game-icon" alt="" loading="lazy" draggable={false} src={src}
    onError={() => setFailed(old => [...old, src])} />;
  const initials = game.title.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join("");
  return <span className="game-icon" aria-hidden="true"
    style={{ background: `linear-gradient(145deg, color-mix(in srgb, ${game.accent} 45%, #18172b), #121323)` }}>
    {initials.toUpperCase()}
  </span>;
}
