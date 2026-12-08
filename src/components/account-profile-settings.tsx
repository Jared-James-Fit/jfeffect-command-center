import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { readOwnTeamProfilePhoto, saveOwnTeamProfilePhoto, refreshOwnTeamPhoto } from "@/lib/team-profile-photo";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ActionButton } from "@/components/action-button";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { UserAvatar } from "@/components/user-avatar";
import { ProfilePictureCapture } from "@/components/profile-picture-capture";
import { Camera, Trash2, X, Phone as PhoneIcon, AlertTriangle } from "lucide-react";
import { useAutosave } from "@/hooks/use-autosave";
import { SavedIndicator } from "@/components/saved-indicator";
import { editCoachPovProfileFn } from "@/lib/pov/coach-pov-session.functions";

/**
 * Self-serve profile card for admin and coach accounts.
 * - Lets the signed-in user upload / replace / remove their profile picture.
 * - Lets them update their display name (and the coaches row if they're a coach).
 * - Mirrors the picture into `coaches.profile_picture_url` when the user has a coach row,
 *   so it shows in the rest of the app.
 */
export function AccountProfileSettings({
  title = "Your Profile",
  roleLabel,
}: {
  title?: string;
  roleLabel?: string;
}) {
  const { user, coachPov, preview } = useAuth();
  const qc = useQueryClient();
  const canEditProfile=!coachPov || (coachPov.mode==="edit" && Date.parse(coachPov.editUntil??"")>Date.now());
  const { data: path = null, isPending: photoLoading } = useQuery({
    queryKey: ["account-profile-photo", user?.id],
    enabled: !!user && !coachPov,
    queryFn: () => readOwnTeamProfilePhoto(user!.id),
  });
  const [povPath, setPovPath] = useState<string | null>(null);
  const shownPath = coachPov ? povPath : path;
  const [fullName, setFullName] = useState("");
  const [originalName, setOriginalName] = useState("");
  const [phone, setPhone] = useState("");
  const [originalPhone, setOriginalPhone] = useState("");
  const [coachId, setCoachId] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);

  const refresh = async () => {
    if (!user) return;
    const [{ data: profile }, { data: coach }] = await Promise.all([
      supabase.from("profiles").select("full_name, phone").eq("id", user.id).maybeSingle(),
      supabase.from("coaches").select("id, profile_picture_url, full_name, phone").eq("user_id", user.id).maybeSingle(),
    ]);
    if (coachPov) setPovPath(coach?.profile_picture_url ?? null);
    const name = coach?.full_name || profile?.full_name || user.email || "";
    const ph = (coach?.phone ?? (profile as any)?.phone ?? "") as string;
    setFullName(name);
    setOriginalName(name);
    setPhone(ph);
    setOriginalPhone(ph);
    setCoachId(coach?.id ?? null);
  };

  useEffect(() => {
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  const persistPicture = async (storagePath: string | null) => {
    if (!user || coachPov || preview) throw new Error("Open your own account to change your photo.");
    await saveOwnTeamProfilePhoto(user.id, storagePath);
    refreshOwnTeamPhoto(qc, user.id, storagePath);
  };

  const onUploaded = async (storagePath: string) => {
    await persistPicture(storagePath);
    setEditing(false);
  };

  const onRemove = async () => {
    if (!path) return;
    if (!confirm("Remove your profile picture? Initials will be shown instead.")) return;
    setRemoving(true);
    try {
      await persistPicture(null);
      // Do not delete a stored photo that may still be referenced by another surface.
      toast.success("Profile picture removed");
    } catch (e: any) {
      toast.error(e?.message ?? "Could not remove picture");
    } finally {
      setRemoving(false);
    }
  };

  const { state: nameSaveState } = useAutosave({
    key: user ? `acct-name-${user.id}` : null,
    value: fullName,
    enabled: !!user && canEditProfile && fullName.trim().length > 0 && fullName.trim() !== originalName.trim(),
    onSave: async (next) => {
      if (!user) return;
      const trimmed = next.trim();
      if (!trimmed) return;
      if(coachPov){
        if(!canEditProfile)throw Error("Switch on Edit in the coach POV banner first.");
        await editCoachPovProfileFn({data:{sessionId:coachPov.id,field:"full_name",value:trimmed}});
        setOriginalName(trimmed);
        return;
      }
      // a failed write must show as failed (and retry), never as saved
      const { error } = await supabase.from("profiles").update({ full_name: trimmed }).eq("id", user.id);
      if (error) throw error;
      if (coachId) {
        const { error: coachError } = await supabase.from("coaches").update({ full_name: trimmed }).eq("id", coachId);
        if (coachError) throw coachError;
      }
      setOriginalName(trimmed);
    },
  });

  const phoneValid = (v: string) => /^\+?[1-9]\d{7,14}$/.test(v.replace(/[\s\-()]/g, ""));
  const { state: phoneSaveState } = useAutosave({
    key: user ? `acct-phone-${user.id}` : null,
    value: phone,
    enabled: !!user && canEditProfile && phone.trim() !== originalPhone.trim() && phoneValid(phone.trim()),
    onSave: async (next) => {
      if (!user) return;
      const trimmed = next.trim();
      if(coachPov){
        if(!canEditProfile)throw Error("Switch on Edit in the coach POV banner first.");
        await editCoachPovProfileFn({data:{sessionId:coachPov.id,field:"phone",value:trimmed}});
        setOriginalPhone(trimmed);
        return;
      }
      const { error } = await supabase.from("profiles").update({ phone: trimmed } as any).eq("id", user.id);
      if (error) throw error;
      if (coachId) {
        const { error: coachError } = await supabase.from("coaches").update({ phone: trimmed } as any).eq("id", coachId);
        if (coachError) throw coachError;
      } else {
        // Create a coach row so call routing works (only if user is a coach/admin viewing this card)
        try {
          await supabase.from("coaches").insert({
            user_id: user.id,
            email: (user.email ?? "").toLowerCase(),
            full_name: fullName || user.email || "Coach",
            phone: trimmed,
            status: "Active",
          } as any);
          const { data } = await supabase.from("coaches").select("id").eq("user_id", user.id).maybeSingle();
          if (data?.id) setCoachId(data.id);
        } catch { /* non-coach users — profile phone is enough */ }
      }
      setOriginalPhone(trimmed);
    },
  });

  if (!user) return null;

  return (
    <Card className="border-border bg-card p-6 space-y-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-xs uppercase tracking-widest text-muted-foreground">{title}</h3>
          {roleLabel && <div className="mt-1 text-xs text-primary font-semibold">{roleLabel}</div>}
        </div>
      </div>

      {coachPov && <p className="text-xs text-muted-foreground">Profile name and phone can be edited using the POV banner. Account credentials and photo uploads remain protected.</p>}

      {!editing ? (
        <div className="flex items-center gap-4">
          <UserAvatar src={shownPath} name={fullName} size={72} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-base font-bold">{fullName || user.email}</div>
            <div className="truncate text-xs text-muted-foreground">{user.email}</div>
            <div className="mt-3 flex flex-wrap gap-2">
              <ActionButton size="sm" variant="outline" disabled={!!coachPov || !!preview || photoLoading} onClick={() => setEditing(true)}>
                <Camera className="mr-2 h-3.5 w-3.5" />
                {shownPath ? "Replace photo" : "Upload photo"}
              </ActionButton>
              {shownPath && (
                <ActionButton size="sm" variant="ghost" disabled={!!coachPov || !!preview || photoLoading || removing} onClick={onRemove} jobLabel="Removing profile picture" className="text-destructive hover:text-destructive">
                  <Trash2 className="mr-2 h-3.5 w-3.5" />
                  Remove
                </ActionButton>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="space-y-3 rounded-lg border border-border bg-secondary/30 p-4">
          <div className="flex items-center justify-between">
            <div className="text-sm font-semibold">Update profile picture</div>
            <ActionButton size="sm" variant="ghost" onClick={() => setEditing(false)}>
              <X className="h-4 w-4" />
            </ActionButton>
          </div>
          <ProfilePictureCapture
            userId={user.id}
            currentUrl={path}
            onUploaded={onUploaded}
            allowFileUpload
            mode="admin"
            hidePreviewThumbnail
          />
        </div>
      )}

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <Label htmlFor="acct-name">Display name</Label>
          <SavedIndicator state={nameSaveState} />
        </div>
        <Input
          id="acct-name"
          readOnly={!canEditProfile}
          value={fullName}
          onChange={(e) => setFullName(e.target.value)}
          placeholder="Your name"
        />
        <p className="text-[11px] text-muted-foreground">
          Saves automatically. Shown in messages, feedback, reviews and account areas.
        </p>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <Label htmlFor="acct-phone" className="flex items-center gap-1.5">
            <PhoneIcon className="h-3.5 w-3.5" />
            Phone number <span className="text-destructive">*</span>
          </Label>
          <SavedIndicator state={phoneSaveState} />
        </div>
        <Input
          id="acct-phone"
          readOnly={!canEditProfile}
          type="tel"
          inputMode="tel"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          placeholder="+12042907443"
          aria-invalid={!phone.trim() || !phoneValid(phone.trim())}
        />
        {!phone.trim() ? (
          <div className="flex items-start gap-1.5 rounded-md border border-destructive/40 bg-destructive/10 p-2 text-[11px] text-destructive">
            <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
            <span>Required. Clients tap "Call coach" and this is the number they reach.</span>
          </div>
        ) : !phoneValid(phone.trim()) ? (
          <p className="text-[11px] text-destructive">Use E.164 format, e.g. +12042907443</p>
        ) : (
          <p className="text-[11px] text-muted-foreground">
            Saves automatically. Synced to your coach profile and Call Access.
          </p>
        )}
      </div>
    </Card>
  );
}
