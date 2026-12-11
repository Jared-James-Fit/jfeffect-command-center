import type { MessageInbox } from "./message-inboxes";

export type AdminMessageRecipient = {
  userId: string;
  name: string;
  email?: string | null;
  username?: string | null;
  avatar?: string | null;
  inbox: MessageInbox;
  coaching: boolean;
  target: { kind: "client" | "direct" | "recipient"; id: string };
};

const normalize = (value?: string | null) => (value ?? "").normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();

function matchRank(person: AdminMessageRecipient, term: string): number {
  const name = normalize(person.name);
  const username = normalize(person.username).replace(/^@/, "");
  if (term.startsWith("@")) return username.startsWith(term.slice(1)) && username ? 0 : Infinity;
  if (name === term || username === term) return 0;
  if (name.startsWith(term)) return 1;
  if (name.split(/\s+/).some((part) => part.startsWith(term)) || username.startsWith(term)) return 2;
  if (name.includes(term) || username.includes(term)) return 3;
  return normalize(person.email).includes(term) ? 4 : Infinity;
}

/** Opening suggests people in this inbox. Typing looks across both inboxes. */
export function searchAdminRecipients(people: AdminMessageRecipient[], query: string, inbox: MessageInbox) {
  const term = normalize(query);
  const seen = new Set<string>();
  return people
    .map((person) => ({ person, rank: term ? matchRank(person, term) : person.inbox === inbox ? 0 : Infinity }))
    .filter(({ rank }) => Number.isFinite(rank))
    .sort((a, b) => a.rank - b.rank || a.person.name.localeCompare(b.person.name) || a.person.userId.localeCompare(b.person.userId))
    .filter(({ person }) => {
      if (seen.has(person.userId)) return false;
      seen.add(person.userId);
      return true;
    })
    .map(({ person }) => person);
}
