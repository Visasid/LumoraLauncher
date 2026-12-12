import { isLight } from "./model.ts";
import type { Layer, Scene } from "./model.ts";

type Brush = CanvasRenderingContext2D;
const tau = Math.PI * 2;
const wrap = (n:number) => n-Math.floor(n);
const seed = (i:number) => wrap(Math.sin(i*127.1+311.7)*43758.5453);
function halo(c:Brush,x:number,y:number,r:number,color:string) {
  const g=c.createRadialGradient(x,y,0,x,y,r);
  g.addColorStop(0,color); g.addColorStop(.35,color+"80"); g.addColorStop(1,color+"00");
  c.fillStyle=g; c.fillRect(x-r,y-r,2*r,2*r);
}

function sky(c:Brush,l:Layer,t:number,w:number,h:number,level:number) {
  const {kind,color}=l;
  c.save();
  c.globalAlpha=Math.min(1,c.globalAlpha*l.density/55);
  const drift=Math.sin(t*.19);
  const radius=.6+l.size*.008;
  const origin=.3+l.wind*.008;
  if(kind==="mist"){
    c.scale(1,.33);
    c.globalAlpha*=.4;
    for(let i=0;i<5;i++) halo(c,w*(wrap(seed(i)+t*.012)*2-.5),h*(1.2+seed(i+9)*1.4+.15*drift),w*.56*radius,color);
  }else if(kind==="rays"){
    c.translate(w*origin,-h*.08);
    c.rotate(.32+drift*.055);
    c.globalAlpha*=.52;
    const count=level>2?12:7;
    for(let i=0;i<count;i++){
      const x=(seed(i)-.5)*w*.65;
      const width=(.03+seed(i+3)*.09)*w*radius;
      const g=c.createLinearGradient(x-width,0,x+width,0);
      g.addColorStop(0,color+"00");g.addColorStop(.5,color+"9c");g.addColorStop(1,color+"00");
      c.fillStyle=g;
      c.save();c.rotate((i%3-1)*.055+.024*Math.sin(t*.4+i));
      c.fillRect(x-width,0,2*width,h*(1.3+seed(i)));c.restore();
    }
  }else if(kind==="caustics"){
    c.scale(1,.38); c.lineWidth=1.3*radius;
    c.strokeStyle=color; c.globalAlpha*=.42;
    for(let i=0;i<(level===4?65:32);i++){
      const x=seed(i)*w+22*Math.sin(t*.33+i),y=h*seed(i+8)*1.25;
      const r=radius*w*(.016+.052*seed(i+12));
      c.beginPath();c.moveTo(x-r,y);
      c.quadraticCurveTo(x,y+r*Math.sin(t+i),x+r,y+r*.26);
      c.stroke();
    }
  }else{
    c.globalAlpha*=.8+.12*drift;
    halo(c,w*(origin+drift*.045),h*(kind==="neon"?.64:.19),h*radius*(kind==="flare"?.32:.88),color);
    if(kind==="flare")halo(c,w*(origin+drift*.045),h*.19,h*.065,"#fffcea");
  }
  c.restore();
}
function particle(c:Brush,l:Layer,i:number,t:number,w:number,h:number,near:boolean){
  const a=seed(i), b=seed(i+300), z=seed(i+700), phase=tau*a;
  const {kind:k,color}=l;
  const depth=(near?1:.52)*(.65+.7*z);
  const rain=k==="rain", falling=rain||["snow","leaves","petals","ash"].includes(k);
  const rate=rain?.85:k==="sparks"?.22:k==="snow"?.08:falling?.05:k==="bubbles"?.064:.022;
  const age=wrap(b+t*depth*rate);
  const y=(falling?age:1-age)*h;
  const wind=(l.wind-50)*.012;
  const x=w*wrap(a+wind*age+(rain?0:.025*Math.sin(phase+t*(.25+b*.3))));
  const r=(.6+l.size*.034)*depth*Math.max(.55,h/780);
  c.globalAlpha*=Math.min(1,age*9,(1-age)*9)*(.56+.44*Math.sin(phase+t*(.6+z)));
  c.fillStyle=c.strokeStyle=color;
  c.lineWidth=Math.max(.65,r*.55);
  if(rain||k==="sparks"){
    const d=r*(rain?9:4);
    c.beginPath();c.moveTo(x,y);c.lineTo(x+d*wind*w/h,y+(rain?d:-d));c.stroke();
  }else if(k==="digital"||k==="pixels"){
    c.fillRect(x,y,k==="pixels"?r*2:r*(4+14*b),k==="pixels"?r*2:1.5);
  }else if(k==="leaves"||k==="petals"){
    c.beginPath();c.ellipse(x,y,r*2.6,r*(.35+Math.abs(Math.cos(t+phase))),t+phase,0,tau);c.fill();
  }else{
    if(k==="fireflies"||k==="stars")halo(c,x,y,r*(k==="stars"?3:6),color);
    c.fillStyle=color;c.beginPath();
    c.arc(x,y,r*(k==="bubbles"?2.5:k==="stars"?.48:.88),0,tau);
    if(k==="bubbles"){c.stroke();c.beginPath();c.arc(x-r,y-r,r*.5,0,tau)}
    c.fill();
  }
}

