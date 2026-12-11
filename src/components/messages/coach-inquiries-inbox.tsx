import { useState } from "react";
import { MessageCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ChatListRow, CHAT_ROW_AVATAR } from "@/components/messages/chat-list-row";
import { ActionCount, CoachingActionList, CoachingActionSheet } from "@/components/messages/coaching-action-inbox";
import { COACH_SERVICES, choiceLabel, type CoachingInquiry } from "@/lib/crew-preferences";
import { useUpdateCoachInquiry } from "@/lib/crew-preferences.queries";
export function CoachInquiriesInbox({ inquiries, onOpenDirect, onOpenClient }: { inquiries: CoachingInquiry[]; onOpenDirect:(id:string)=>void; onOpenClient:(id:string)=>void }) {
  const [open,setOpen]=useState(false);
  const [selected,setSelected]=useState<string|null>(null);
  const update=useUpdateCoachInquiry();
  const active=inquiries.filter(x=>x.status!=="closed");
  const pending=active.filter(x=>x.status==="needs_reply"||x.status==="follow_up");
  const items=active.map(x=>({id:x.id,personId:x.applicant_user_id,person:x.person,at:x.pending_at??x.created_at,issue:x.status==="needs_reply"?"Coaching inquiry":x.status==="follow_up"?"Follow-up due":"Awaiting reply",action:x.status==="waiting"?"Open conversation":"Respond",context:x.service==="unsure"?"Not sure yet":choiceLabel(COACH_SERVICES,x.service),urgent:x.status!=="waiting"}));
  const top=items.find(x=>x.urgent)??items[0];
  const current=active.find(x=>x.id===selected);
  const change=async(action:"close"|"follow_up"|"clear_follow_up")=>{
    if(!current)return;
    try{await update.mutateAsync({id:current.id,action});if(action==="close")setSelected(null);toast.success(action==="close"?"Inquiry closed":action==="follow_up"?"Follow-up set for tomorrow":"Follow-up cleared");}catch(e:any){toast.error(e.message??"Couldn't update inquiry");}
  };
  if(!active.length)return null;
  return <>
    <ChatListRow data-workspace-row data-workspace-urgent={pending.length>0||undefined} avatar={<span className="flex shrink-0 items-center justify-center rounded-full bg-muted" style={{width:CHAT_ROW_AVATAR,height:CHAT_ROW_AVATAR}}><MessageCircle className="h-5 w-5"/></span>} name="Coaching inquiries" preview={top?`${top.person} · ${top.issue}`:"Nothing waiting"} at={top?.at} unread={pending.length>0} unreadLabel="Coaching inquiries need a response" after={<ActionCount count={pending.length}/>} onClick={()=>{setSelected(null);setOpen(true);}}/>
    <CoachingActionSheet open={open} onOpenChange={setOpen} title="Coaching inquiries" count={pending.length} filter="all" onFilter={null}
      onBack={current?()=>setSelected(null):undefined}
      list={<CoachingActionList items={items} onOpen={setSelected}/>}
      detail={current&&<div className="space-y-3"><p className="text-lg font-semibold">{current.person}</p><p className="text-sm text-muted-foreground">{current.service==="unsure"?"Not sure yet":choiceLabel(COACH_SERVICES,current.service)}{current.location?` · ${current.location}`:""}</p><Button className="w-full" onClick={()=>{setOpen(false);if(current.group_id)onOpenDirect(current.group_id);else if(current.client_id)onOpenClient(current.client_id);}}>Open conversation</Button><Button variant="outline" className="w-full" disabled={update.isPending} onClick={()=>void change(current.follow_up_at?"clear_follow_up":"follow_up")}>{current.follow_up_at?"Clear follow-up":"Follow up tomorrow"}</Button><Button variant="ghost" className="w-full text-muted-foreground" disabled={update.isPending} onClick={()=>void change("close")}>Close inquiry</Button></div>}/>
  </>;
}
