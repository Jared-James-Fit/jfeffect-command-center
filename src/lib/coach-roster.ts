export type RosterCoach = { id: string; name: string; role: "owner" | "admin" | "coach"; avatar: string | null; count: number };
export type RosterClient = { id: string; name: string; coachId: string | null };
export type HandoffStatus = "pending" | "accepted" | "declined" | "cancelled" | "expired";
export type Handoff = { id: string; name: string; fromName: string | null; toName: string; createdAt: string; status: HandoffStatus; canRespond: boolean; canCancel: boolean };
export type RosterBoard = { teamName: string; ownerName: string; isAdmin: boolean; selfCoachId: string | null; coaches: RosterCoach[]; clients: RosterClient[]; requests: Handoff[] };
export type RosterDecision = { id: string; status: HandoffStatus };
export const ROSTER_TYPES = ["Online Coaching", "In-Person Coaching", "Hybrid Coaching", "Powerlifting", "Bodybuilding", "Fat Loss", "Muscle Gain", "Lifestyle"] as const;
export const HANDOFF_LABELS: Record<HandoffStatus, string> = { pending: "Awaiting acceptance", accepted: "Accepted", declined: "Declined", cancelled: "Cancelled", expired: "Expired" };

export function availableRecipients(board: RosterBoard, clientId: string) {
  const client = board.clients.find(c => c.id === clientId);
  if (!client) return [];
  return board.coaches.filter(c => c.id !== client.coachId && (board.isAdmin || c.id !== board.selfCoachId));
}
export function incomingCount(board?: RosterBoard) {
  return board?.requests.filter(r => r.status === "pending" && r.canRespond).length ?? 0;
}
