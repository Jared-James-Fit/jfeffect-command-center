import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
const read = (path: string) => readFileSync(path, "utf8");

describe("staff client actions in personal DMs", () => {
  it("targets the actual active client, without granting direct chat management", () => {
    const inbox = read("src/route-pages/_authenticated/admin/messages.tsx");
    const direct = read("src/components/direct-chat.tsx");
    const group = read("src/components/group-message-thread.tsx");
    expect(inbox).toContain("c.user_id === openDirect.other.user_id");
    expect(inbox).toContain("!clientPov.isImpersonating");
    expect(inbox).toContain("staffClientId={directClient?.id}");
    expect(direct).toContain("staffDirectClientId={active ? staffClientId : undefined}");
    expect(direct).toContain("canManage={false}");
    expect(group).toContain('!viewingAsClient && (authRole === "admin" || authRole === "coach")');
    expect(group).toContain('surface={directClientId ? "dm" : "group"}');
    expect(group).toContain("defaultClientId={directClientId}");
    expect(group).toContain("clientIds={directClientId ? [directClientId] : memberClients}");
    expect(group).toContain("onInsertText={directClientId ?");
  });
  it("creates real requests and delivers their interactive card in the same thread", () => {
    const dialog = read("src/components/messages/messenger-checkin-request-dialog.tsx");
    const group = read("src/components/group-message-thread.tsx");
    const menu = read("src/components/composer-plus-menu.tsx");
    expect(menu).toContain("onRequestCreated={onCheckinCreated}");
    expect(group).toContain("onCheckinCreated={directClientId ? deliverDirectRequest : undefined}");
    expect(dialog).toContain("checkin_submission_id: created.id");
    expect(dialog).toContain("source_message_id: created.messageId");
    expect(dialog).toContain("setPendingDelivery(delivery)");
    expect(dialog).toContain("Retry delivery");
    expect(group).toContain('.contains("attachments", JSON.stringify([{ source_message_id: att.source_message_id }]))');
    expect(group).toContain("<MessengerCheckinRequestCard");
    expect(group).toContain("attachments: [att]");
  });
});


describe("coach inbox parity", () => {
  it("shows the same Work and Personal switch for staff, including Coach POV, without granting admin composition", () => {
    const inbox = read("src/route-pages/_authenticated/admin/messages.tsx");
    expect(inbox).toContain('const canCompose = accountRole === "admin" && !viewOnly && !clientPov.isImpersonating;');
    expect(inbox).toContain('const showInboxTabs = (accountRole === "admin" || accountRole === "coach") && !clientPov.isImpersonating;');
    expect(inbox).toContain("{showInboxTabs && <MessageInboxTabs");
    expect(inbox).toContain("!showInboxTabs || inbox === value");
    expect(inbox).toContain("showInboxTabs && canEditInbox ? conversationInbox");
    expect(inbox).toContain('accountRole === "coach" ? "Work" : "Personal"');
  });
  it("does not load personal DM history or expose private counts to Coach POV", () => {
    const inbox = read("src/route-pages/_authenticated/admin/messages.tsx");
    expect(inbox).toContain("const privatePreview = !!coachPov;");
    expect(inbox).toContain("useDirectThreads(canEditInbox && !privatePreview)");
    expect(inbox).toContain("useLinkedMessageInboxes(user?.id, canEditInbox && !privatePreview)");
    expect(inbox).toContain("if (privatePreview) return [];");
    expect(inbox).toContain("Personal: privatePreview ? 0 : personalCount");
    expect(inbox).toContain("Personal conversations are private in Coach POV.");
  });
});
