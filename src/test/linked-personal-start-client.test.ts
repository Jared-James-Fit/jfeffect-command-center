import { beforeEach, describe, expect, it, vi } from "vitest";
import { OWNER_PERSONAL, OWNER_STAFF } from "@/lib/linked-owner";
import { useStartDirect } from "@/lib/direct-chats";

const mock = vi.hoisted(() => ({
  login: "", rpc: vi.fn(), personal: vi.fn(), push: vi.fn(), invalidate: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: { id: mock.login } }) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: mock.rpc } }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/linked-personal-start.functions", () => ({ startLinkedPersonalDirect: mock.personal }));
vi.mock("@/lib/push/events.functions", () => ({ notifyNewGroupMessage: mock.push }));
vi.mock("@/lib/pov/pov-crew-read", () => ({ usePovCrewRead: vi.fn() }));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: mock.invalidate }),
  useMutation: ({ mutationFn, onSuccess }: any) => ({
    mutateAsync: async (input: unknown) => {
      const result = await mutationFn(input);
      onSuccess(result);
      return result;
    },
  }),
}));

const input = { userId: "recipient", body: "Hello" };
const sent = { group_id: "group", message_id: "message", status: "request" };

describe("linked personal first message", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mock.login = OWNER_PERSONAL;
    mock.rpc.mockResolvedValue({ data: sent, error: null });
  });
  it("uses the signed-in personal route and pushes the inserted message", async () => {
    mock.personal.mockResolvedValue(sent);
    await expect(useStartDirect().mutateAsync(input)).resolves.toEqual(sent);
    expect(mock.personal).toHaveBeenCalledWith({ data: input });
    expect(mock.rpc).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(mock.push).toHaveBeenCalledWith({ data: { messageId: "message" } }));
  });
  it.each([{ group_id: "group", existing: true }, { ...sent, repeated: true }])("returns an existing result without a second push", async (result) => {
    mock.personal.mockResolvedValue(result);
    await expect(useStartDirect().mutateAsync(input)).resolves.toEqual(result);
    expect(mock.push).not.toHaveBeenCalled();
    expect(mock.invalidate).toHaveBeenCalledWith({ queryKey: ["direct-threads"] });
    expect(mock.invalidate).toHaveBeenCalledWith({ queryKey: ["group-messages", "group"] });
  });
  it.each([
    ["member", {}, "chat_direct_start", { _user_id: "recipient", _body: "Hello" }],
    [OWNER_STAFF, { staffClientId: "client" }, "chat_staff_direct_start", { _client_id: "client", _body: "Hello" }],
    [OWNER_PERSONAL, { adminRecipient: true }, "chat_staff_direct_start", { _client_id: null, _user_id: "recipient", _body: "Hello" }],
  ] as const)("preserves existing member and explicit staff sends", async (login, options, name, params) => {
    mock.login = login;
    await useStartDirect().mutateAsync({ ...input, ...options });
    expect(mock.personal).not.toHaveBeenCalled();
    expect(mock.rpc).toHaveBeenCalledWith(name, params);
    await vi.waitFor(() => expect(mock.push).toHaveBeenCalledTimes(1));
  });
});
