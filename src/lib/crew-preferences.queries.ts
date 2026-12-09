import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { useClientImpersonation } from "@/lib/client-impersonation";
import { cleanCoachLocations, type CoachSnapshot, type CoachingInquiry, type CrewPreferences } from "./crew-preferences";
const db = supabase as any;
async function rpc<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await db.rpc(name, args);
  if (error) throw new Error(error.message);
  return data as T;
}
function useIdentity() {
  const { user, role, viewOnly } = useAuth();
  const { isImpersonating } = useClientImpersonation();
  return { id: user?.id, role, isImpersonating: isImpersonating || !!viewOnly };
}
export function useCrewPreferences(enabled = true) {
  const { id, isImpersonating } = useIdentity();
  return useQuery({
    queryKey: ["crew-private-preferences", id], enabled: enabled && !!id && !isImpersonating,
    // Frontend publishing does not install the managed database migration.
    queryFn: async (): Promise<CrewPreferences | null> => {
      const { data, error } = await db.rpc("crew_get_preferences");
      if (error?.code === "PGRST202" || error?.code === "42883") return null;
      if (error) throw new Error(error.message);
      return data as CrewPreferences;
    },
    retry: false, staleTime: 60000,
  });
}
export function useCrewPreferencesReady(enabled = true) {
  const q = useCrewPreferences(enabled);
  return enabled && !!q.data && !q.isError;
}
export function useSaveCrewPreferences() {
  const qc = useQueryClient(); const { id, isImpersonating } = useIdentity();
  return useMutation({
    mutationFn: (v: { interests: string[]; content_types: string[]; action: "save" | "later" | "reset" }) => {
      if (!id || isImpersonating) throw new Error("Not available in preview");
      return rpc<CrewPreferences>("crew_save_preferences", { _interests: v.interests, _content_types: v.content_types, _action: v.action });
    },
    onSuccess: async (data, v) => {
      qc.setQueryData(["crew-private-preferences", id], data);
      if (v.action !== "later") await qc.resetQueries({ queryKey: ["community-feed", null, "ranked"], exact: true });
    },
  });
}
export function useCoachSnapshot(userId: string, enabled = true) {
  const { id, isImpersonating } = useIdentity();
  return useQuery({
    queryKey: ["crew-coach-snapshot", id, userId], enabled: enabled && !!id && !!userId && !isImpersonating,
    queryFn: () => rpc<CoachSnapshot | null>("crew_get_coach_snapshot", { _user_id: userId }),
    staleTime: 30000,
  });
}
export function useSaveCoachSnapshot() {
  const qc = useQueryClient(); const { id, isImpersonating } = useIdentity();
  return useMutation({
    mutationFn: (v: Pick<CoachSnapshot, "locations" | "specialties" | "services" | "introduction" | "credentials" | "accepting" | "published">) => {
      if (!id || isImpersonating) throw new Error("Not available in preview");
      return rpc<void>("crew_save_coach_snapshot", { _locations: cleanCoachLocations(v.locations), _specialties: v.specialties, _services: v.services, _introduction: v.introduction, _credentials: v.credentials, _accepting: v.accepting, _published: v.published });
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["crew-coach-snapshot", id] }),
  });
}
type InquiryResult = { id: string; group_id: string | null; client_id: string | null; message_id: string; repeated: boolean };
export function useSendCoachingInquiry() {
  const qc = useQueryClient(); const { id, isImpersonating } = useIdentity();
  return useMutation({
    mutationFn: ({ coach, service, note, location }: { coach: string; service: string; note: string; location?: string }) => {
      if (!id || isImpersonating) throw new Error("Not available in preview");
      return rpc<InquiryResult>("crew_send_coach_inquiry", { _coach: coach, _service: service, _note: note, _location: location || null });
    },
    onSuccess: (r) => {
      for (const key of [["direct-threads"], ["group-messages"], ["group-memberships"], ["group-unread"], ["client-nav-badges"], ["admin-nav-badges"], ["crew-coaching-inquiries"], ["messages"], ["messages-linked-direct"]]) void qc.invalidateQueries({ queryKey: key });
      if (!r.repeated) void (async () => {
        try {
          const { notifyNewGroupMessage, notifyNewMessage } = await import("@/lib/push/events.functions");
          if (r.group_id) await notifyNewGroupMessage({ data: { messageId: r.message_id } });
          else await notifyNewMessage({ data: { messageId: r.message_id } });
        } catch (e) { console.warn("Coaching inquiry notification failed", e); }
      })();
    },
  });
}
export function useCoachInquiries(enabled = true) {
  const { id, role, isImpersonating } = useIdentity();
  const ready = useCrewPreferencesReady(enabled && !!id && !isImpersonating && (role === "coach" || role === "admin"));
  return useQuery({
    queryKey: ["crew-coaching-inquiries", id],
    enabled: ready,
    queryFn: () => rpc<CoachingInquiry[]>("crew_list_coach_inquiries"),
    staleTime: 10000, refetchInterval: 15000,
  });
}
export function useUpdateCoachInquiry() {
  const qc = useQueryClient(); const { id, isImpersonating } = useIdentity();
  return useMutation({
    mutationFn: (v: { id: string; action: "close" | "follow_up" | "clear_follow_up" }) => {
      if (!id || isImpersonating) throw new Error("Not available in preview");
      return rpc<void>("crew_update_coach_inquiry", { _id: v.id, _action: v.action });
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["crew-coaching-inquiries", id] }),
  });
}
