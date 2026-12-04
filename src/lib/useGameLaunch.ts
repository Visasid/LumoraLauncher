import { useCallback, useEffect, useRef, useState } from "react";
import { audio } from "./audio";
import { gameLaunch, launchMillis } from "./gameLaunch";
import type { LaunchPreferences, LaunchStatus, Recap } from "./gameLaunch";
import { windowHandle } from "./platform";
import type { Game, Startup } from "./platform";

type Phase = LaunchStatus | { phase: "launching" };
interface Operation {
  game: Game;
  page: string;
  mode: Startup;
  status: Phase;
}

interface Options {
  enabled: boolean;
  foreground: boolean;
  boot: boolean;
  page: string;
  selected: string;
  obstructed: boolean;
  preferences: LaunchPreferences;
  smooth: boolean;
  activityRevision: number;
  achievementRevision: number;
  refresh: () => Promise<void>;
  setExternalLaunch: (running: boolean) => void;
  error: (message: string) => void;
}

export function useGameLaunch({
  enabled, foreground, boot, page, selected, obstructed, preferences, smooth, activityRevision,
  achievementRevision, refresh, setExternalLaunch, error,
}: Options) {
  const [operation, setOperation] = useState<Operation>();
  const [dismissedSession, setDismissedSession] = useState<number>();
  const current = useRef<Operation>(undefined);
  const [focused, setFocused] = useState(() => document.hasFocus());
  const [pending, setPending] = useState<number[]>([]);
  const [recapTarget, setRecapTarget] = useState<{ id: number; automatic: boolean }>();
  const [recap, setRecap] = useState<Recap>();
  const [exit, setExit] = useState<{ id: number; game: string; mode: Startup; stage: "prepare" | "reveal"; counted: boolean }>();
  const acknowledged = useRef(new Set<number>());
  const phase = operation?.status.phase ?? "idle";
  const waiting = phase === "launching" || phase === "waitingForProcess";
  const sessionId = operation && "sessionId" in operation.status ? operation.status.sessionId : undefined;
  const sceneDismissed = sessionId !== undefined && sessionId === dismissedSession;
  const mode: Startup = smooth ? operation?.mode ?? preferences.mode : "off";

  const apply = useCallback((request: Operation, status: Phase) => {
    if (current.current !== request) return;
    if (request.status.phase === status.phase) return;
    const next = { ...request, status };
    current.current = next;
    setOperation(next);
    if (status.phase === "handedOff") setExternalLaunch(true);
    if (status.phase === "failed" && preferences.launchSound) {
      void audio.cue("error", preferences.launchVolume).catch(() => {});
    }
    if (status.phase === "running" && preferences.minimize) {
      void windowHandle?.minimize().catch(() => {});
    }
  }, [preferences.launchSound, preferences.launchVolume, preferences.minimize, setExternalLaunch]);

  async function begin(game: Game, override?: Startup | null) {
    const previous = current.current?.status.phase;
    if (previous === "launching" || previous === "waitingForProcess") return;
    const request: Operation = { game, page, mode: override ?? preferences.mode, status: { phase: "launching" } };
    current.current = request;
    setOperation(request);
    if (preferences.launchSound) {
      const timeline = smooth && request.mode === "full" ? launchMillis.full : launchMillis.fast;
      void audio.cue("gameLaunch", preferences.launchVolume, timeline).catch(() => {});
    }
    try {
      apply(request, await gameLaunch.begin(game.id));
    } catch (problem) {
      apply(request, { phase: "failed", message: String(problem) });
    }
    await refresh();
  }

  async function cancel() {
    const request = current.current;
    if (request?.status.phase !== "waitingForProcess") return;
    try {
      const result = await gameLaunch.cancel(request.game.id, request.status.sessionId);
      if (result.phase === "cancelled" && current.current?.game.id === request.game.id
        && current.current.status.phase === "failed") {
        apply(current.current, result);
      } else {
        apply(request, result);
      }
      await refresh();
    } catch (problem) {
      error(String(problem));
    }
  }

  useEffect(() => {
    function focus() { setFocused(document.hasFocus()); }
    window.addEventListener("focus", focus);
    window.addEventListener("blur", focus);
    focus();
    return () => {
      window.removeEventListener("focus", focus);
      window.removeEventListener("blur", focus);
    };
  }, []);

  useEffect(() => {
    if (!enabled || (phase !== "waitingForProcess" && phase !== "running") || !sessionId || !operation) return;
    let live = true;
    void gameLaunch.status(operation.game.id, sessionId).then(result => {
      if (live) apply(operation, result);
    }).catch(() => {});
    return () => { live = false; };
  }, [activityRevision, apply, enabled, operation, phase, sessionId]);

  useEffect(() => {
    if (!enabled || !preferences.showRecaps) return;
    let live = true;
    void gameLaunch.pending().then(value => {
      if (live && Array.isArray(value)) setPending(value);
    }).catch(() => {});
    return () => { live = false; };
  }, [activityRevision, enabled, phase, preferences.showRecaps]);

  const acknowledge = useCallback((id: number) => {
    acknowledged.current.add(id);
    void gameLaunch.dismiss(id).catch(() => {});
  }, []);

  const showRecap = useCallback((id: number, automatic = false) => {
    setRecap(undefined);
    setRecapTarget({ id, automatic });
  }, []);

  useEffect(() => {
    if (!enabled || boot || !focused || !foreground || waiting || phase === "running" || exit) return;
    const finished = phase === "returning" ? sessionId : undefined;
    const id = finished ?? pending.find(id => !acknowledged.current.has(id));
    if (id === undefined) return;
    if (recapTarget && finished === undefined) return;
    if (finished !== undefined && operation?.status.phase === "returning") {
      const { counted } = operation.status;
      current.current = undefined;
      setOperation(undefined);
      if (preferences.returnSound) void audio.cue("gameReturn", preferences.returnVolume).catch(() => {});
      if (!sceneDismissed && !obstructed && mode !== "off" && preferences.animateReturn && page === "home"
        && operation.page === page && operation.game.id === selected) {
        setExit({ id, game: operation.game.id, mode, stage: "prepare", counted });
        return;
      }
      if (!counted) return;
    }
    if (preferences.showRecaps) showRecap(id, true);
    else acknowledge(id);
  }, [acknowledge, boot, enabled, exit, focused, foreground, mode, obstructed, operation, page, pending,
    phase, preferences.animateReturn, preferences.returnSound, preferences.showRecaps, preferences.returnVolume,
    recapTarget, sceneDismissed, selected, sessionId, showRecap, waiting]);

  useEffect(() => {
    if (!exit) return;
    if (exit.stage === "prepare") {
      let second = 0;
      const first = requestAnimationFrame(() => {
        second = requestAnimationFrame(() => setExit({ ...exit, stage: "reveal" }));
      });
      return () => {
        cancelAnimationFrame(first);
        cancelAnimationFrame(second);
      };
    }
    const timer = setTimeout(() => {
      setExit(undefined);
      if (!exit.counted) return;
      if (preferences.showRecaps) showRecap(exit.id, true);
      else acknowledge(exit.id);
    }, launchMillis[exit.mode] + 60);
    return () => clearTimeout(timer);
  }, [acknowledge, exit, preferences.showRecaps, showRecap]);

  useEffect(() => {
    if (!recapTarget) return;
    let live = true;
    void gameLaunch.recap(recapTarget.id).then(value => {
      if (live && value?.id === recapTarget.id) setRecap(value);
    }).catch(problem => {
      if (live) {
        acknowledged.current.add(recapTarget.id);
        setRecapTarget(undefined);
        if (!recapTarget.automatic) error(String(problem));
      }
    });
    return () => { live = false; };
  }, [achievementRevision, error, recapTarget]);

  const dismissRecap = useCallback(() => {
    if (recapTarget?.automatic) acknowledge(recapTarget.id);
    setRecapTarget(undefined);
    setRecap(undefined);
  }, [acknowledge, recapTarget]);

  useEffect(() => {
    if (!recapTarget?.automatic || !recap || !foreground) return;
    const timer = setTimeout(dismissRecap, preferences.recapSeconds * 1000);
    return () => clearTimeout(timer);
  }, [dismissRecap, foreground, preferences.recapSeconds, recap?.id]);

  function clearStatus() {
    if (phase === "failed" || phase === "handedOff" || phase === "cancelled") {
      current.current = undefined;
      setOperation(undefined);
    }
  }

  return { operation, phase, waiting, mode, exit, begin, cancel, clearStatus, sceneDismissed,
    dismissScene: () => { if (phase === "running") setDismissedSession(sessionId); },
    recap, showRecap, dismissRecap, autoRecap: recapTarget?.automatic === true };
}
