// SPDX-License-Identifier: AGPL-3.0-or-later
// Same home-relay envelope as module pages; no private object result passes through the site in plaintext.
const enc=new TextEncoder();
const bytes=(s:string)=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
const b64=(buffer:ArrayBuffer|Uint8Array)=>{let s='';for(const c of new Uint8Array(buffer))s+=String.fromCharCode(c);return btoa(s);};
export async function keeperCall(env:string,module:string,pub:string,action:string,args:Record<string,unknown>,send:(envelope:Record<string,string>)=>Promise<Record<string,unknown>>):Promise<Record<string,unknown>> {
 const crypto=globalThis.crypto.subtle;
 const mine=await crypto.generateKey({name:'ECDH',namedCurve:'P-256'},false,['deriveBits']);
 const pk=b64(await crypto.exportKey('raw',mine.publicKey));
 const peer=await crypto.importKey('raw',bytes(pub),{name:'ECDH',namedCurve:'P-256'},false,[]);
 const shared=await crypto.deriveBits({name:'ECDH',public:peer},mine.privateKey,256);
 const material=await crypto.importKey('raw',shared,'HKDF',false,['deriveKey']);
 const id=Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');
 const key=(direction:string)=>crypto.deriveKey({name:'HKDF',hash:'SHA-256',salt:enc.encode(`${env}|${module}|${id}`),info:enc.encode(`freedom-home-relay/1 ${direction}`)},material,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
 const iv=globalThis.crypto.getRandomValues(new Uint8Array(12));
 const ct=await crypto.encrypt({name:'AES-GCM',iv,additionalData:enc.encode(id)},await key('req'),enc.encode(JSON.stringify({action,args,ts:Date.now()})));
 const answer=await send({id,pk,iv:b64(iv),ct:b64(ct)});
 if(typeof answer.iv!=='string'||typeof answer.ct!=='string')throw new Error('keeper_unavailable');
 const plain=await crypto.decrypt({name:'AES-GCM',iv:bytes(answer.iv),additionalData:enc.encode(id)},await key('res'),bytes(answer.ct));
 const result=JSON.parse(new TextDecoder().decode(plain));
 if(result?.ok!==true)throw new Error(result?.error==='not_found'?'not_found':'keeper_refused');
 if(!result.result||typeof result.result!=='object'||Array.isArray(result.result))throw new Error('invalid_keeper_answer');
 return result.result;
}
