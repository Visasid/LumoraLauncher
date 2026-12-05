import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { version as previewVersion } from "../../package.json";
import { desktop, flushSettings, windowHandle } from "./platform";

export type UpdatePage = "home" | "library" | "collections" | "stats" | "settings";
type Resume = { page: UpdatePage; gamepad: boolean };
export type Release = {
  version: string;
  publishedAt: string;
  changelog: string;
  size: number;
};
type Startup = { resume: Resume; manifest: Release | null; failure: string | null };
type Build = { version: string; commit: string | null; buildDate: string | null; releases: string | null };
type Check =
  | { status: "busy" | "unconfigured" }
  | { status: "current"; update: { checked_at: number } }
  | { status: "found"; update: { checked_at: number; manifest: Release } };
type Progress = { phase: "download" | "verify"; received: number; total: number; bytesPerSecond: number };
type State = "idle" | "checking" | "current" | "available" | "download" | "ready" | "install" | "unavailable";
type Preferences = {
  startup: boolean;
  autoDownload: boolean;
  onClose: boolean;
  beta: boolean;
  notify: boolean;
  whatsNew: boolean;
  interval: number;
  skipped?: Partial<Record<"stable" | "beta", string>>;
};

const prefsKey = "lumora.updates.preferences";
const historyKey = "lumora.updates.history";
const lastCheckKey = "lumora.updates.lastCheck";
const supported = desktop && navigator.userAgent.includes("Windows");
const defaults: Preferences = {
  startup: true, autoDownload: false, onClose: false, beta: false,
  notify: true, whatsNew: true, interval: 6,
};
const buildPreview: Build = { version: previewVersion, commit: null, buildDate: null, releases: null };

function readStorage<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null") as T ?? fallback;
  } catch {
    return fallback;
  }
}

function writeStorage<T>(key: string, value: T) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // The current session remains usable when WebView storage is unavailable.
  }
}

export const updateDefaults = defaults;

export async function updateStartup(): Promise<Startup | null> {
  return supported ? invoke<Startup | null>("update_resume") : null;
}

