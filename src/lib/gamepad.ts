import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";

export type Direction = "up" | "down" | "left" | "right";
export type PadCommand = Direction | "accept" | "back" | "actions" | "search" | "previous" | "next" | "mode";
export type PadStyle = "xbox" | "playstation";
const buttons = [
  [0, "accept"], [1, "back"], [2, "actions"], [3, "search"],
  [4, "previous"], [5, "next"], [9, "mode"],
] as const;

function direction(pad: Gamepad, previous?: Direction): Direction | undefined {
  const dpad = ([["up", 12], ["down", 13], ["left", 14], ["right", 15]] as const)
    .find(([, button]) => pad.buttons[button]?.pressed);
  if (dpad) return dpad[0];
  const horizontal = pad.axes[0] ?? 0;
  const vertical = pad.axes[1] ?? 0;
  const next = Math.abs(horizontal) > Math.abs(vertical)
    ? horizontal > 0 ? "right" : "left"
    : vertical > 0 ? "down" : "up";
  const magnitude = Math.max(Math.abs(horizontal), Math.abs(vertical));
  return magnitude >= (next === previous ? 0.4 : 0.58) ? next : undefined;
}

export function usePadInput(enabled: boolean, send: (command: PadCommand) => void) {
  const callback = useRef(send);
  useLayoutEffect(() => { callback.current = send; });
  const [style, setStyle] = useState<PadStyle>();
  const resume = useRef(false);
  const remembered = useRef<number>(undefined);
  useEffect(() => {
    if (!enabled || typeof navigator.getGamepads !== "function") {
      resume.current = remembered.current !== undefined;
      return;
    }
    let nextMove = 0;
    let movement: Direction | undefined;
    let device: Gamepad | undefined;
    const held = new Set<PadCommand>();
    let pause = resume.current;
    function poll() {
      if (document.hidden || !document.hasFocus()) { pause = true; return; }
      const now = performance.now();
      let pads: Gamepad[];
      try {
        pads = Array.from(navigator.getGamepads()).filter((pad): pad is Gamepad =>
          Boolean(pad?.connected && pad.mapping === "standard"));
      } catch { window.clearInterval(timer); return; }
      const chosen = pads.find(pad => pad.index === device?.index) ??
        pads.find(pad => pad.index === remembered.current) ?? pads[0];
      if (chosen?.index !== device?.index || chosen?.id !== device?.id) {
        setStyle(chosen ? (/054c|dualsense|dualshock|playstation|sony wireless/i.test(chosen.id) ? "playstation" : "xbox") : undefined);
        held.clear();
        movement = undefined;
        if (chosen) remembered.current = chosen.index;
      }
      device = chosen;
      if (!device) return;
      const move = direction(device, movement);
      for (const [index, action] of buttons) {
        if (device.buttons[index]?.pressed) {
          if (!held.has(action) && !pause) callback.current(action);
          held.add(action);
        } else held.delete(action);
      }
      if (move && !pause && (move !== movement || now >= nextMove)) {
        nextMove = now + (move === movement ? 105 : 360);
        callback.current(move);
      }
      movement = move;
      pause = false;
    }
    const timer = window.setInterval(poll, 32);
    return () => window.clearInterval(timer);
  }, [enabled]);
  return style;
}

const controls = "button, a[href], input:not([type=hidden]), select, textarea, summary, [tabindex]";
const textTypes = new Set(["text", "search", "url", "number", "tel", "email", "password"]);

export function canType(node: HTMLElement): node is HTMLInputElement | HTMLTextAreaElement {
  return node instanceof HTMLTextAreaElement || node instanceof HTMLInputElement && textTypes.has(node.type);
}

export function setControlValue(node: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  if (!node.isConnected || node.disabled) return;
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), "value")?.set?.call(node, value);
  node.dispatchEvent(new Event("input", { bubbles: true }));
  node.dispatchEvent(new Event("change", { bubbles: true }));
}

function visible(node: HTMLElement) {
  return node.isConnected && !node.matches(":disabled,[aria-disabled=true]") &&
    node.tabIndex >= 0 && !node.closest("[inert], [data-pad-skip]") && node.getClientRects().length > 0 &&
    getComputedStyle(node).visibility !== "hidden";
}

function candidates(scope: HTMLElement) {
  return Array.from(scope.querySelectorAll<HTMLElement>(controls)).filter(visible);
}

export function padScope(root: HTMLElement): HTMLElement {
  return Array.from(root.querySelectorAll<HTMLDialogElement>("dialog[open]")).at(-1) ??
    root.querySelector<HTMLElement>(".launch-view") ?? root.querySelector<HTMLElement>(".session-recap") ??
    root.querySelector<HTMLElement>(".action-menu") ?? root.querySelector<HTMLElement>(".launch-notice[role=alert]") ?? root;
}

export function focusPad(node: HTMLElement, smooth = false) {
  node.focus({ preventScroll: true });
  node.scrollIntoView({ block: "nearest", inline: "nearest", behavior: smooth ? "smooth" : "instant" });
}

function defaultFocus(root: HTMLElement, scope: HTMLElement, screen: string) {
  const options = candidates(scope);
  const homeStart = screen === "home" && scope === root ? ".tile[aria-pressed=true], .home-empty .primary" : "";
  if (homeStart) {
    const tile = options.find(node => node.matches(homeStart));
    if (tile) return tile;
  }
  return options.find(node => node.hasAttribute("data-pad-initial")) ??
    (scope === root ? options.find(node => node.matches(".top [aria-current=page]"))
      : options.find(node => !node.matches(".dialog-close"))) ?? options[0];
}

