import { useEffect, useRef, useState } from "react";
import type { ImgHTMLAttributes } from "react";

interface Props extends ImgHTMLAttributes<HTMLImageElement> {
  still?: string;
  motion?: string;
  animateCover?: boolean;
  fallback?: string;
}

export function ArtImage({
  still,
  motion,
  animateCover,
  fallback,
  ...props
}: Props) {
  const element = useRef<HTMLImageElement>(null);
  const [animated, setAnimated] = useState<string>();
  const [failed, setFailed] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    if (!motion || !animateCover || !element.current) return;
    let timer: number | undefined;
    let inView = false;
    function activate() {
      window.clearTimeout(timer);
      if (inView && !document.hidden && document.hasFocus())
        timer = window.setTimeout(() => setAnimated(motion), 240);
      else setAnimated(undefined);
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        inView = entry.isIntersecting;
        activate();
      },
      { threshold: 0.15 },
    );
    observer.observe(element.current);
    document.addEventListener("visibilitychange", activate);
    window.addEventListener("focus", activate);
    window.addEventListener("blur", activate);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
      document.removeEventListener("visibilitychange", activate);
      window.removeEventListener("focus", activate);
      window.removeEventListener("blur", activate);
      setAnimated(undefined);
    };
  }, [motion, animateCover]);
  const url = [
    animateCover && animated === motion ? motion : undefined,
    still,
  ].find((candidate) => candidate && !failed.has(candidate));
  return (
    <img
      {...props}
      ref={element}
      src={url ?? fallback}
      onError={(event) => {
        if (url) setFailed((previous) => new Set(previous).add(url));
        else props.onError?.(event);
      }}
    />
  );
}
