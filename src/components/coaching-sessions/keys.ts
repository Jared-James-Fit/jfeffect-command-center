/** The Meetings tab's query keys, shared by its components. */
export const meetingsKey = (clientId: string) => ["coaching-meetings", clientId] as const;
export const sessionKey = (id: string) => ["coaching-session", id] as const;
/** Calls & Meetings' workspace (every client's meetings); invalidate it wherever a meeting changes. */
export const meetingsWorkspaceKey = ["meetings-workspace"] as const;
/** One client's options for a new or past meeting (events, recent calls, open suggestion). */
export const meetingOptionsKey = (clientId: string) => ["meeting-options", clientId] as const;
