import { useEffect, useState } from "react";
import type { CSSProperties } from "react";
import { Play, RotateCcw } from "lucide-react";
import type { Game, Settings } from "../lib/platform";
import { launchMillis } from "../lib/gameLaunch";
import { GameBackdrop } from "./GameBackdrop";
import { EditorDialog } from "./LibraryEditor";
import { LaunchView } from "./LaunchView";
import { useSettingsSectionActive } from "./SettingsView";

export function AppearancePreview({ game, hero, accent, settings }: {
  game: Game; hero: string; accent: string; settings: Settings;
}) {
  const [brand, setBrand] = useState(false);
  const active = useSettingsSectionActive();
  return <>
    <figure className="appearance-preview settings-preview" style={{ "--accent": accent } as CSSProperties}>
      <GameBackdrop hero={brand ? "/art/local-game.svg" : hero} fallback={game.hero}
        active={active} smooth={false} foreground live={false} parallax={settings.reducedMotion ? 0 : settings.parallax}
        parallaxDistance={7} options={{}} />
      <figcaption className="appearance-preview-title">{brand ? "Lumora" : game.title}</figcaption>
    </figure>
    <button type="button" className="secondary" onClick={() => setBrand(!brand)}>
      {brand ? "Показать фон игры" : "Показать фирменный фон"}
    </button>
  </>;
}

export type LaunchPreviewMode = "gameLaunch" | "gameReturn";

export function LaunchPreview({ kind, game, hero, logo, settings, close, sound }: {
  kind: LaunchPreviewMode; game: Game; hero: string; logo?: string; settings: Settings;
  close: () => void; sound: (mode: LaunchPreviewMode) => void;
}) {
  const [round, setRound] = useState(0);
  const [expanded, setExpanded] = useState(kind === "gameReturn");
  const value = settings.gameLaunch;
  const mode = settings.reducedMotion ? "off" : value.mode;
  const animated = mode !== "off" && (kind === "gameLaunch" || value.animateReturn);
  useEffect(() => {
    let next = 0;
    const frame = requestAnimationFrame(() => {
      next = requestAnimationFrame(() => setExpanded(kind === "gameLaunch" && animated));
    });
    return () => { cancelAnimationFrame(frame); cancelAnimationFrame(next); };
  }, [animated, kind, round]);
  const name = kind === "gameLaunch" ? "Предпросмотр запуска игры" : "Предпросмотр возвращения";
  function replay() {
    setExpanded(kind === "gameReturn" && animated);
    setRound(round + 1);
    sound(kind);
  }
  return <EditorDialog name={name} close={close} className="launch-preview-dialog">
    <div className="settings-launch-scene" data-expanded={expanded}
      data-zoom={value.zoom} style={{ "--launch-time": launchMillis[mode] + "ms" } as CSSProperties}>
      <GameBackdrop hero={hero} fallback={game.hero} active smooth={false} foreground live={false} parallax={0} options={{}} />
      <div className="settings-launch-shade" data-dim={value.dim} data-vignette={value.vignette} />
      <div className="settings-launch-sample" aria-hidden="true">
        <strong>{game.title}</strong><span><Play /> Играть</span>
      </div>
      {(expanded || kind === "gameLaunch") && <div className="settings-launch-overlay" key={round}>
        <LaunchView status={kind === "gameLaunch" ? { phase: "launching" } : { phase: "returning", sessionId: 0, counted: false }}
          game={game} logo={logo} mode={mode} centeredLogo={false} indicator={value.indicator}
          close={close} cancel={close} retry={replay} home={close} edit={close} />
      </div>}
    </div>
    <div className="dialog-controls">
      <button type="button" className="secondary" data-pad-initial onClick={replay}><RotateCcw /> Повторить</button>
    </div>
  </EditorDialog>;
}
