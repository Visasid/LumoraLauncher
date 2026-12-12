import assert from "node:assert/strict";
import { controls, defaults, initial, layer, parseProfile, resolve, stored } from "../src/atmosphere/model.ts";
const policy = { smooth:true, minimal:false, foreground:true, running:false };
const profile = { ...initial, enabled:true, layers:[layer("rain"),layer("stars")] };
assert.deepEqual(parseProfile(profile),profile);
assert.equal(stored({version:9}), initial);
assert.equal(controls(null),defaults);
assert.throws(() => parseProfile({...profile, layers:[layer("rain","red")]}));
assert.throws(() => parseProfile({...profile,intensity:101}));
assert.equal(resolve(initial,defaults,policy),null);
assert.equal(resolve(profile,defaults,{...policy,running:true}),null);
assert.equal(resolve(profile,defaults,{...policy,minimal:true}).fps,0);
assert.equal(resolve(profile,{...defaults,weather:false},policy).layers.length,1);
assert.equal(resolve(profile,defaults,{...policy,foreground:false}).fps,0);
import { effects } from "../src/atmosphere/model.ts";
import { paint } from "../src/atmosphere/paint.ts";
let draws=0;
const brush = new Proxy({canvas:{width:960,height:640}}, {get(o,k){
  return o[k] ?? ((...values)=>{draws++;assert.ok(values.every(v=>typeof v!=="number"||Number.isFinite(v)));return {addColorStop(){}}});
}});
for(const kind of Object.keys(effects)){
  const scene=resolve({...profile,layers:[layer(kind)]},defaults,policy);
  const before=draws; paint(brush,scene,13);assert.ok(draws>before+3);
}
assert.throws(()=>parseProfile({...profile,post:{brightness:1}}));
assert.throws(()=>parseProfile({...profile,ui:{accent:"url(https://example.org)"}}));
assert.equal(resolve(profile,{...defaults,intensity:0},policy), null);
assert.throws(()=>parseProfile({...profile,transition:{duration:501}}));
assert.equal(resolve(profile,defaults,{...policy,smooth:false}).moving,false);
import {recommend,presets} from "../src/atmosphere/presets.ts";
assert.equal(presets.length,13);
for(const p of presets) assert.deepEqual(parseProfile(p.profile),p.profile);
assert.equal(recommend("Ocean").profile.preset,"ocean");
assert.equal(recommend("",264710).profile.preset,"ocean");
assert.equal(recommend("???").profile.enabled,false);