export function useLumoraUpdate(resume: Resume, runningGame: boolean, enabled: boolean) {
  const [build, setBuild] = useState(buildPreview);
  const [prefs, setPrefs] = useState(() => ({ ...defaults, ...readStorage<Partial<Preferences>>(prefsKey, {}) }));
  const [history, setHistory] = useState(() => readStorage<Release[]>(historyKey, []));
  const [lastCheck, setLastCheck] = useState(() => readStorage<number | null>(lastCheckKey, null));
  const [state, setState] = useState<State>("idle");
  const [available, setAvailable] = useState<Release>();
  const [installed, setInstalled] = useState<Release>();
  const [progress, setProgress] = useState<Progress>();
  const [message, setMessage] = useState("");
  const [dismissed, setDismissed] = useState<string>();
  const operation = useRef(false);
  const started = useRef(false);
  const current = useRef({ prefs, resume, state, runningGame, available });
  current.current = { prefs, resume, state, runningGame, available };

  useEffect(() => {
    if (!supported) return;
    let live = true;
    void invoke<Build>("update_info").then(info => {
      if (live) setBuild(info);
    }).catch(() => {});
    return () => { live = false; };
  }, []);

  function save(next: Preferences) {
    setPrefs(next);
    current.current.prefs = next;
    writeStorage(prefsKey, next);
  }

  async function download(release: Release, restart = false, onClose = false) {
    if (operation.current) return;
    operation.current = true;
    if (onClose) save({ ...current.current.prefs, onClose: true });
    setMessage("");
    setState("download");
    setProgress(undefined);
    let completed = false;
    try {
      completed = await invoke<boolean>("update_download", { version: release.version });
      setState(completed ? "ready" : "available");
    } catch (error) {
      setMessage(String(error));
      setState("available");
    } finally {
      operation.current = false;
    }
    if (completed && restart) await install();
  }

  async function check(options = current.current.prefs, automatic = false) {
    if (!supported || operation.current || current.current.state === "ready") return;
    operation.current = true;
    setState("checking");
    setMessage("");
    let next: Release | undefined;
    try {
      const result = await invoke<Check>("update_check", {
        beta: options.beta, skipped: options.skipped?.[options.beta ? "beta" : "stable"] ?? null,
      });
      if (result.status === "found" || result.status === "current") {
        const checked = result.update.checked_at;
        setLastCheck(checked);
        writeStorage(lastCheckKey, checked);
        next = result.status === "found" ? result.update.manifest : undefined;
        setAvailable(next);
        setState(next ? "available" : "current");
      } else {
        setState(result.status === "busy" ? "idle" : "unavailable");
        if (result.status === "unconfigured") setMessage("Для этой сборки источник обновлений ещё не подключён.");
      }
    } catch (error) {
      setAvailable(undefined);
      setMessage(String(error));
      setState("unavailable");
    } finally {
      operation.current = false;
    }
    if (next && options.autoDownload && (!automatic || !current.current.runningGame)) {
      await download(next);
    }
  }

  async function install() {
    if (operation.current || current.current.runningGame) {
      if (current.current.runningGame) setMessage("Обновление готово к установке после завершения игры.");
      return;
    }
    operation.current = true;
    setMessage("");
    setState("install");
    try {
      await flushSettings();
      await invoke("update_install", { resume: current.current.resume });
    } catch (error) {
      setMessage(String(error));
      setState("ready");
      operation.current = false;
    }
  }

  async function preferences(key: keyof Omit<Preferences, "skipped">, value: boolean | number) {
    const previous = current.current.prefs;
    const next = { ...previous, [key]: value };
    if (key === "beta" && operation.current) return;
    if (key === "beta" && current.current.state === "ready") {
      try {
        await invoke("update_discard");
        current.current.state = "idle";
      } catch (error) {
        setMessage(String(error));
        return;
      }
    }
    save(next);
    if (key === "beta") await check(next);
  }

  async function resetPreferences() {
    if (operation.current) throw Error("Дождитесь завершения операции обновления.");
    if (current.current.state === "ready") {
      await invoke("update_discard");
      current.current.state = "idle";
      setState("idle");
    }
    save(defaults);
    if (supported) await check(defaults);
  }

  async function skip() {
    if (!available || operation.current) return;
    try {
      if (state === "ready") await invoke("update_discard");
      const preferences = current.current.prefs;
      const channel = preferences.beta ? "beta" : "stable";
      const next = { ...preferences, skipped: { ...preferences.skipped, [channel]: available.version } };
      save(next);
      setAvailable(undefined);
      setState("idle");
      current.current.state = "idle";
      await check(next);
    } catch (error) {
      setMessage(String(error));
    }
  }

  async function open(version?: string) {
    try {
      await invoke("update_open", { version: version ?? null });
    } catch (error) {
      setMessage(String(error));
    }
  }

  async function confirmStartup(startup: Startup) {
    await invoke("update_confirm");
    if (startup.failure) {
      setMessage("Lumora восстановила прежнюю версию. " + startup.failure);
      return;
    }
    const release = startup.manifest;
    if (!release) return;
    const known = readStorage<Release[]>(historyKey, []);
    if (!known.some(entry => entry.version === release.version)) {
      const next = [release, ...known].slice(0, 10);
      writeStorage(historyKey, next);
      setHistory(next);
      if (current.current.prefs.whatsNew) setInstalled(release);
    }
  }

  const actions = useRef({ check, install });
  actions.current = { check, install };

  useEffect(() => {
    if (!enabled || !build.releases || started.current) return;
    started.current = true;
    if (current.current.prefs.startup) void actions.current.check(undefined, true);
  }, [build.releases, enabled]);

  useEffect(() => {
    if (!enabled || !build.releases || prefs.interval <= 0) return;
    const interval = window.setInterval(() => {
      if (!current.current.runningGame) void actions.current.check(undefined, true);
    }, prefs.interval * 3_600_000);
    return () => window.clearInterval(interval);
  }, [build.releases, enabled, prefs.interval]);

  useEffect(() => {
    if (state !== "download") return;
    let live = true;
    const poll = () => void invoke<Progress | null>("update_progress")
      .then(value => { if (live && value) setProgress(value); }).catch(() => {});
    poll();
    const interval = window.setInterval(poll, 280);
    return () => { live = false; window.clearInterval(interval); };
  }, [state]);

  useEffect(() => {
    if (!supported || !windowHandle) return;
    const stop = windowHandle.onCloseRequested(event => {
      const active = current.current;
      if (active.state === "install") {
        event.preventDefault();
      } else if (active.state === "ready" && active.prefs.onClose && !active.runningGame) {
        event.preventDefault();
        void actions.current.install();
      } else if (active.state === "ready") {
        return invoke<void>("update_discard").catch(() => {});
      } else if (active.state === "download") {
        return invoke<void>("update_cancel").catch(() => {});
      }
    });
    return () => { void stop.then(unlisten => unlisten()).catch(() => {}); };
  }, []);

  return {
    build, prefs, state, available, installed, history, lastCheck, progress, message,
    notice: Boolean(available && prefs.notify && dismissed !== available.version),
    check: () => check(), download, install, preferences, resetPreferences, skip, open, confirmStartup,
    cancel: () => invoke("update_cancel").catch(error => setMessage(String(error))),
    later: () => setDismissed(available?.version),
    acknowledge: () => setInstalled(undefined),
  };
}

export type LumoraUpdate = ReturnType<typeof useLumoraUpdate>;
