import { useLayoutEffect, useRef } from "react";
import type { RefObject } from "react";
import type { Startup } from "../lib/platform";

interface Props {
  slot: RefObject<HTMLSpanElement | null>;
  mode: Startup;
  ready: boolean;
  skip: boolean;
  onDone: () => void;
}
export function Boot({ slot, mode, ready, skip, onDone }: Props) {
  const mark = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const started = useRef(performance.now());
  useLayoutEffect(() => {
    if (!ready) return;
    if (mode === "off" || skip) {
      onDone();
      return;
    }
    const fast = mode === "fast";
    let fly: Animation | undefined;
    let fade: Animation | undefined;
    const timer = window.setTimeout(
      () => {
        if (!mark.current || !slot.current || !layer.current) {
          onDone();
          return;
        }
        const from = mark.current.getBoundingClientRect();
        const to = slot.current.getBoundingClientRect();
        const duration = fast ? 260 : 700;
        fly = mark.current.animate(
          [
            { transform: "translate(0,0) scale(1)" },
            {
              transform: `translate(${to.x - from.x}px,${to.y - from.y}px) scale(${to.width / from.width},${to.height / from.height})`,
            },
          ],
          { duration, fill: "forwards", easing: "cubic-bezier(.58,.02,.18,1)" },
        );
        fade = layer.current.animate([{ opacity: 1 }, { opacity: 0 }], {
          duration,
          fill: "forwards",
        });
        fly.onfinish = onDone;
      },
      Math.max(0, (fast ? 420 : 1720) - (performance.now() - started.current)),
    );
    return () => {
      clearTimeout(timer);
      fly?.cancel();
      fade?.cancel();
    };
  }, [mode, onDone, ready, skip, slot]);
  return (
    <div className={"boot boot-" + mode} aria-label="Запуск Lumora">
      <div className="boot-veil" ref={layer}>
        <img className="boot-type" src="/brand/wordmark.svg" alt="Lumora" />
      </div>
      <div className="travelling-star" ref={mark}>
        <img src="/brand/symbol.svg" alt="" />
        <i />
      </div>
    </div>
  );
}