type SavedFocus = { node: HTMLElement; id?: string };
const saveFocus = (node: HTMLElement): SavedFocus => ({ node, id: node.dataset.padId });
function restoreFocus(scope: HTMLElement, slot?: SavedFocus) {
  if (!slot) return;
  if (scope.contains(slot.node) && visible(slot.node)) return slot.node;
  return slot.id ? candidates(scope).find(node => node.dataset.padId === slot.id) : undefined;
}

export function usePadFocus(root: RefObject<HTMLDivElement | null>, enabled: boolean, screen: string) {
  const [scoped, setScoped] = useState(false);
  const memory = useRef(new Map<string, SavedFocus>());
  const openers = useRef(new WeakMap<HTMLElement, SavedFocus>());
  const previous = useRef<HTMLElement>(undefined);
  const focused = useRef<HTMLElement>(undefined);
  useLayoutEffect(() => {
    const host = root.current;
    if (!host || !enabled) { previous.current = undefined; focused.current = undefined; return; }
    let frame = 0;
    function sync(reset = false) {
      if (!host) return;
      const scope = padScope(host);
      setScoped(scope !== host);
      const old = previous.current;
      const active = document.activeElement;
      let desired;
      if (scope !== old) {
        if (old && scope === host) desired = restoreFocus(scope, openers.current.get(old));
        if (scope !== host) {
          const opening = focused.current;
          if (old?.isConnected && opening && old.contains(opening)) openers.current.set(scope, saveFocus(opening));
          else if (old) desired = restoreFocus(scope, openers.current.get(old));
        }
        previous.current = scope;
      } else if (!reset && active instanceof HTMLElement && scope.contains(active) && visible(active)) {
        return;
      }
      const fallback = desired ?? (scope === host ? restoreFocus(host, memory.current.get(screen)) : undefined) ??
        defaultFocus(host, scope, screen);
      if (fallback) focusPad(fallback);
    }
    function onFocus(event: FocusEvent) {
      const node = event.target;
      const scope = previous.current;
      if (!host || !(node instanceof HTMLElement) || !scope || padScope(host) !== scope || !scope.contains(node) || !visible(node)) return;
      focused.current = node;
      if (scope === host) memory.current.set(screen, saveFocus(node));
    }
    const changed = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => sync());
    };
    const observer = new MutationObserver(changed);
    observer.observe(host, { childList: true, subtree: true, attributes: true, attributeFilter: ["open", "inert", "disabled", "hidden"] });
    host.addEventListener("focusin", onFocus);
    sync(true);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      host.removeEventListener("focusin", onFocus);
    };
  }, [root, enabled, screen]);
  return enabled && scoped;
}

export function movePad(root: HTMLElement, movement: Direction, smooth: boolean) {
  const scope = padScope(root);
  const current = document.activeElement;
  const available = candidates(scope);
  if (!(current instanceof HTMLElement) || !available.includes(current)) {
    const start = defaultFocus(root, scope, root.dataset.padScreen ?? "");
    if (start) focusPad(start);
    return;
  }
  const horizontal = movement === "left" || movement === "right";
  const step = movement === "left" || movement === "up" ? -1 : 1;
  if (horizontal && current instanceof HTMLInputElement && current.type === "range") {
    const amount = Number(current.dataset.padStep || (current.step === "any" ? 1 : current.step || 1));
    const target = Math.max(Number(current.min || 0), Math.min(Number(current.max || 100), current.valueAsNumber + amount * step));
    if (target !== current.valueAsNumber) {
      setControlValue(current, String(target));
      current.dispatchEvent(new KeyboardEvent("keyup", { key: step < 0 ? "ArrowLeft" : "ArrowRight", bubbles: true }));
    }
    return;
  }
  const region = current.closest("[data-pad-region]") as HTMLElement | null;
  if (scope === root && root.dataset.padScreen === "home" && !horizontal && region) {
    const regionName = region.dataset.padRegion;
    const nextName = movement === "down"
      ? ({ nav: "hero", hero: "rail" } as Record<string, string>)[regionName ?? ""]
      : ({ rail: "hero", hero: "nav" } as Record<string, string>)[regionName ?? ""];
    const group = nextName && root.querySelector<HTMLElement>(`[data-pad-region="${nextName}"]`);
    if (group) {
      const options = candidates(group);
      const next = options.find(node => node.matches("[aria-pressed=true], [aria-current=page]")) ?? options[0];
      if (next) { focusPad(next, smooth); return; }
    }
  }
  const origin = current.getBoundingClientRect();
  const centerX = origin.left + origin.width / 2;
  const centerY = origin.top + origin.height / 2;
  let target: HTMLElement | undefined;
  let score = Infinity;
  for (const node of available) {
    if (node === current || (horizontal && region && !region.contains(node))) continue;
    const box = node.getBoundingClientRect();
    const dx = box.left + box.width / 2 - centerX;
    const dy = box.top + box.height / 2 - centerY;
    const forward = (horizontal ? dx : dy) * step;
    if (forward < 3) continue;
    const overlap = horizontal
      ? box.top < origin.bottom && box.bottom > origin.top
      : box.left < origin.right && box.right > origin.left;
    const distance = forward + Math.abs(horizontal ? dy : dx) * (overlap ? 0.6 : 2.4);
    if (distance < score) { score = distance; target = node; }
  }
  if (target) focusPad(target, smooth);
}
