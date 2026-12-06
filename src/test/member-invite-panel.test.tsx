import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import type { MemberApplication } from "@/lib/membership-apply";
import { hiMessage } from "@/lib/membership-apply";

vi.mock("@/lib/auth", () => ({ useAuth: () => ({ role: "admin" }) }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/membership-applications.functions", () => ({
  archiveMemberApplication: vi.fn(),
  approveMemberApplication: vi.fn(),
  declineMemberApplication: vi.fn(),
  getJoinFunnel: vi.fn(),
  getMemberActivationLink: vi.fn(),
  listMemberApplications: vi.fn(),
  reopenMemberApplication: vi.fn(),
  resendMemberInvite: vi.fn(),
  updateMemberApplication: vi.fn(),
}));
vi.mock("@/lib/membership-referrals.functions", () => ({ listFriendReferrals: vi.fn() }));
vi.mock("@/lib/member-support.functions", () => ({ replyMemberSupport: vi.fn() }));
vi.mock("@/components/messages/chat-list-row", () => ({ chatAge: () => "now" }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
}));
// Radix portals need a browser. Keep the real sheet contents in the server-rendered tree.
vi.mock("@radix-ui/react-dialog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@radix-ui/react-dialog")>()),
  Portal: ({ children }: { children: ReactNode }) => children,
}));

const { MemberApplicationsPanel } = await import("@/components/applications/member-applications");
const { MEMBER_APPLICATIONS_KEY } =
  await import("@/components/applications/use-member-applications");

const application: MemberApplication = {
  id: "app-1",
  full_name: "Alex Example",
  email: "alex@example.test",
  instagram: null,
  phone: null,
  created_at: "2026-12-06T12:00:00Z",
  goal: "build_muscle",
  experience: "new",
  coaching_interest: null,
  contact_method: "email",
  status: "approved",
  flagged: false,
  contact_status: "not_contacted",
  contacted_at: null,
  admin_notes: null,
  decided_at: "2026-12-06T13:00:00Z",
  invite_sent_at: null,
  invite_count: 0,
  activated_at: null,
  existing_account: false,
  client_id: null,
  source_page: null,
  referrer: null,
  utm_source: null,
  utm_campaign: null,
};

function renderApplication(changes: Partial<MemberApplication>) {
  const row = { ...application, ...changes };
  const client = new QueryClient();
  client.setQueryData(MEMBER_APPLICATIONS_KEY, { applications: [row], facts: {} });
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemberApplicationsPanel focusId={row.id} />
    </QueryClientProvider>,
  );
}

describe("the application invite panel", () => {
  it("shows the email receipt and keeps the optional share message collapsed", () => {
    const html = renderApplication({ invite_sent_at: "2026-12-06T13:01:00Z", invite_count: 1 });
    expect(html).toContain("Invite email queued for alex@example.test");
    // The confirmation replaces the decision below the notes, where the coach tapped.
    expect(html.indexOf("data-invite-tools")).toBeGreaterThan(
      html.indexOf("data-application-notes"),
    );
    expect(html).toContain("Get their invite link");
    expect(html).toContain("Email it again");
    expect(html).not.toContain("mailto:");
    expect(html).not.toContain("/activate?");
  });

  it("offers a first email when approval has no recorded send", () => {
    const html = renderApplication({});
    expect(html).toContain("Email invite");
    expect(html).not.toContain("Email it again");
    expect(html).not.toContain("Invite email queued");
  });

  it("offers the original outreach draft when the approval is taken back", () => {
    const html = renderApplication({ status: "pending", decided_at: null });
    expect(html).toContain("Approve and send invite");
    expect(html).toContain(
      `body=${encodeURIComponent(hiMessage(application)).replaceAll("'", "&#x27;")}`,
    );
    expect(html).not.toContain("data-invite-tools");
  });

  it.each([
    { status: "declined" as const },
    { activated_at: "2026-12-06T14:00:00Z" },
    { existing_account: true },
  ])("hides free-member invitation actions for an ineligible application (%o)", (changes) => {
    const html = renderApplication(changes);
    expect(html).toContain('data-application-sheet="app-1"');
    expect(html).not.toContain("data-invite-tools");
    expect(html).not.toContain("Get their invite link");
    expect(html).not.toContain("Email it again");
  });

  it("directs an existing coaching record to its client setup link", () => {
    const html = renderApplication({ client_id: "existing-coaching-record" });
    expect(html).toContain("their setup link");
    expect(html).toContain("their client profile");
    expect(html).not.toContain("data-invite-tools");
  });
});
