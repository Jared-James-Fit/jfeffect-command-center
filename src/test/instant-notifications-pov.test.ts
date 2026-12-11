import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { initialNotificationView } from "@/lib/notifications-page-layout";

describe("instant notification center", () => {
  const source = readFileSync("src/components/notification-bell.tsx", "utf8");

  it("opens on the complete inbox and acknowledges current notifications once", () => {
    expect(initialNotificationView(false)).toBe("all");
    expect(initialNotificationView(true)).toBe("all");
    expect(source).toContain("autoSeenOnceRef");
    expect(source).toContain('rpc("notif_mark_read", toPairs(targets))');
    // once per center open ("Mark notifications seen once per center open", Sep 20 2026):
    // the effect waits for the feed to load, then never fires again for that open
    expect(source).toContain(
      "if (autoSeenOnceRef.current || query.isLoading || markSeenMut.isPending) return;\n    autoSeenOnceRef.current = true;",
    );
    expect(source).toMatch(/const markSeenMut = useMutation\(\{\s*mutationFn: async \(targets: BellItem\[\]\) => \{\s*await rpc\("notif_mark_read", toPairs\(targets\)\);/);
  });

  it("does not let an old read/archive state hide a newer source event", () => {
    expect(source).toContain("readAt >= eventAt && readAt > 0");
    expect(source).toContain("archivedAt >= eventAt && archivedAt > 0");
  });

  it("uses a short realtime debounce and foreground refresh", () => {
    expect(source).toContain("NOTIFICATION_REALTIME_DEBOUNCE_MS = 75");
    expect(source).toContain('refetchOnWindowFocus: "always"');
  });
});

describe("messages client POV shortcuts", () => {
  const messages = readFileSync("src/route-pages/_authenticated/admin/messages.tsx", "utf8");
  const banner = readFileSync("src/components/client-pov-banner.tsx", "utf8");
  const picker = readFileSync("src/components/client-pov-quick-picker.tsx", "utf8");

  it("offers the profile (their photo) and View as client (the thread's ⋯) for the selected client", () => {
    expect(messages).toContain("useClientImpersonation");
    expect(messages).toContain("<DropdownMenuItem onClick={enterSelectedClientPov}");
    expect(messages).not.toContain("border-warning/40 bg-warning/10");
    expect(messages).toContain('title="Open client profile"');
    expect(messages).toContain('title="View client POV"');
    expect(messages).toContain("id, user_id, full_name");
  });

  it("lets the coach switch clients in POV without losing the coach return path", () => {
    expect(banner).toContain("open-client-pov-picker");
    expect(banner).toContain("<span>Switch</span>");
    // the exit button is the shared POV chrome's (account-pov-chrome.tsx), back to where the coach came from
    const chrome = readFileSync("src/components/pov/account-pov-chrome.tsx", "utf8");
    expect(banner).toContain("onExit={() => exit()}");
    expect(banner).toContain("const back = returnTo ?? (client ? `/admin/clients/${client.id}` : \"/admin/clients\");");
    expect(chrome).toContain(">Back to admin</span>");
    expect(chrome).toContain("data-pov-exit");
    expect(picker).toContain("impersonation.isImpersonating && impersonation.returnTo");
  });
});
