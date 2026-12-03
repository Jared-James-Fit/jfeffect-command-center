/** Test accounts (docs/COACHING_PLATFORM_BUILD.md): pure helpers. */
export type TestKind = "client" | "member" | "coach" | "team_owner";

export const TEST_EMAIL_DOMAIN = "test.jfeffect.invalid";

/** A test login's address: the person's name and a short tag, on a domain that takes no mail. */
export function testEmail(first: string, last: string | null | undefined, tag: string): string {
  const slug = [first, last ?? ""]
    .join(" ")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ".")
    .replace(/^\.+|\.+$/g, "")
    .slice(0, 40) || "test";
  const t = tag.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 8) || "0";
  return `${slug}.${t}@${TEST_EMAIL_DOMAIN}`;
}

export const KIND_LABEL: Record<TestKind, string> = { client: "Client", member: "Member", coach: "Coach", team_owner: "Team owner" };

/** Spread clients across coaches in turn. */
export function spread<T>(clients: number, coaches: readonly T[]): T[] {
  return Array.from({ length: Math.max(0, clients) }, (_, i) => coaches[i % Math.max(1, coaches.length)]);
}
