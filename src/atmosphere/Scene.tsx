import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { controls, initial, resolve, stored } from "./model";
import { useVariant } from "./Dynamic";
import type { Scene } from "./model";
import type { Settings } from "../lib/platform";
import { glassProperties } from "../lib/glass";
import type { GlassLight } from "../lib/glass";
import { render } from "./paint";

export function useScene(id:string, value:unknown, settings:Settings, smooth:boolean, foreground:boolean, running:boolean, preview=false) {
  const minimal = !settings.glass && !settings.transitions && !settings.liveBackgrounds;
  const [settled,settle]=useState("");
  const global=useMemo(()=>controls(settings.atmosphere),[settings.atmosphere]);
  const base=useMemo(()=>value?stored(value):initial,[value]);
  const target = id && base.enabled && base.intensity && global.enabled && global.quality && global.intensity && !running ? id : "";
  useEffect(()=>{
    settle("");
    if(!target || preview || !smooth)return;
    const timer=window.setTimeout(()=>settle(target),340);
    return ()=>window.clearTimeout(timer);
  },[target,preview,smooth]);
  const active = target && (preview || !smooth || settled===target);
  const {current:profile,boost}=useVariant(active?id:"",base,global.dynamic,
    foreground && smooth && !minimal && global.quality>1);
  const scene=useMemo(() => active && base.intensity ? resolve(profile,global,
    { smooth, foreground, running, minimal }) : null,
    [active,base.intensity,profile,global,smooth,foreground,running,minimal]);
  return useMemo(()=>scene && {...scene,boost},[scene,boost]);
}

export function styling(scene: Scene|null, settings: Settings, accent:string, light?: GlassLight) {
  if(!scene?.global.ui || !scene.profile.ui.strength)return {};
  const ui=scene.profile.ui;
  const a=scene.power*ui.strength/100;
  const mix=(base:number,n:number)=>base+(n-base)*a;
  const color=(base:string,n:string)=>`color-mix(in srgb, ${n} ${a*100}%, ${base})`;
  const g=settings.glassMaterials;
  return {
    ...(settings.glass ? glassProperties({...g, transparency:mix(g.transparency,ui.transparency),edge:mix(g.edge,ui.edge)},light):{}),
    "--accent":color(accent,ui.accent),
    "--air-secondary":color(accent,ui.secondary),
    "--air-radius":mix(14,ui.radius)+"px",
    "--air-glow":ui.glow*a*.32+"px",
    ...(settings.glass && g.tint ? {"--glass-tint":color("var(--accent)",ui.glass)}:{}),
  } as CSSProperties;
}
export function attributes(scene:Scene|null) {
  const ui=scene?.global.ui && scene.profile.ui.strength ? scene.profile.ui : undefined;
  return {"data-air-frame":ui?.frame,"data-air-progress":ui?.progress,"data-air-heading":ui?.heading};
}
export function grading(scene:Scene|null){
  if(!scene?.global.post)return undefined;
  const {post:p}=scene.profile;
  const n=(x:number)=>1+(x/100-1)*scene.power;
  const optical=scene.level>=3 && (p.aberration || p.vhs || p.water || p.pixel);
  if(!optical && p.saturation===100 && p.contrast===100 && p.brightness===100)return undefined;
  return `saturate(${n(p.saturation)}) contrast(${n(p.contrast)}) brightness(${n(p.brightness)})`+
    (optical?" url(#air-optics)":"");
}
function Optics({scene}:{scene:Scene}){
  const p=scene.profile.post;
  const offset=p.aberration*.032*scene.power;
  const distortion=(p.water*.22+p.vhs*.07)*scene.power;
  const block=1+Math.round(p.pixel*.095*scene.power);
  if(scene.level<3 || !(offset||distortion||p.pixel))return null;
  return <svg width="0" height="0" className="air-defs" aria-hidden="true"><defs>
    <filter id="air-optics" x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB">
      {distortion>0 && <>
        <feTurbulence type="fractalNoise" baseFrequency={p.vhs>p.water?"0.001 0.095":"0.007 0.018"} numOctaves={1} result="waves"/>
        <feDisplacementMap in="SourceGraphic" in2="waves" scale={distortion} xChannelSelector="R" yChannelSelector="G" result="wave"/>
      </>}
      {block>1 && <>
        <feFlood x="0" y="0" width="1" height="1" result="dot"/>
        <feComposite in="dot" in2="dot" operator="in" x="0" y="0" width={block} height={block} result="cell"/>
        <feTile in="cell" result="mask"/>
        <feComposite in={distortion?"wave":"SourceGraphic"} in2="mask" operator="in" result="sampled"/>
        <feMorphology operator="dilate" radius={Math.ceil(block/2)} result="pixel"/>
      </>}
      {offset>0 && <>
        <feOffset dx={offset} result="shift"/>
        <feColorMatrix in="shift" values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0" result="red"/>
        <feColorMatrix in={block>1?"pixel":distortion?"wave":"SourceGraphic"} values="0 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 1 0" result="cyan"/>
        <feBlend in="red" in2="cyan" mode="screen"/>
      </>}
    </filter>
  </defs></svg>;
}
export function Atmosphere({scene}:{scene:Scene}){
  const canvas=useRef<HTMLCanvasElement>(null);
  useEffect(()=>{ if(canvas.current)return render(canvas.current,scene); },[scene.layers]);
  const {post:p}=scene.profile;
  const a=scene.global.post ? scene.power/100 : 0;
  const change=scene.profile.transition;
  const animate=scene.moving && scene.global.transitions && change.kind!=="standard";
  return <div className="air" key={scene.profile.preset} aria-hidden="true" data-moving={scene.moving}>
    {!!a && <>
      <Optics scene={scene}/>
      <div style={{background:p.tint,opacity:p.tone*a*.48}}/>
      <div style={{background:p.temperature<50?"#54a8ff":"#ff9c44",opacity:Math.abs(p.temperature-50)*a*.48}}/>
      {!!p.glow && <div style={{background:`radial-gradient(ellipse at 67% 39%,${p.tint},transparent 66%)`,opacity:a*p.glow*.56,mixBlendMode:"screen"}}/>}
    </>}
    {!!scene.layers.length && <canvas ref={canvas} data-fps={scene.fps}
      style={{filter:scene.boost?"brightness("+(1+scene.boost/100)+")":undefined}}/>}
    {!!a && <>
      {!!p.grain && <div className="air-grain" style={{opacity:a*p.grain*.32}}/>}
      {!!p.crt && <div className="air-crt" style={{opacity:a*p.crt*.52}}/>}
      {!!p.vignette && <div className="air-vignette" style={{opacity:a*p.vignette}}/>}
    </>}
    {animate && <div className="air-change" data-kind={change.kind} style={{
      "--strength":scene.power*change.amount/100, animationDuration:change.duration+"ms",
    } as CSSProperties}/>}
  </div>;
}