// One draw list. Quality and the total particle budget are shared across layers.
export function paint(c:Brush,scene:Scene,time:number,level=scene.level){
  const {width:w,height:h}=c.canvas;
  c.clearRect(0,0,w,h);
  const layers=scene.layers.slice(0,[0,2,4,5,6][level]);
  const sprites=layers.filter(l=>l.kind!=="mist"&&!isLight(l.kind));
  const budget=[0,36,185,325,460][level];
  for(const pass of [0,1,2]){
    for(const l of layers){
      c.save();
      c.globalAlpha=scene.power*l.amount/100;
      const t=time*l.speed/50;
      if(pass===1){
        if(!sprites.includes(l))sky(c,l,t,w,h,level);
      }else if(sprites.includes(l)){
        const density=["rain","stars","space"].includes(l.kind)?1:["fireflies","leaves","bubbles","digital"].includes(l.kind)?.24:.58;
        const count=Math.min(budget/sprites.length, budget*density*l.density/62*(.55+.45*scene.power));
        for(let i=pass===0?0:1;i<count;i+=2){
          c.save();particle(c,l,i+l.kind.charCodeAt(1)*31,t,w,h,pass===2);c.restore();
        }
      }
      c.restore();
    }
  }
}

export function render(canvas:HTMLCanvasElement,scene:Scene) {
  const c=canvas.getContext("2d");
  if(!c)return;
  let frame=0, start=0, last=0, level=scene.level, sample=0, count=0, slow=0;
  function resize(){
    const width=canvas.clientWidth, height=canvas.clientHeight;
    const ratio=Math.min(devicePixelRatio,[0,800,1280,1680,2048][level]/Math.max(1,width));
    canvas.width=Math.max(1,Math.round(width*ratio));canvas.height=Math.max(1,Math.round(height*ratio));
    paint(c!,scene,Math.max(0,last-start)/1000,level);
  }
  function tick(now:number){
    if(!start)start=sample=now;
    const fps=Math.min(scene.fps,level<=2?30:60);
    if(now-last>=1000/fps-1){
      last=now;count++;paint(c!,scene,(now-start)/1000,level);
    }
    if(now-sample>=2500){
      slow=count*1000/(now-sample)<fps*.7?slow+1:0;
      sample=now;count=0;
      if(slow>=2){
        level--;slow=0;resize();
        if(level<=1)return;
      }
    }
    frame=requestAnimationFrame(tick);
  }
  const observer=new ResizeObserver(resize);
  observer.observe(canvas);
  if(scene.moving && scene.layers.some(l=>l.speed>0))frame=requestAnimationFrame(tick);
  return ()=>{observer.disconnect(); cancelAnimationFrame(frame);canvas.width=canvas.height=1};
}
