/* motor.js — el ÚNICO lugar donde se calcula cuánto rinde un jugador, si jugará y cuánto sumará un equipo.
   Lo usan index.html (todas las pestañas) y avisos.js (las notificaciones del robot). Si cambia una regla, se cambia aquí.
     Motor.normaliza(datos)            fechas completas, con año
     Motor.crear(datos, ahora, op)     motor listo para consultar:
       p.e            puntos por partido JUGADO (nunca lleva castigo por lesión)
       prob(p,día)    probabilidad de que juegue ese día (depende de qué tan lejos está el partido)
       val(p,día)     p.e × prob × ajuste por rival: lo que suma ese día
       planDay(R,día) mejor alineación del día, respetando a los que ya empezaron
       proy(equipo)   lo que lleva + lo que falta: el número que muestran Esperados, Semana completa y Liga
       swapEval / swapList / goldList   cambios de agente libre por jugador */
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

/* ---------- constantes del modelo ---------- */
const PESOS={s:.30,l15:.25,pr:.20,l30:.15,l7:.10};
const SLOTS=[['PG',['PG']],['SG',['SG']],['SF',['SF']],['PF',['PF']],['C',['C']],['G',['PG','SG']],['F',['SF','PF']],['UTIL',null],['UTIL',null],['UTIL',null]];
/* disponibilidad: ajustada con lo que pasó del 21 nov al 29 dic 2026 (122 jugadores). Ver prob(). */
const DISP={base:.75,peso:30,lam:.87,lamLarga:.96,dtd:.6,temporada:82};

/* puntos por partido jugado. Un 0 (o vacío) en una ventana es "no jugó", no "rindió cero": se ignora y pesan más las demás */
function media(p){
  let a=0,b=0;
  for(const k in PESOS){const v=p[k];if(v==null||v===0)continue;a+=v*PESOS[k];b+=PESOS[k]}
  return b?a/b:0;
}
const mkP=a=>{const p={n:a[0],t:a[1],slot:a[2],inj:a[3],pos:a[4],s:a[5],gp:a[6],l7:a[7],l15:a[8],l30:a[9],pr:a[10],mn:a[11],id:a[12],ret:a[13]||null};p.e=media(p);return p};
const mkF=a=>{const p={n:a[0],t:a[1],slot:'FA',inj:a[2],pos:a[3],s:a[4],gp:a[5],l7:a[6],l15:a[7],l30:a[8],pr:a[9],mn:a[10],ws:a[11],own:a[12],id:a[13],ret:a[14]||null};p.e=media(p);return p};
const isOut=p=>p.inj==='O'||p.inj==='IR'||p.inj==='SUS';
const _sfc={};
function slotsFor(p){let o=_sfc[p.pos];if(o)return o;const ps=p.pos.split('/');o=[];SLOTS.forEach((s,i)=>{if(s[1]===null||s[1].some(x=>ps.includes(x)))o.push(i)});return _sfc[p.pos]=o}
/* reloj del este: {day:'AAAA-MM-DD', time:'HH:MM'} */
const _dtf=typeof Intl!=='undefined'?new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}):null;
function reloj(ms){const p={};for(const x of _dtf.formatToParts(new Date(ms)))p[x.type]=x.value;return {day:p.year+'-'+p.month+'-'+p.day,time:p.hour+':'+p.minute}}

/* memoria de trabajo del optimizador (se comparte para no pedir memoria en cada llamada) */
const M_=1<<SLOTS.length,_A=new Float64Array(M_),_B=new Float64Array(M_);let _ch=new Int8Array(0);
const _fo=new Int8Array(SLOTS.length),_fs=new Uint8Array(SLOTS.length);
function _aug(i,c){const sl=c[i].sl;for(let k=0;k<sl.length;k++){const s=sl[k];if(_fs[s])continue;_fs[s]=1;if(_fo[s]<0||_aug(_fo[s],c)){_fo[s]=i;return true}}return false}

