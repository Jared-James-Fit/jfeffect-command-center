import {createClient} from "@supabase/supabase-js";
import type {Database} from "@/integrations/supabase/types";
import {getCoachPovBoot,isCoachPovGrant,coachPovUser} from "./coach-pov-browser";
import {allowedCoachPovRequest,allowedCoachPovStorage,allowedCoachPovWrite,coachPovReadHeaders,coachPovStorageHeaders,coachPovUploadTarget,coachPovWriteHeaders,isSignedUploadPut,COACH_POV_REFUSAL,COACH_POV_UPLOAD_MAX} from "./coach-pov-transport";
import {base64ToBytes,bytesToBase64} from "./base64";

const refuse = () => new Response(JSON.stringify({code:"42501",message:COACH_POV_REFUSAL}),{status:403,headers:{"content-type":"application/json"}});
const authError=()=>({data:null,error:new Error(COACH_POV_REFUSAL)});

export function createCoachPovClient(base:string,key:string) {
  // A separate, non-persisted client. No coach or administrator tokens enter
  // this object. All private data is read through the actor-authenticated bridge.
  const client=createClient<Database>(base,key,{
    auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false,storageKey:"jf-coach-pov-inert"},
    global:{fetch:async(input,init)=>{
      const p=getCoachPovBoot();
      if (!isCoachPovGrant(p) || Date.parse(p.expiresAt)<=Date.now()) return refuse();
      const request=new Request(input,init);
      const url=new URL(request.url);
      const path=url.pathname+url.search;
      const method=request.method;
      // Edit mode files (uploads, signed links): as the admin themselves, checked server-side (storageCoachPovFn).
      if(url.origin===new URL(base).origin && p.targetRole!=="finance" && allowedCoachPovStorage(path,method)){
        const fail=(message:string,status=403)=>new Response(JSON.stringify({statusCode:String(status),error:"Coach POV",message}),{status,headers:{"content-type":"application/json"}});
        // Uploads of any size (videos): a one-time link made server-side, then the bytes go straight to storage.
        const raw:any=input instanceof Request?undefined:init?.body;
        const sendTo=async(signed:string)=>{
          const own=raw instanceof FormData||raw instanceof Blob||raw instanceof ArrayBuffer||ArrayBuffer.isView(raw)||typeof raw==="string";
          const headers=new Headers();
          for(const h of ["x-upsert","cache-control",...(raw instanceof FormData?[]:["content-type"])]){const v=request.headers.get(h);if(v)headers.set(h,v);}
          return fetch(new URL(signed,base),{method:"PUT",headers,body:(own?raw:await request.arrayBuffer()) as BodyInit});
        };
        if(isSignedUploadPut(path,method)){
          try { return await sendTo(path); } catch(e) { return fail(e instanceof Error&&e.message?e.message:"Upload failed",502); }
        }
        const upload=coachPovUploadTarget(path,method);
        if(upload){
          try {
            const {signCoachPovUploadFn}=await import("./coach-pov-session.functions");
            const {url:signed}=await signCoachPovUploadFn({data:{sessionId:p.id,...upload,upsert:request.headers.get("x-upsert")==="true"}});
            return await sendTo(signed);
          } catch(e) {
            return fail(e instanceof Error&&e.message?e.message:COACH_POV_REFUSAL);
          }
        }
        try {
          const bytes=method==="GET"||method==="HEAD"?null:new Uint8Array(await request.arrayBuffer());
          if(bytes&&bytes.byteLength>COACH_POV_UPLOAD_MAX)return fail("That file is too big to upload from the coach view (25 MB max).",413);
          const {storageCoachPovFn}=await import("./coach-pov-session.functions");
          const result=await storageCoachPovFn({data:{sessionId:p.id,request:{
            path,method:method as "GET"|"HEAD"|"POST"|"PUT"|"DELETE",headers:coachPovStorageHeaders(request.headers),
            ...(bytes?{bodyBase64:bytesToBase64(bytes)}:{}),
          }}});
          return new Response(result.bodyBase64===null?null:(base64ToBytes(result.bodyBase64) as BodyInit),{status:result.status,headers:result.headers});
        } catch(e) {
          return fail(e instanceof Error&&e.message?e.message:COACH_POV_REFUSAL);
        }
      }
      // Edit mode: a change goes as the admin themselves, checked server-side (writeCoachPovRestFn).
      if(url.origin===new URL(base).origin && p.targetRole!=="finance" && !allowedCoachPovRequest(path,method) && allowedCoachPovWrite(path,method)){
        try {
          const {writeCoachPovRestFn}=await import("./coach-pov-session.functions");
          const result=await writeCoachPovRestFn({data:{sessionId:p.id,request:{
            path,method,headers:coachPovWriteHeaders(request.headers),
            ...(method!=="DELETE"||request.body?{body:await request.text()}:{}),
          }}});
          return new Response(result.body,{status:result.status,headers:result.headers});
        } catch(e) {
          const message=e instanceof Error&&e.message?e.message:COACH_POV_REFUSAL;
          return new Response(JSON.stringify({code:"42501",message}),{status:403,headers:{"content-type":"application/json"}});
        }
      }
      if(url.origin!==new URL(base).origin || !allowedCoachPovRequest(path,method) ||
         (method!=="GET" && method!=="HEAD" && method!=="POST")) return refuse();
      try {
        const {readCoachPovRestFn}=await import("./coach-pov-session.functions");
        const result=await readCoachPovRestFn({data:{sessionId:p.id,request:{
          path,method,headers:coachPovReadHeaders(request.headers),adminView:p.targetRole==="finance",
          ...(method==="POST"?{body:await request.text()}:{}),
        }}});
        return new Response(method==="HEAD"?null:result.body,{status:result.status,headers:result.headers});
      } catch { return refuse(); }
    }},
  });

  // Never open a live socket under the administrator identity, send presence,
  // mint a token, or change the target's authentication settings.
  const inertChannel:any={
    on:()=>inertChannel,subscribe:()=>inertChannel,
    unsubscribe:async()=>"ok",track:async()=>"error",untrack:async()=>"ok",
    send:async()=>"error",presenceState:()=>({}),
  };
  const auth = new Proxy({}, {get:(_,prop)=>{
    if(prop==="getUser")return async()=>{
      const p=getCoachPovBoot();
      return isCoachPovGrant(p)?{data:{user:coachPovUser(p)},error:null}:{data:{user:null},error:new Error(COACH_POV_REFUSAL)};
    };
    if(prop==="getSession")return async()=>({data:{session:null},error:null});
    if(prop==="onAuthStateChange")return ()=>({data:{subscription:{unsubscribe:()=>{}}}});
    if(prop==="mfa" || prop==="admin")return new Proxy({},{get:()=>async()=>authError()});
    return async()=>authError();
  }});
  return new Proxy(client,{get(target,prop,receiver){
    if(prop==="auth")return auth;
    if(prop==="channel")return ()=>inertChannel;
    if(prop==="getChannels")return ()=>[];
    if(prop==="removeChannel")return async()=>"ok";
    if(prop==="removeAllChannels")return async()=>[];
    if(prop==="realtime")return {connect:()=>{},disconnect:()=>{},setAuth:async()=>{},getChannels:()=>[],isConnected:()=>false};
    const value=Reflect.get(target,prop,target);
    return typeof value==="function"?value.bind(target):value;
  }});
}
