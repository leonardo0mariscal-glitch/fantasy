/* motor.js — fechas de la liga. Lo usa index.html (y en la etapa 1, también el robot). */
(function(raiz){
'use strict';
/* ---------- fechas: siempre 'AAAA-MM-DD', así el orden de texto es el orden real aunque cambie el año ---------- */
const ISO=/^\d{4}-\d{2}-\d{2}$/,CORTA=/^\d{2}-\d{2}$/;
const utc=k=>{const [y,m,d]=k.split('-').map(Number);return Date.UTC(y,m-1,d)};
const iso=ms=>new Date(ms).toISOString().slice(0,10);
const masDias=(k,n)=>iso(utc(k)+n*864e5);
const diaSemana=k=>new Date(utc(k)).getUTCDay();
/* 'MM-DD' (formato viejo del robot) -> fecha completa: el año que la deja más cerca de `ancla` */
function conAnio(k,ancla){
  if(typeof k!=='string'||ISO.test(k)||!CORTA.test(k))return k;
  const y=+ancla.slice(0,4),t=utc(ancla);let mejor=null,dif=Infinity;
  for(const a of [y-1,y,y+1]){const c=a+'-'+k,x=Math.abs(utc(c)-t);if(x<dif){dif=x;mejor=c}}
  return mejor;
}
/* deja los datos con fechas completas; acepta el formato viejo y el nuevo y no modifica lo que recibe */
function normaliza(S){
  if(!S||!S.u)return S;
  const a=String(S.u).slice(0,10),f=k=>conAnio(k,a),llaves=o=>o?Object.fromEntries(Object.entries(o).map(([k,v])=>[f(k),v])):o;
  const o={...S,sched:llaves(S.sched)||{}};
  if(S.cur)o.cur={start:f(S.cur.start),end:f(S.cur.end)};
  if(S.nxt)o.nxt={start:f(S.nxt.start),end:f(S.nxt.end)};
  if(S.spd)o.spd=Object.fromEntries(Object.entries(S.spd).map(([k,v])=>[k,f(v)]));
  if(S.gsd)o.gsd=f(S.gsd);
  o.teams=(S.teams||[]).map(t=>t.pd?{...t,pd:llaves(t.pd)}:t);
  return o;
}
const Motor={normaliza,conAnio,masDias,diaSemana};
raiz.Motor=Motor;if(typeof module!=='undefined'&&module.exports)module.exports=Motor;
})(typeof globalThis!=='undefined'?globalThis:this);