function crear(S,ahora,op){
  op=op||{};const hoy=ahora.day,hora=ahora.time,dtd=op.dtd!=null?op.dtd:DISP.dtd;
  /* ---------- calendario ---------- */
  const _g=new Map();
  function game(team,day){           // partido de un equipo ese día
    const k=team+'|'+day;if(_g.has(k))return _g.get(k);
    let r=null;
    for(const g of (S.sched[day]||[])){const [m,tm]=g.split(' '),[a,h]=m.split('@');if(a===team){r={opp:'@'+h,time:tm};break}if(h===team){r={opp:'vs '+a,time:tm};break}}
    _g.set(k,r);return r;
  }
  const _dias=Object.keys(S.sched).sort(),days=()=>_dias.slice();
  const started=(day,time)=>day<hoy||(day===hoy&&time<=hora);
  /* día de juego de ESPN: después de medianoche sigue siendo el de ayer hasta que ESPN cambia de fecha */
  const liveDay=()=>(S.spd&&S.sp!=null&&S.spd[String(S.sp)])||hoy;
  const END=S.cur?S.cur.end:'',NS=S.nxt?S.nxt.start:'',NE=S.nxt?S.nxt.end:'';
  const hdays=h=>h==='c'?_dias.filter(d=>d>=hoy&&d<=END):_dias.filter(d=>d>=NS&&d<=NE);
  const horizon=h=>h==='c'?_dias.filter(d=>d>hoy&&d<=END):hdays('n');
  const gamesIn=(tm,hd)=>hd.reduce((n,d)=>n+(game(tm,d)?1:0),0);
  /* ---------- partidos en vivo ---------- */
  const gstate=t=>{const g=S.gs&&S.gs[t];return g?{s:g[0],p:Number(g[1])||0,c:String(g[2]||'')}:null};
  const dayPts=(tm,day,id)=>{const d=tm&&tm.pd&&tm.pd[day],v=d?d[String(id)]:null;return v==null?null:v};
  function frac(g){                  // fracción del partido que falta, según periodo y reloj
    const c=g.c;let mins=0;
    if(c.includes(':')){const [m,s2]=c.split(':');mins=(+m||0)+(+s2||0)/60}else mins=(parseFloat(c)||0)/60;
    return Math.max(0,Math.min(1,(g.p<=4?(4-g.p)*12+mins:mins)/48));
  }
  function fracFb(gm){const [h,m]=gm.time.split(':').map(Number),[H,I]=hora.split(':').map(Number);return Math.max(0,Math.min(1,1-Math.max(0,H*60+I-(h*60+m))/140))}   // sin reloj: por la hora de salto
  function gameState(p,day,g){
    const ld=liveDay();if(!g)return {s:'none'};
    if(day<ld)return {s:'post'};
    if(day>ld)return {s:'fut'};
    const gs=gstate(p.t);if(gs)return {s:gs.s,gs,f:frac(gs)};
    return started(day,g.time)?{s:'in',f:day<hoy?0:fracFb(g)}:{s:'pre'};
  }
  function liveProj(p,act,f,day){    // final esperado = lo que lleva + lo que le falta (mezcla su ritmo de hoy con su promedio)
    const base=act>0?p.e:p.e*prob(p,day||liveDay());
    if(f>=1)return act+base;
    const pace=f<0.97?act/(1-f):null,w=(1-f)*0.6;
    return act+f*(pace==null?base:w*pace+(1-w)*base);
  }
  /* ---------- disponibilidad ----------
     Cada partido tiene su propia probabilidad, según cuántos partidos faltan para llegar a él (k=1 es el siguiente):
       sano        empieza casi seguro y baja poco a poco hacia lo que ese jugador suele jugar (la gente se lesiona y descansa)
       día a día   el siguiente partido usa el % que elegiste; después se recupera hacia lo que suele jugar
       fuera       0 en el siguiente; luego sube poco a poco, mucho más lento si lleva 15 días o más sin jugar
     Si ESPN da fecha de regreso: 0 antes de esa fecha y "día a día" al volver. */
  let _tg=null;
  function teamGames(){              // partidos que lleva cada equipo de la NBA ≈ el máximo que ha jugado alguno de sus jugadores
    if(_tg)return _tg;const m={},add=(t,gp)=>{if(gp!=null&&(m[t]==null||gp>m[t]))m[t]=gp};
    for(const t of S.teams)for(const a of t.r)add(a[1],a[6]);
    for(const a of (S.fa||[]))add(a[1],a[5]);for(const a of (S.fs||[]))add(a[1],a[5]);
    return _tg=m;
  }
  const _k=new Map();
  function orden(team,day){          // qué número de partido es, contando desde hoy (1 = el siguiente)
    const k=team+'|'+day;let r=_k.get(k);if(r!==undefined)return r;
    const ld=liveDay(),d0=ld<hoy?ld:hoy;r=0;for(const d of _dias)if(d>=d0&&d<=day&&game(team,d))r++;
    _k.set(k,r=Math.max(1,r));return r;
  }
  function suele(p){const T=Math.max(p.gp||0,teamGames()[p.t]||0);return ((p.gp||0)+DISP.base*DISP.peso)/(T+DISP.peso)}   // parte de los partidos que juega a la larga
  const sinVentana=v=>v==null||v===0;
  function curva(p,k){
    const pi=suele(p);
    if(p.inj==='DTD')return pi+(dtd-pi)*Math.pow(DISP.lam,k-1);
    if(isOut(p))return pi*(1-Math.pow(sinVentana(p.l7)&&sinVentana(p.l15)?DISP.lamLarga:DISP.lam,k-1));
    return pi+(1-pi)*Math.pow(DISP.lam,k);
  }
  function regreso(p){return isOut(p)&&p.ret&&ISO.test(p.ret)&&p.ret>hoy?p.ret:null}      // una fecha que ya pasó y el jugador sigue fuera no sirve
  function prob(p,day){
    if(p.avl!=null)return p.avl;
    const k=orden(p.t,day),r=regreso(p);
    if(!r)return curva(p,k);
    if(day<r)return 0;
    const j=k-_dias.filter(d=>d>=hoy&&d<r&&game(p.t,d)).length,pi=suele(p);
    return pi+(dtd-pi)*Math.pow(DISP.lam,Math.max(0,j-1));
  }
  /* promedio de lo que queda de temporada: la misma curva, más lejos. Es lo que usa "largo plazo" en Trades */
  function probResto(p){
    const T=Math.max(p.gp||0,teamGames()[p.t]||0),n=Math.max(1,DISP.temporada-T),r=regreso(p);let t=0;
    const pierde=r?Math.min(n,Math.round((utc(r)-utc(hoy))/864e5*DISP.temporada/174)):0;    // la temporada son unos 174 días
    for(let k=1;k<=n;k++)t+=r?(k<=pierde?0:suele(p)+(dtd-suele(p))*Math.pow(DISP.lam,k-pierde-1)):curva(p,k);
    return t/n;
  }
  /* ---------- lo que vale un jugador un día ---------- */
  let _lg=null;const tmLg=()=>{if(_lg!=null)return _lg;const v=Object.values(S.tm||{}).filter(Array.isArray).map(x=>x[0]);return _lg=v.length?v.reduce((a,b)=>a+b,0)/v.length:0};
  const _mf=new Map();
  function mf(p,day){                // ajuste chico por rival (máx ±4%): lo que permite y el ritmo del juego
    const k=p.t+'|'+day;let r=_mf.get(k);if(r!==undefined)return r;
    r=1;const T=S.tm,lg=tmLg(),g=T&&lg?game(p.t,day):null;
    if(g){const a=T[p.t],b=T[g.opp.replace(/^(vs |@)/,'')];if(Array.isArray(a)&&Array.isArray(b))r=Math.max(.96,Math.min(1.04,1+.5*(b[1]/lg-1)+.3*((b[0]+b[1])/(a[0]+a[1])-1)))}
    _mf.set(k,r);return r;
  }
  const _v=new WeakMap();
  function val(p,day){
    let m=_v.get(p);if(!m)_v.set(p,m=new Map());let r=m.get(day);
    if(r===undefined)m.set(day,r=game(p.t,day)&&!(p.from&&day<p.from)?p.e*prob(p,day)*mf(p,day):0);
    return r;
  }
  const valIn=(p,hd)=>hd.reduce((a,d)=>a+val(p,d),0);
  /* ---------- mejor alineación de un día ----------
     Los titulares que ya empezaron no se mueven y los de banca que ya empezaron no suben. Se puede forzar (force) o vetar (exclude);
     entre alineaciones igual de buenas prefiere la que mueve menos gente (stay). `firmes`: titulares con ≥50% de jugar. */
  function planDay(R,day,o){
    o=o||{};const ex=o.exclude,fo=o.force,used=SLOTS.map(()=>false),fixed=[],pool=[],fx=new Set();
    for(const p of R){
      if(p.slot==='IR'||p.slot==='BE'||p.slot==='FA')continue;
      const g=game(p.t,day);if(!g||!started(day,g.time))continue;
      const i=SLOTS.findIndex((s,k)=>s[0]===p.slot&&!used[k]);
      if(i>=0){used[i]=true;fx.add(p);fixed.push({p,slot:p.slot,v:val(p,day),locked:true})}
    }
    for(const p of R){
      if(p.slot==='IR'||fx.has(p)||(ex&&ex.has(p.n)))continue;
      const g=game(p.t,day);if(!g||started(day,g.time))continue;
      const v=val(p,day);if(v<=0)continue;
      pool.push({p,v,sl:slotsFor(p).filter(i=>!used[i])});
    }
    const n=pool.length;if(_ch.length<n*M_)_ch=new Int8Array(n*M_);
    let dp=_A,nd=_B;dp.fill(-1);dp[0]=0;
    for(let i=0;i<n;i++){
      const x=pool[i],bon=fo&&fo.has(x.p.n)?1000:0,base=i*M_,sl=x.sl;
      nd.set(dp);_ch.fill(-2,base,base+M_);
      for(let m=0;m<M_;m++){if(dp[m]<0)continue;
        for(let k=0;k<sl.length;k++){const s=sl[k];if(m&(1<<s))continue;const nm=m|(1<<s),v=dp[m]+x.v+bon+((o.stay&&x.p.slot===SLOTS[s][0])?.01:0);if(v>nd[nm]){nd[nm]=v;_ch[base+nm]=s}}}
      const t=dp;dp=nd;nd=t;
    }
    let bm=0,bv=0;for(let m=0;m<M_;m++)if(dp[m]>bv){bv=dp[m];bm=m}
    const assign=[...fixed];let m=bm;
    for(let i=n-1;i>=0;i--){const s=_ch[i*M_+m];if(s>=0){assign.push({p:pool[i].p,slot:SLOTS[s][0],v:pool[i].v});m^=1<<s}}
    return {tot:assign.reduce((a,x)=>a+x.v,0),assign,cands:pool.length+fixed.length,firmes:assign.filter(x=>prob(x.p,day)>=.5).length};
  }
  /* solo el total de un día futuro, muy rápido (Trades lo llama cientos de miles de veces). Da lo mismo que planDay */
  function fastDay(R,day){
    const c=[];for(const p of R){if(p.slot==='IR')continue;const v=val(p,day);if(v>0)c.push({v,sl:slotsFor(p)})}
    c.sort((a,b)=>b.v-a.v);_fo.fill(-1);let tot=0,n=0;
    for(let i=0;i<c.length&&n<SLOTS.length;i++){_fs.fill(0);if(_aug(i,c)){tot+=c[i].v;n++}}
    return tot;
  }
  /* ---------- LA proyección ----------
     h='c': esta semana = lo que lleva + lo que falta de hoy + los demás días. h='n': semana siguiente completa.
     Supone que cada quien pone su mejor alineación con los que todavía no empiezan. */
  const roster=t=>t.r.map(mkP),team=id=>S.teams.find(t=>t.id===id),_py=new Map();
  function proy(t,h){
    h=h||'c';const k=t.id+'|'+h;let r=_py.get(k);if(r&&r.t===t)return r;
    const R=roster(t),ld=liveDay(),dias=[];
    if(h==='c'){
      const P=planDay(R,ld);let add=0;
      for(const a of P.assign){
        const q=gameState(a.p,ld,game(a.p.t,ld));if(q.s==='post')continue;
        const act=dayPts(t,ld,a.p.id)||0;
        add+=q.s==='in'?Math.max(0,liveProj(a.p,act,q.f,ld)-act):a.v;
      }
      dias.push({day:ld,add,n:P.firmes});
      for(const d of _dias)if(d>ld&&d<=END){const P=planDay(R,d);dias.push({day:d,add:P.tot,n:P.firmes})}
    }else for(const d of hdays('n')){const P=planDay(R,d);dias.push({day:d,add:P.tot,n:P.firmes})}
    const have=h==='c'?t.pts:0,add=dias.reduce((a,x)=>a+x.add,0);
    r={t,have,hoy:h==='c'?dias[0].add:0,add,fin:have+add,dias};_py.set(k,r);return r;
  }
  /* ---------- cambios de agente libre por jugador ---------- */
  const faPool=()=>{const seen=new Set(),out=[];for(const a of [...(S.fa||[]),...(S.fs||[])]){if(seen.has(a[0]))continue;seen.add(a[0]);const p=mkF(a);p.owner=0;out.push(p)}return out};
  const autoProt=R=>new Set(R.filter(p=>p.slot!=='IR').sort((a,b)=>b.e-a.e).slice(0,7).map(p=>p.n));
  /* para decidir a quién soltar, la etiqueta "día a día" de los tuyos no cuenta: es de corto plazo y soltar es para siempre */
  const sinDTD=R=>R.map(p=>p.inj==='DTD'?{...p,inj:''}:p);
  const agrega=(R,f,d)=>(d?R.filter(x=>x.n!==d.n):R.slice()).concat([{...f,slot:'BE',from:f.ws==='W'?NS:null}]);
  function swapEval(R0,f,d,hd,bt){   // lo que cambia tu mejor alineación cada día si metes a f y sueltas a d
    const R=agrega(R0,f,d),rows=[];let gain=0,starts=0;bt=bt||{};
    for(const day of hd){
      if(bt[day]==null)bt[day]=planDay(R0,day).tot;
      const gd=d&&game(d.t,day),ya=gd&&d.slot!=='BE'&&started(day,gd.time);          // ya está jugando: ese día no lo puedes soltar
      const P=ya||(!game(f.t,day)&&!gd)?null:planDay(R,day),b=P?P.tot:bt[day],sf=!!P&&P.assign.some(x=>x.p.n===f.n);
      if(sf)starts++;gain+=b-bt[day];rows.push({day,a:bt[day],b,diff:b-bt[day],sf});
    }
    return {rows,gain,starts,R};
  }
  const labelOf=(f,d)=>(f.e>=d.e+3&&f.gp>=8)?'Para mucho tiempo':'Solo esta semana';
  function swapList(hd,lim,prot){
    const R0=sinDTD(roster(team(S.me))),AP=autoProt(R0),bt={},out=[];
    const drops=R0.filter(p=>p.slot!=='IR'&&!prot.has(p.n)&&!AP.has(p.n)).sort((a,b)=>a.e-b.e).slice(0,6);
    const fas=(S.fa||[]).map(mkF).filter(f=>!isOut(f)).map(f=>({f,v:valIn(f,hd)})).sort((a,b)=>b.v-a.v).slice(0,12);
    for(const {f} of fas){
      let best=null;
      for(const d of drops){if(f.e<d.e+2)continue;const ev=swapEval(R0,f,d,hd,bt);if(!best||ev.gain>best.ev.gain)best={d,ev}}
      if(best&&best.ev.gain>.5)out.push({add:f,drop:best.d,ev:best.ev,gain:best.ev.gain,label:labelOf(f,best.d)});
    }
    return out.sort((a,b)=>b.gain-a.gain).slice(0,lim);
  }
  function goldList(prot){
    const soon=_dias.filter(d=>d>=hoy).slice(0,2);
    return swapList([...hdays('c'),...hdays('n')],12,prot).filter(o=>o.gain>=12&&o.add.ws!=='W'&&soon.some(d=>game(o.add.t,d)));
  }
  return {S,hoy,hora,dtd,END,NS,NE,game,days,started,liveDay,hdays,horizon,gamesIn,gstate,dayPts,gameState,liveProj,prob,probResto,suele,regreso,teamGames,tmLg,mf,val,valIn,
    planDay,fastDay,proy,roster,team,faPool,autoProt,sinDTD,swapEval,labelOf,swapList,goldList};
}
const Motor={normaliza,conAnio,masDias,diaSemana,crear,reloj,media,mkP,mkF,isOut,slotsFor,SLOTS,PESOS,DISP};
raiz.Motor=Motor;if(typeof module!=='undefined'&&module.exports)module.exports=Motor;
})(typeof globalThis!=='undefined'?globalThis:this);
