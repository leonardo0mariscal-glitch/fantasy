/* avisos.js — las "minas de oro" que el robot manda por notificación, calculadas con el MISMO motor que la app.
   Uso: node avisos.js data.json '["Jugador intocable", …]'  ->  escribe la lista en JSON. No modifica nada. */
const fs=require('fs'),path=require('path'),Motor=require(path.join(__dirname,'motor.js'));
const S=Motor.normaliza(JSON.parse(fs.readFileSync(process.argv[2],'utf8'))),prot=new Set(JSON.parse(process.argv[3]||'[]'));
const m=Motor.crear(S,Motor.reloj(process.env.AHORA?Date.parse(process.env.AHORA):Date.now()));
const esta=new Set(m.hdays('c')),r1=x=>Math.round(x*10)/10;
process.stdout.write(JSON.stringify(m.goldList(prot).slice(0,6).map(o=>({
  n:o.add.n,t:o.add.t,pos:o.add.pos,inj:o.add.inj,e:r1(o.add.e),drop:o.drop.n,dropE:r1(o.drop.e),
  gw:Math.round(o.ev.rows.filter(r=>esta.has(r.day)).reduce((a,r)=>a+r.diff,0)),gain:Math.round(o.gain),label:o.label,
  why:`${r1(o.add.e)} pts fantasy/juego vs ${r1(o.drop.e)}`}))));
