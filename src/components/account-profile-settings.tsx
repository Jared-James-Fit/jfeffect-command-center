import { supabase } from "@/integrations/supabase/client";
import { editCoachPovProfileFn } from "@/lib/pov/coach-pov-session.functions";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import { useAuth } from "@/lib/auth";
import { UserAvatar } from "@/components/user-avatar";
import { ProfilePictureCapture } from "@/components/profile-picture-capture";
import { Camera, Trash2, X, Phone as PhoneIcon, AlertTriangle, Check, Loader2 } from "lucide-react";
import { getStaffIdentity, saveStaffIdentity } from "@/lib/staff-identity.functions";
import { identityTextPatch, STAFF_IDENTITY_REFRESH_MS, type StaffIdentity, type IdentityText, type StaffIdentityPatch } from "@/lib/staff-identity";
import { refreshStaffIdentity } from "@/lib/staff-identity-cache";

type Props = { title?: string; roleLabel?: string; targetUserId?: string; onChanged?: () => void };
type Draft = Partial<IdentityText>;

/** The same editor serves staff and the admin's team profile. It never
 * changes the signed-in account or its legal credentials. */
export function AccountProfileSettings(props: Props) {
  const { coachPov } = useAuth();
  // The genuine staff editor must never receive an impersonated identity.
  return coachPov ? <CoachPovProfileSettings key={coachPov.id} title={props.title} roleLabel={props.roleLabel} /> : <StaffAccountProfileSettings {...props} />;
}

function StaffAccountProfileSettings({ title = "Your Profile", roleLabel, targetUserId, onChanged }: Props) {
  const { user, preview, role, viewOnly } = useAuth();
  const target = targetUserId ?? user?.id;
  const load = useServerFn(getStaffIdentity);
  const allowed = !!user && !!target && !preview && (!targetUserId || target === user.id || (role === "admin" && !viewOnly));
  const query = useQuery({
    queryKey: ["staff-identity", user?.id, target],
    enabled: allowed,
    queryFn: () => load({ data: { targetUserId: target! } }),
    refetchInterval: STAFF_IDENTITY_REFRESH_MS,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    staleTime: 5000,
  });
  if (!allowed) return null;
  if (query.isError && !query.data) return <Card className="space-y-3 p-4"><h3 className="font-semibold">{title}</h3><p className="text-sm text-destructive">{query.error instanceof Error ? query.error.message : "Couldn't load profile."}</p><Button variant="outline" onClick={() => void query.refetch()}>Try again</Button></Card>;
  if (!query.data) return <Card className="flex items-center gap-2 p-4 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading profile…</Card>;
  return <StaffProfileEditor key={target} identity={query.data} actorId={user!.id} title={title} roleLabel={roleLabel} onChanged={onChanged} />;
}

