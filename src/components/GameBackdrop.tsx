import { useEffect, useState } from "react";
import type { CSSProperties } from "react";
import { AnimatePresence, motion, useSpring } from "motion/react";
import type { Appearance } from "../lib/appearance";
import { Atmosphere, grading } from "../atmosphere/Scene";
import type { Scene } from "../atmosphere/model";

interface Props {
  scene?: Scene | null;
  replay?: number;
  hero: string;
  fallback: string;
  animation?: string;
  video?: string;
  active: boolean;
  smooth: boolean;
  foreground: boolean;
  live: boolean;
  parallax: number;
  parallaxDistance?: number;
  options: Appearance;
}

export function GameBackdrop({ hero, fallback, animation, video, active, smooth, foreground, live, parallax, parallaxDistance = 16, options, scene = null, replay }: Props) {
  const x = useSpring(0, { stiffness: 80, damping: 21 });
  const y = useSpring(0, { stiffness: 80, damping: 21 });
  const [failed, setFailed] = useState("");
  const [failedVideo, setFailedVideo] = useState("");
  const [failedAnimation, setFailedAnimation] = useState("");
  const [ready, setReady] = useState("");
  const still = failed === hero ? fallback : hero;
  const moving = video && video !== failedVideo ? video : animation !== failedAnimation ? animation : undefined;
  const play = live && foreground && active && !document.hidden ? moving : undefined;
  useEffect(() => {
    if (!play) return;
    const timer = window.setTimeout(() => setReady(play), 250);
    return () => {
      window.clearTimeout(timer);
      setReady("");
    };
  }, [play]);

  useEffect(() => {
    if (!parallax || !foreground || !active) {
      x.jump(0);
      y.jump(0);
      return;
    }
    const distance = parallax / 100 * parallaxDistance;
    function move(event: PointerEvent) {
      if (event.pointerType !== "mouse") return;
      x.set((event.clientX / window.innerWidth * 2 - 1) * distance);
      y.set((event.clientY / window.innerHeight * 2 - 1) * distance * 0.65);
    }
    function reset() { x.set(0); y.set(0); }
    window.addEventListener("pointermove", move, { passive: true });
    document.documentElement.addEventListener("pointerleave", reset);
    return () => {
      window.removeEventListener("pointermove", move);
      document.documentElement.removeEventListener("pointerleave", reset);
      reset();
    };
  }, [parallax, parallaxDistance, foreground, active, x, y]);

  return <div className="backdrop" aria-hidden="true">
    <motion.div className="backdrop-position" style={{ x, y }}>
      <div className="backdrop-media" style={{
        filter: grading(scene),
        transform: `scale(${(options.zoom ?? 100) / 100 + (parallax > 0 ? 0.05 : 0)})`,
        "--hero-position": `${options.backgroundX ?? 65}% ${options.backgroundY ?? 46}%`,
      } as CSSProperties}>
        <AnimatePresence initial={false}>
          {active && still !== failed && <motion.img
            key={still} src={still} alt="" onError={() => setFailed(still)}
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            transition={{ duration: smooth ? 0.34 : 0 }}
          />}
        </AnimatePresence>
        {play && ready === play && (play === video ? <video
          key={play} src={play} className="live-backdrop" autoPlay muted loop playsInline
          onPlaying={event => event.currentTarget.classList.add("live-backdrop-visible")}
          onError={() => setFailedVideo(play)}
        /> : <img key={play} src={play} className="live-backdrop" alt=""
          onLoad={event => event.currentTarget.classList.add("live-backdrop-visible")}
          onError={() => setFailedAnimation(play)} />)}
      </div>
      {scene && <Atmosphere key={replay} scene={scene} />}
    </motion.div>
    {active && <div className="backdrop-shade" style={{ opacity: (options.darkness ?? 0) / 100 }} />}
  </div>;
}
