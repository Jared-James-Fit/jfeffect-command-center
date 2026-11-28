import {useRef,useState} from "react";
import {Camera,Check,ChevronDown,Film,Loader2,Plus,Upload} from "lucide-react";
import {Button} from "@/components/ui/button";
import {Dialog,DialogContent,DialogHeader,DialogTitle} from "@/components/ui/dialog";
import {LiftVideoPlayer} from "@/components/lift-video-player";
import {ExistingLiftPicker,type Clip} from "./existing-lift-picker";
import {useFilmCamera} from "@/components/camera/use-film-camera";
import {getFileSignedUrl,type NfFile} from "@/lib/native-forms";
import {supabase} from "@/integrations/supabase/client";
import {toast} from "sonner";

type Props={clientId?:string;files:NfFile[];value:string;readOnly:boolean;busy?:string;onUpload:(file:File)=>void;onReplace:(id:string,file:File)=>void;onRemove:(id:string)=>void;onPick:(clip:Clip|null)=>void};

/** Resolve only the athlete's own linked media using normal authenticated RLS.
 * No public URLs or staff/service-role bypass. Load the video only when requested. */
async function linkedUrl(clientId:string,ref:string){
 const db=supabase as any;
 if(!/^(set|lift):[0-9a-f-]{36}$/i.test(ref))throw Error("Invalid video");
 const isSet=ref.startsWith("set:");
 const q=isSet?db.from("pl_set_videos").select("storage_path").eq("id",ref.slice(4)).eq("client_id",clientId).is("deleted_at",null):db.from("lift_videos").select("video_storage_path").eq("id",ref.slice(5)).eq("client_id",clientId).neq("status","Archived");
 const {data,error}=await q.maybeSingle();
 const path=isSet?data?.storage_path:data?.video_storage_path;
 if(error||!path)throw Error("Video unavailable");
 const {data:signed,error:signError}=await supabase.storage.from(isSet?"message-attachments":"lift-videos").createSignedUrl(path,600);
 if(signError||!signed)throw Error("Could not open video");
 return signed.signedUrl;
}
export function LiftRequestMedia({clientId,files,value,readOnly,busy,onUpload,onReplace,onRemove,onPick}:Props){
 const [open,setOpen]=useState(false),[history,setHistory]=useState(false);
 const [preview,setPreview]=useState<string|null>(null),[loading,setLoading]=useState(false);
 const input=useRef<HTMLInputElement>(null);
 const replaceId=useRef<string|null>(null);
 const linked=/^(set|lift):[0-9a-f-]{36}$/i.test(value);
 const count=files.length+Number(linked);
 const disabled=readOnly||!!busy;
 const upload=(f:File)=>{const id=replaceId.current;replaceId.current=null;if(id)onReplace(id,f);else onUpload(f);};
 const cam=useFilmCamera({title:"Record lift",maxSeconds:120,onClip:upload,onLibrary:()=>input.current?.click()});
 function chooseFile(id:string|null=null){replaceId.current=id;setOpen(false);input.current?.click();}
 function record(){replaceId.current=null;setOpen(false);if(!cam.start())input.current?.click();}
 async function play(file?:NfFile){setLoading(true);try{const url=file?await getFileSignedUrl(file.storage_path):await linkedUrl(clientId!,value);setOpen(false);setPreview(url);}catch(e){toast.error(e instanceof Error?e.message:"Video unavailable");}finally{setLoading(false);}}
 return <div className="w-full min-w-0" data-lift-single-media>
   <input ref={input} type="file" accept="video/*" className="hidden" disabled={disabled} onChange={e=>{const file=e.target.files?.[0];e.target.value="";if(file)upload(file);}}/>
   {(!readOnly||count>0)&&<button type="button" aria-expanded={open} disabled={!!busy} onClick={()=>setOpen(v=>!v)} className="flex min-h-11 w-full items-center gap-2 rounded-lg border border-border px-2.5 text-left text-sm font-medium">
     {busy?<Loader2 className="h-4 w-4 animate-spin"/>:count?<span className="grid h-8 w-10 shrink-0 place-items-center rounded bg-muted"><Film className="h-4 w-4"/></span>:<Plus className="h-4 w-4"/>}
     <span className="min-w-0 flex-1 truncate">{busy==="uploading"?"Uploading…":busy==="replacing"?"Replacing…":busy==="removing"?"Removing…":count>1?`${count} videos attached`:count?"Video attached":"Add video"}</span>{count>0&&!busy&&<Check className="h-4 w-4 shrink-0 text-success"/>}<ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground"/>
   </button>}
   {open&&!busy&&<div className="mt-1 space-y-1 rounded-lg border bg-background p-1.5" data-lift-media-options>
     {files.map((file,i)=><div key={file.id} className="flex min-w-0 flex-wrap items-center gap-1 border-b pb-1 last:border-0"><Button type="button" variant="ghost" size="sm" disabled={loading} className="min-h-11 min-w-0 flex-1 justify-start" onClick={()=>void play(file)}><Film className="mr-1 h-4 w-4"/>{files.length>1?`Play video ${i+1}`:"Play video"}</Button>{!readOnly&&<><Button type="button" variant="ghost" size="sm" className="min-h-11" onClick={()=>chooseFile(file.id)}>Replace</Button><Button type="button" variant="ghost" size="sm" className="min-h-11 text-destructive" onClick={()=>{if(confirm("Remove this video?")){setOpen(false);onRemove(file.id);}}}>Remove</Button></>}</div>)}
     {linked&&<div className="flex items-center gap-1"><Button type="button" variant="ghost" size="sm" disabled={loading||!clientId} className="min-h-11 flex-1 justify-start" onClick={()=>void play()}>Play logged video</Button>{!readOnly&&<Button type="button" variant="ghost" size="sm" className="min-h-11 text-destructive" onClick={()=>{setOpen(false);onPick(null);}}>Unlink</Button>}</div>}
     {!readOnly&&<><Button type="button" variant="ghost" className="min-h-11 w-full justify-start" onClick={()=>chooseFile()}><Upload className="mr-2 h-4 w-4"/>{count?"Add another from phone":"Upload from phone"}</Button>
     {clientId&&<Button type="button" variant="ghost" className="min-h-11 w-full justify-start" onClick={()=>{setOpen(false);setHistory(true);}}><Film className="mr-2 h-4 w-4"/>{linked?"Change logged lift":"Select from workout history"}</Button>}
     <Button type="button" variant="ghost" className="min-h-11 w-full justify-start" onClick={record}><Camera className="mr-2 h-4 w-4"/>Record video</Button></>}
   </div>}
   {clientId&&<ExistingLiftPicker clientId={clientId} value={value} disabled={disabled} controlledOpen={history} onOpenChange={setHistory} onPick={onPick}/>}
   {cam.element}
   <Dialog open={!!preview} onOpenChange={v=>{if(!v)setPreview(null);}}><DialogContent className="max-h-[85svh] overflow-y-auto"><DialogHeader><DialogTitle>Lift video</DialogTitle></DialogHeader>{preview&&<LiftVideoPlayer src={preview} title="Lift video"/>}</DialogContent></Dialog>
 </div>;
}