function StaffProfileEditor({ identity, actorId, title, roleLabel, onChanged }: { identity: StaffIdentity; actorId: string; title: string; roleLabel?: string; onChanged?: () => void }) {
  const qc = useQueryClient();
  const save = useServerFn(saveStaffIdentity);
  const [confirmed, setConfirmed] = useState(identity);
  const [draft, setDraft] = useState<Draft>({});
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [editingPhoto, setEditingPhoto] = useState(false);
  const [lastSaved, setLastSaved] = useState(false);
  const inflight = useRef(false);
  const confirmedRef = useRef(confirmed);
  const draftRef = useRef(draft);
  const photoEditorRef = useRef(false);

  // Refresh the saved baseline, without overwriting unsaved input.
  useEffect(() => {
    if (inflight.current) return;
    confirmedRef.current = identity;
    setConfirmed(identity);
    if (!identity.needsSync && (draftRef.current.name ?? identity.name).trim() === identity.name.trim() && (draftRef.current.phone ?? identity.phone).trim() === identity.phone.trim()) {
      draftRef.current = {};
      setDraft({});
      setFailure(null);
    }
  }, [identity]);
  const form = useMemo(() => ({ name: draft.name ?? confirmed.name, phone: draft.phone ?? confirmed.phone }), [draft, confirmed.name, confirmed.phone]);
  const pending = form.name.trim() !== confirmed.name.trim() || form.phone.trim() !== confirmed.phone.trim();
  let validation: string | null = null;
  try { identityTextPatch(confirmed, form); } catch (e) { validation = e instanceof Error ? e.message : "Check your profile details."; }

  function change(key: keyof IdentityText, value: string) {
    const next = { ...draftRef.current, [key]: value };
    if (!inflight.current && value.trim() === confirmedRef.current[key].trim()) delete next[key];
    draftRef.current = next;
    setDraft(next);
    setFailure(null);
    setLastSaved(false);
  }

  function acceptSaved(saved: StaffIdentity, snapshot?: Draft) {
    confirmedRef.current = saved;
    setConfirmed(saved);
    if (snapshot) {
      const next = { ...draftRef.current };
      for (const key of ["name", "phone"] as const) {
        if (next[key] === snapshot[key]) delete next[key];
      }
      draftRef.current = next;
      setDraft(next);
    }
    qc.setQueryData(["staff-identity", actorId, saved.userId], saved);
    refreshStaffIdentity(qc, saved);
    onChanged?.();
    setLastSaved(true);
  }

  async function persist(manual = false) {
    if (inflight.current || photoEditorRef.current) return;
    const base = confirmedRef.current;
    const snapshot = { ...draftRef.current };
    const next = { name: snapshot.name ?? base.name, phone: snapshot.phone ?? base.phone };
    let patch: StaffIdentityPatch;
    try {
      patch = identityTextPatch(base, next);
      if (manual && base.needsSync && !Object.keys(patch).length) {
        patch = { ...(next.name.trim() ? { name: next.name.trim() } : {}), phone: next.phone };
      }
    } catch (error) {
      setFailure(error instanceof Error ? error.message : "Check your profile details.");
      return;
    }
    if (!Object.keys(patch).length) return;
    inflight.current = true;
    setBusy(true);
    setFailure(null);
    try {
      const saved = await save({ data: { targetUserId: base.userId, ...patch } });
      acceptSaved(saved, snapshot);
      if (manual) toast.success("Profile updated");
    } catch (error) {
      setFailure(error instanceof Error ? error.message : "Profile couldn't be saved. Try again.");
      setLastSaved(false);
    } finally {
      inflight.current = false;
      setBusy(false);
    }
  }
  // Never adopt a first dirty edit as the baseline. Serialize requests, so
  // a slower save cannot overwrite newer typing within this editor.
  useEffect(() => {
    if (!pending || validation || busy || failure || editingPhoto) return;
    const timer = window.setTimeout(() => void persist(), 650);
    return () => window.clearTimeout(timer);
    // persist reads the current refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.name, form.phone, pending, validation, busy, failure, editingPhoto]);

  async function persistPicture(path: string | null) {
    if (inflight.current) throw new Error("Finish saving the current changes first.");
    inflight.current = true;
    setBusy(true);
    setFailure(null);
    try {
      const saved = await save({ data: { targetUserId: confirmedRef.current.userId, avatar: path } });
      acceptSaved(saved);
      setEditingPhoto(false);
      photoEditorRef.current = false;
      toast.success(path ? "Profile picture updated" : "Profile picture removed");
    } catch (error) {
      setFailure(error instanceof Error ? error.message : "Could not save picture.");
      throw error;
    } finally {
      inflight.current = false;
      setBusy(false);
    }
  }
  const path = confirmed.avatar;
  const onRemove = async () => {
    if (!path || !confirm("Remove this profile picture? Initials will be shown instead.")) return;
    try { await persistPicture(null); }
    catch (error) { toast.error(error instanceof Error ? error.message : "Could not remove picture"); }
  };
  const openPhoto = () => {
    photoEditorRef.current = true;
    setEditingPhoto(true);
    setFailure(null);
  };
  const closePhoto = () => {
    photoEditorRef.current = false;
    setEditingPhoto(false);
    setFailure(null);
  };

  return <Card className="border-border bg-card p-4 sm:p-6 space-y-5" data-staff-profile-editor>
    <div><h3 className="text-sm font-semibold">{title}</h3>{roleLabel && <div className="mt-1 text-xs text-primary font-semibold">{roleLabel}</div>}</div>
    {!editingPhoto ? <div className="flex items-center gap-4">
      <UserAvatar src={path} name={form.name} size={64} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-base font-bold">{form.name || confirmed.name}</div>
        <div className="mt-2 flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={busy} onClick={openPhoto}><Camera className="mr-2 h-3.5 w-3.5" />{path ? "Replace photo" : "Upload photo"}</Button>
          {path && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void onRemove()} className="text-destructive hover:text-destructive"><Trash2 className="mr-2 h-3.5 w-3.5" />Remove</Button>}
        </div>
      </div>
    </div> : <div className="space-y-3 rounded-lg border border-border bg-secondary/30 p-4">
      <div className="flex items-center justify-between"><div className="text-sm font-semibold">Update profile picture</div><Button size="sm" variant="ghost" disabled={busy} onClick={closePhoto} aria-label="Close photo editor"><X className="h-4 w-4" /></Button></div>
      <ProfilePictureCapture userId={confirmed.userId} currentUrl={path} onUploaded={persistPicture} allowFileUpload mode="admin" hidePreviewThumbnail />
    </div>}
    <form className="space-y-4" onSubmit={e => { e.preventDefault(); void persist(true); }}>
      <div className="space-y-2">
        <Label htmlFor={`acct-name-${confirmed.userId}`}>Display name</Label>
        <Input id={`acct-name-${confirmed.userId}`} value={form.name} maxLength={150} onChange={e => change("name", e.target.value)} onBlur={() => { if (!validation && pending && !failure) void persist(); }} placeholder="Your name" />
        <p className="text-xs text-muted-foreground">Shown in the team, messages and coaching areas.</p>
      </div>
      <div className="space-y-2">
        <Label htmlFor={`acct-phone-${confirmed.userId}`} className="flex items-center gap-1.5"><PhoneIcon className="h-3.5 w-3.5" /> Phone number</Label>
        <Input id={`acct-phone-${confirmed.userId}`} type="tel" inputMode="tel" maxLength={40} value={form.phone} onChange={e => change("phone", e.target.value)} onBlur={() => { if (!validation && pending && !failure) void persist(); }} placeholder="+1 204 555 0123" />
        <p className="text-xs text-muted-foreground">{form.phone.trim() ? "Synced with the coaching contact number." : "Add a contact number if clients need to call this coach."}</p>
      </div>
      {(failure || validation) && <div role="alert" className="flex gap-2 rounded-md border border-destructive/30 p-2 text-xs text-destructive"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /><span>{validation || failure}</span></div>}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
        <div role="status" aria-live="polite" className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          {busy ? <><Loader2 className="h-3.5 w-3.5 animate-spin" /> Saving…</> : failure ? "Not saved · retry" : pending ? "Unsaved changes" : confirmed.needsSync ? "Profile records need syncing" : <><Check className="h-3.5 w-3.5 text-emerald-500" /> {lastSaved ? "Saved and synced" : "Up to date"}</>}
        </div>
        <Button type="submit" disabled={busy || editingPhoto || !!validation || (!pending && !confirmed.needsSync)} className="shrink-0">{busy ? "Saving…" : failure && pending ? "Retry save" : "Save changes"}</Button>
      </div>
    </form>
  </Card>;
}

/** Coach POV uses its isolated read transport and reviewed, audited writes only. */
function CoachPovProfileSettings({title = "Your Profile", roleLabel}: Pick<Props, "title" | "roleLabel">) {
  const { user, coachPov } = useAuth();
  const query = useQuery({
    queryKey: ["coach-pov-profile", coachPov?.id, user?.id],
    enabled: !!coachPov && !!user,
    queryFn: async () => {
      const [p,c] = await Promise.all([
        supabase.from("profiles").select("full_name, phone, avatar_url").eq("id",user!.id).single(),
        supabase.from("coaches").select("full_name, phone, profile_picture_url").eq("id",coachPov!.coachId).eq("user_id",user!.id).single(),
      ]);
      if(p.error || c.error || !p.data || !c.data) throw new Error(p.error?.message || c.error?.message || "Coach profile unavailable.");
      return {name:p.data.full_name || c.data.full_name || coachPov!.name,phone:c.data.phone ?? p.data.phone ?? "",avatar:p.data.avatar_url ?? c.data.profile_picture_url ?? null};
    },
  });
  if(query.isError && !query.data) return <Card className="space-y-3 p-4"><h3 className="font-semibold">{title}</h3><p className="text-sm text-destructive">{query.error.message}</p><Button variant="outline" onClick={()=>void query.refetch()}>Try again</Button></Card>;
  if(!query.data || !coachPov) return <Card className="p-4 text-sm text-muted-foreground">Loading coach profile…</Card>;
  return <CoachPovProfileEditor key={coachPov.id} identity={query.data} title={title} roleLabel={roleLabel} />;
}
function CoachPovProfileEditor({identity,title,roleLabel}:{identity:IdentityText & {avatar:string|null};title:string;roleLabel?:string}) {
  const {coachPov} = useAuth();
  const qc = useQueryClient();
  const save = useServerFn(editCoachPovProfileFn);
  const [baseline,setBaseline] = useState<IdentityText>(identity);
  const [name,setName] = useState(identity.name);
  const [phone,setPhone] = useState(identity.phone);
  const [busy,setBusy] = useState(false);
  const [failure,setFailure] = useState<string|null>(null);
  const canEditProfile = !!coachPov && coachPov.mode === "edit" && Date.parse(coachPov.editUntil ?? "") > Date.now();
  const dirtyName = name.trim() !== baseline.name.trim();
  const dirtyPhone = phone.trim() !== baseline.phone.trim();
  const valid = (!dirtyName || (name.trim().length > 0 && name.trim().length <= 120)) && (!dirtyPhone || /^\+?[1-9]\d{7,14}$/.test(phone.trim().replace(/[\s\-()]/g,"")));
  const persist = async () => {
    if(!coachPov || !canEditProfile || busy || !valid || (!dirtyName && !dirtyPhone)) return;
    setBusy(true);setFailure(null);
    try {
      if(dirtyName) {
        await save({data:{sessionId:coachPov.id,field:"full_name",value:name.trim()}});
        setBaseline(previous=>({...previous,name:name.trim()}));
      }
      if(dirtyPhone) {
        await save({data:{sessionId:coachPov.id,field:"phone",value:phone.trim()}});
        setBaseline(previous=>({...previous,phone:phone.trim()}));
      }
      toast.success("Coach profile updated");
    } catch(e) {setFailure(e instanceof Error?e.message:"Could not save changes.");}
    finally {
      void qc.invalidateQueries({queryKey:["coach-pov-profile",coachPov.id]});
      void qc.invalidateQueries({queryKey:["app-shell-me"]});
      setBusy(false);
    }
  };
  return <Card className="space-y-4 p-4 sm:p-6">
    <div><h3 className="font-semibold">{title}</h3>{roleLabel && <p className="text-xs text-primary">{roleLabel}</p>}</div>
    <div className="flex items-center gap-3"><UserAvatar src={identity.avatar} name={name} size={64}/><p className="font-semibold">{name}</p></div>
    <p className="text-xs text-muted-foreground">Turn on Edit in the POV banner to update the name and phone. Photos and account credentials remain protected.</p>
    <form className="space-y-3" onSubmit={e=>{e.preventDefault();void persist();}}>
      <div className="space-y-1"><Label htmlFor="coach-pov-name">Display name</Label><Input id="coach-pov-name" readOnly={!canEditProfile} disabled={busy} value={name} maxLength={120} onChange={e=>setName(e.target.value)}/></div>
      <div className="space-y-1"><Label htmlFor="coach-pov-phone">Phone number</Label><Input id="coach-pov-phone" type="tel" readOnly={!canEditProfile} disabled={busy} value={phone} maxLength={40} onChange={e=>setPhone(e.target.value)}/></div>
      {failure && <p role="alert" className="text-sm text-destructive">{failure}</p>}
      {!valid && <p className="text-xs text-destructive">Enter a valid display name and phone number.</p>}
      <Button type="submit" disabled={!canEditProfile || busy || !valid || (!dirtyName && !dirtyPhone)}>{busy?"Saving…":"Save changes"}</Button>
    </form>
  </Card>;
}
