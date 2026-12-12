import { useEffect, useMemo, useState } from "react";
import type { Profile } from "./model";
import { modes } from "./model";
import { presets } from "./presets";
import { variant } from "./rules";
import { SettingRange, SettingSelect, SettingSwitch } from "../components/SettingControls";

export function useVariant(id:string,profile:Profile,enabled:boolean,awake:boolean) {
  const rules=profile.rules;
  const active=!!id && enabled && profile.enabled;
  const [now,clock]=useState(Date.now);
  const [idle,rest]=useState(false);
  const random=useMemo(()=>Math.random(),[id]);
  useEffect(()=>{
    if(!active || !awake || !["cycle","clock"].includes(rules.mode))return;
    clock(Date.now());
    const timer=window.setInterval(()=>clock(Date.now()),30000);
    return ()=>window.clearInterval(timer);
  },[active,awake,rules.mode]);
  useEffect(()=>{
    rest(false);
    if(!active || !awake || !rules.idle)return;
    let last=Date.now();
    const wake=()=>{last=Date.now();rest(false)};
    const events=["keydown","wheel","pointermove","pointerdown","focusin"];
    events.forEach(e=>window.addEventListener(e,wake,{passive:true}));
    const timer=window.setInterval(()=>{if(Date.now()-last>45000)rest(true)},3000);
    return ()=>{window.clearInterval(timer);events.forEach(e=>window.removeEventListener(e,wake))};
  },[id,active,awake,rules.idle]);
  return useMemo(()=>{
    if(!active)return profile;
    const next=variant(profile,now,random);
    return idle?{...next,intensity:Math.min(100,Math.round(next.intensity*(1+rules.idle/100)))}:next;
  },[active,profile,Math.floor(now/60000),random,idle,rules.idle]);
}

export function Dynamic({draft,edit}:{draft:Profile;edit:(p:Profile)=>void}){
  const r=draft.rules;
  const put=(patch:Partial<Profile["rules"]>)=>edit({...draft,rules:{...r,...patch}});
  return <details><summary>Динамическая атмосфера</summary>
    <SettingSelect label="Сценарий" value={r.mode} options={Object.entries(modes)} change={mode=>put({mode:mode as typeof r.mode})}/>
    {r.mode==="clock" && <>
      <p>Основной стиль действует в выбранные часы. В остальное время включается второй стиль. Время местное.</p>
      <SettingRange label="С" value={r.start} min={0} max={23} unit=" ч" change={start=>put({start})}/>
      <SettingRange label="До" value={r.end} min={0} max={23} unit=" ч" change={end=>put({end})}/>
      <SettingSelect label="Второй стиль" value={r.variants[0]??""} options={[["","Выбрать…"],...presets.map(p=>[p.profile.preset,p.title] as [string,string])]} change={v=>put({variants:v?[v]:[]})}/>
    </>}
    {r.mode==="cycle"&&<SettingRange label="Интервал" value={r.minutes} min={2} max={120} unit=" мин" change={minutes=>put({minutes})}/>}
    {(r.mode==="shuffle"||r.mode==="cycle")&&<>
      <p>Выберите до шести стилей. Случайный вариант сохраняется до смены игры.</p>
      {presets.map(({profile:{preset:id},title})=><SettingSwitch key={id} label={title} value={r.variants.includes(id)}
        disabled={r.variants.length>=6&&!r.variants.includes(id)} change={on=>put({variants:on?[...r.variants,id]:r.variants.filter(v=>v!==id)})}/>)}
    </>}
    <SettingRange label="Усиление после 45 с покоя" max={30} value={r.idle} change={idle=>put({idle})}/>
  </details>;
}
