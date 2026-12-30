/* cripto.js — cifrado de los datos de la liga. Lo usan la app, claves.html, el robot (cifrar.js) y la copia histórica.
   Aquí NO hay ninguna clave ni contraseña: solo el método.
     - Un par de claves ECDH P-256. La pública (llaves.json) solo sirve para CERRAR; la privada, para ABRIR.
     - La clave privada viaja en llaves.json dentro de dos sobres cifrados: uno se abre con la frase, otro con el código de recuperación.
     - Cada archivo usa una clave de un solo uso (ECDH efímero + HKDF) y AES-256-GCM, que además detecta cualquier alteración. */
(function(raiz){
'use strict';
const C=raiz.crypto,s=C&&C.subtle,te=new TextEncoder(),td=new TextDecoder();
const VUELTAS=600000,BLOQUE=8192,EC={name:'ECDH',namedCurve:'P-256'},B32='0123456789ABCDEFGHJKMNPQRSTVWXYZ';
class ErrorCripto extends Error{constructor(tipo,msg){super(msg);this.tipo=tipo}}      // tipo: 'secreto' | 'alterado' | 'formato' | 'otra-clave' | 'navegador'
const azar=n=>C.getRandomValues(new Uint8Array(n));
const une=(...a)=>{const r=new Uint8Array(a.reduce((n,x)=>n+x.length,0));let i=0;for(const x of a){r.set(x,i);i+=x.length}return r};
const b64=u=>{let t='';for(let i=0;i<u.length;i+=32768)t+=String.fromCharCode.apply(null,u.subarray(i,i+32768));return btoa(t)};
const de64=t=>{let b;try{b=atob(t)}catch(_){throw new ErrorCripto('formato','El archivo no tiene el formato esperado.')}const u=new Uint8Array(b.length);for(let i=0;i<b.length;i++)u[i]=b.charCodeAt(i);return u};
const url64=u=>b64(u).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const hex=u=>[...u].map(x=>x.toString(16).padStart(2,'0')).join('');
const sha=async u=>new Uint8Array(await s.digest('SHA-256',u));
const huella=async pub=>hex((await sha(pub)).subarray(0,8));
function revisa(){if(!s)throw new ErrorCripto('navegador','Este navegador no permite cifrado aquí. Abre la página con https en Safari o Chrome.')}

/* ---------- secretos de la persona ---------- */
const sinAcento=t=>t.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
const palabrasDe=t=>sinAcento(String(t)).split(/[^a-z]+/).filter(Boolean);
const normFrase=t=>palabrasDe(t).join(' ');
function alAzar(max){const lim=Math.floor(4294967296/max)*max,b=new Uint32Array(1);do{C.getRandomValues(b)}while(b[0]>=lim);return b[0]%max}      // sin sesgo
function nuevaFrase(lista,n){if(!lista||lista.length!==2048||new Set(lista.map(sinAcento)).size!==2048)throw new ErrorCripto('formato','La lista de palabras está incompleta.');return Array.from({length:n||7},()=>lista[alAzar(lista.length)]).join(' ')}
function a32(u){let v=0,b=0,t='';for(const x of u){v=(v<<8)|x;b+=8;while(b>=5){t+=B32[(v>>>(b-5))&31];b-=5;v&=(1<<b)-1}}if(b)t+=B32[(v<<(5-b))&31];return t}
const control=async t=>a32((await sha(te.encode('leo-control'+t))).subarray(0,5)).slice(0,4);
async function nuevoCodigo(){const t=a32(azar(20));return (t+await control(t)).match(/.{4}/g).join('-')}                                              // 160 bits + 4 letras de control
const normCodigo=t=>String(t).toUpperCase().replace(/O/g,'0').replace(/[IL]/g,'1').replace(/[^0-9A-Z]/g,'');
async function codigoValido(t){const c=normCodigo(t);return c.length===36&&[...c].every(x=>B32.includes(x))&&await control(c.slice(0,32))===c.slice(32)}

/* ---------- sobres: la clave privada cerrada con la frase o con el código ---------- */
async function claveDeSecreto(texto,sal,vueltas){
  const k=await s.importKey('raw',te.encode(texto),'PBKDF2',false,['deriveKey']);
  return s.deriveKey({name:'PBKDF2',hash:'SHA-256',salt:sal,iterations:vueltas},k,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
}
const adSobre=(tipo,kid)=>te.encode(`leo|1|sobre|${tipo}|${kid}`);
async function haceSobre(tipo,texto,d,kid){
  const sal=azar(16),iv=azar(12),k=await claveDeSecreto(texto,sal,VUELTAS);
  return {tipo,kdf:'PBKDF2-SHA-256',vueltas:VUELTAS,sal:b64(sal),iv:b64(iv),dato:b64(new Uint8Array(await s.encrypt({name:'AES-GCM',iv,additionalData:adSobre(tipo,kid)},k,d)))};
}
async function arma(pub,d,frase,codigo){
  const kid=await huella(pub);
  return {leo:1,kid,pub:b64(pub),sobres:[await haceSobre('frase',normFrase(frase),d,kid),await haceSobre('codigo',normCodigo(codigo),d,kid)]};
}
/* crea todo desde cero. Devuelve los secretos UNA vez; nadie los guarda */
async function crearLlaves(lista){
  revisa();const par=await s.generateKey(EC,true,['deriveBits']),j=await s.exportKey('jwk',par.privateKey),pub=new Uint8Array(await s.exportKey('raw',par.publicKey));
  const d=de64(j.d.replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-j.d.length%4)%4)),frase=nuevaFrase(lista,7),codigo=await nuevoCodigo();
  const llaves=await arma(pub,d,frase,codigo);d.fill(0);return {llaves,frase,codigo};
}
function valida(ll){
  if(!ll||ll.leo!==1||typeof ll.pub!=='string'||!Array.isArray(ll.sobres)||ll.sobres.length<2)throw new ErrorCripto('formato','El archivo de llaves no es válido.');
  const pub=de64(ll.pub);if(pub.length!==65||pub[0]!==4)throw new ErrorCripto('formato','La clave pública no es válida.');return pub;
}
async function dDe(ll,secreto){                 // abre el sobre que corresponda; devuelve la parte secreta de la clave privada
  revisa();const pub=valida(ll);if(await huella(pub)!==ll.kid)throw new ErrorCripto('alterado','El archivo de llaves está alterado.');
  const esCodigo=await codigoValido(secreto),pal=palabrasDe(secreto);
  if(!esCodigo&&pal.length!==7)throw new ErrorCripto('secreto',/\d/.test(String(secreto))?'El código no coincide: revisa que esté completo.':`La frase lleva 7 palabras; escribiste ${pal.length}.`);
  const so=ll.sobres.find(x=>x.tipo===(esCodigo?'codigo':'frase'));if(!so||!(so.vueltas>=100000&&so.vueltas<=1e7))throw new ErrorCripto('formato','El archivo de llaves no es válido.');
  const k=await claveDeSecreto(esCodigo?normCodigo(secreto):pal.join(' '),de64(so.sal),so.vueltas);
  try{return {pub,d:new Uint8Array(await s.decrypt({name:'AES-GCM',iv:de64(so.iv),additionalData:adSobre(so.tipo,ll.kid)},k,de64(so.dato)))}}
  catch(_){throw new ErrorCripto('secreto',esCodigo?'Ese código de recuperación no abre estas llaves.':'Frase incorrecta.')}
}
/* clave privada lista para usar, en un formato que el código no puede exportar */
async function abrirLlaves(ll,secreto){
  const {pub,d}=await dDe(ll,secreto);
  const k=await s.importKey('jwk',{kty:'EC',crv:'P-256',x:url64(pub.subarray(1,33)),y:url64(pub.subarray(33,65)),d:url64(d),ext:false},EC,false,['deriveBits']);
  d.fill(0);return {kid:ll.kid,priv:k,pub};
}
/* mismas claves, frase y código nuevos (para cuando se olvida uno de los dos) */
async function renovar(ll,secreto,lista){const {pub,d}=await dDe(ll,secreto),frase=nuevaFrase(lista,7),codigo=await nuevoCodigo(),llaves=await arma(pub,d,frase,codigo);d.fill(0);return {llaves,frase,codigo}}

/* ---------- cerrar y abrir datos ---------- */
async function llaveDe(priv,otra,epk,pub,tipo){
  const z=await s.deriveBits({name:'ECDH',public:await s.importKey('raw',otra,EC,false,[])},priv,256),h=await s.importKey('raw',z,'HKDF',false,['deriveKey']);
  return s.deriveKey({name:'HKDF',hash:'SHA-256',salt:une(epk,pub),info:te.encode('leo-fantasy/1/'+tipo)},h,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
}
const ad=(tipo,kid)=>te.encode(`leo|1|${tipo}|${kid}`);
const rellena=u=>{const r=new Uint8Array(Math.ceil((u.length+4)/BLOQUE)*BLOQUE);new DataView(r.buffer).setUint32(0,u.length);r.set(u,4);return r};
const vacia=u=>{const n=new DataView(u.buffer,u.byteOffset).getUint32(0);if(n>u.length-4)throw new ErrorCripto('alterado','El archivo está dañado.');return u.subarray(4,4+n)};
const igual=(a,b)=>a.length===b.length&&a.every((x,i)=>x===b[i]);
/* cierra bytes con la clave pública y comprueba, antes de devolver, que se pueden volver a abrir */
async function cerrar(ll,tipo,datos){
  revisa();const pub=valida(ll);if(await huella(pub)!==ll.kid)throw new ErrorCripto('alterado','El archivo de llaves está alterado.');
  const ef=await s.generateKey(EC,false,['deriveBits']),epk=new Uint8Array(await s.exportKey('raw',ef.publicKey)),iv=azar(12),k=await llaveDe(ef.privateKey,pub,epk,pub,tipo);
  const c=new Uint8Array(await s.encrypt({name:'AES-GCM',iv,additionalData:ad(tipo,ll.kid)},k,rellena(datos)));
  if(!igual(vacia(new Uint8Array(await s.decrypt({name:'AES-GCM',iv,additionalData:ad(tipo,ll.kid)},k,c))),datos))throw new ErrorCripto('alterado','La comprobación del cifrado falló.');
  return {leo:1,tipo,kid:ll.kid,epk,iv,c};
}
async function abrir(llave,x,tipo){
  if(!x||x.leo!==1||x.tipo!==tipo)throw new ErrorCripto('formato','El archivo no tiene el formato esperado.');
  if(x.kid!==llave.kid)throw new ErrorCripto('otra-clave','Los datos se cerraron con otras llaves.');
  let k,p;try{k=await llaveDe(llave.priv,x.epk,x.epk,llave.pub,tipo);p=await s.decrypt({name:'AES-GCM',iv:x.iv,additionalData:ad(tipo,x.kid)},k,x.c)}catch(_){throw new ErrorCripto('alterado','El archivo está dañado o alterado.')}
  return vacia(new Uint8Array(p));
}
/* como texto JSON (lo que publica el robot) */
const aTexto=x=>JSON.stringify({leo:1,tipo:x.tipo,kid:x.kid,epk:b64(x.epk),iv:b64(x.iv),c:b64(x.c)});
const deTexto=j=>{if(!j||j.leo!==1||!j.epk||!j.iv||!j.c)throw new ErrorCripto('formato','El archivo no tiene el formato esperado.');return {leo:1,tipo:j.tipo,kid:j.kid,epk:de64(j.epk),iv:de64(j.iv),c:de64(j.c)}};
const cerrarJSON=async(ll,tipo,o)=>aTexto(await cerrar(ll,tipo,te.encode(JSON.stringify(o))));
const abrirJSON=async(llave,j,tipo)=>JSON.parse(td.decode(await abrir(llave,deTexto(j),tipo)));
/* como archivo binario (la copia histórica). Lleva dentro los sobres: basta el archivo y la frase */
async function cerrarArchivo(ll,datos){const x=await cerrar(ll,'copia',datos),h=te.encode(JSON.stringify({llaves:ll,epk:b64(x.epk),iv:b64(x.iv),sha:hex(await sha(datos))})),n=new Uint8Array(4);new DataView(n.buffer).setUint32(0,h.length);return une(te.encode('LEOCOPIA'),n,h,x.c)}
function lomo(u){if(u.length<16||td.decode(u.subarray(0,8))!=='LEOCOPIA')throw new ErrorCripto('formato','Ese archivo no es una copia de la liga.');const n=new DataView(u.buffer,u.byteOffset+8,4).getUint32(0);let h;try{h=JSON.parse(td.decode(u.subarray(12,12+n)))}catch(_){throw new ErrorCripto('formato','La copia está dañada.')}return {h,c:u.subarray(12+n)}}
async function abrirArchivo(u,secreto,llavesNuevas){
  const {h,c}=lomo(u),llave=await abrirLlaves(llavesNuevas||h.llaves,secreto),p=await abrir(llave,{leo:1,tipo:'copia',kid:h.llaves.kid,epk:de64(h.epk),iv:de64(h.iv),c},'copia');
  if(hex(await sha(p))!==h.sha)throw new ErrorCripto('alterado','La copia no coincide con su huella.');return p;
}
/* ---------- memoria propia del robot: se cierra con una clave derivada de un secreto que ya tiene ---------- */
async function claveEstado(secreto){if(!secreto)throw new ErrorCripto('secreto','Falta el secreto del robot.');const h=await s.importKey('raw',te.encode(secreto),'HKDF',false,['deriveKey']);return s.deriveKey({name:'HKDF',hash:'SHA-256',salt:te.encode('leo-estado'),info:te.encode('1')},h,{name:'AES-GCM',length:256},false,['encrypt','decrypt'])}
async function cerrarEstado(secreto,o){const iv=azar(12);return JSON.stringify({leo:1,tipo:'estado',iv:b64(iv),c:b64(new Uint8Array(await s.encrypt({name:'AES-GCM',iv},await claveEstado(secreto),rellena(te.encode(JSON.stringify(o))))))})}
async function abrirEstado(secreto,j){return JSON.parse(td.decode(vacia(new Uint8Array(await s.decrypt({name:'AES-GCM',iv:de64(j.iv)},await claveEstado(secreto),de64(j.c))))))}
const Cripto={ErrorCripto,crearLlaves,abrirLlaves,renovar,valida,huella,cerrarJSON,abrirJSON,cerrarArchivo,abrirArchivo,lomo,cerrarEstado,abrirEstado,nuevaFrase,nuevoCodigo,codigoValido,normFrase,normCodigo,palabrasDe,sinAcento,VUELTAS};
raiz.Cripto=Cripto;if(typeof module!=='undefined'&&module.exports)module.exports=Cripto;
})(typeof globalThis!=='undefined'?globalThis:this);
