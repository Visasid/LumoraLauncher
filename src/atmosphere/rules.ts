import type { Profile } from "./model.ts";
import { preset } from "./presets.ts";

export function variant(profile:Profile,now:number,random:number){
  const {mode,variants,start,end,minutes}=profile.rules;
  if(mode==="constant" || !variants.length || !profile.enabled)return profile;
  let index=0;
  if(mode==="clock"){
    const hour=new Date(now).getHours();
    if(start<=end?hour>=start&&hour<end:hour>=start||hour<end)return profile;
  }else if(mode==="cycle"){
    const step=Math.floor(now/(60000*minutes))%(variants.length+1);
    if(!step)return profile;
    index=step-1;
  }else index=Math.floor(random*variants.length);
  const next=preset(variants[index]).profile;
  return {...next,intensity:profile.intensity};
}
