import { beforeEach, describe, expect, it, vi } from "vitest";
import { completedFormContextText } from "@/lib/client-intel/form-context.server";

const { clientAllowsAi } = vi.hoisted(() => ({ clientAllowsAi: vi.fn() }));
vi.mock("@/lib/ai-consent/consent.server", () => ({ clientAllowsAi }));

function database(tables: Record<string, unknown[]>) {
  const calls: Record<string, unknown[][]> = {};
  const from = vi.fn((table: string) => {
    const log = (calls[table] ??= []);
    const query = {
      then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: tables[table] ?? [], error: null }).then(resolve),
    } as Record<string, unknown>;
    for (const operation of ["select", "eq", "neq", "not", "is", "in", "order", "limit"]) {
      query[operation] = (...args: unknown[]) => {
        log.push([operation, ...args]);
        return query;
      };
    }
    return query;
  });
  return { from, calls };
}

const native = (id: string, formId: string, day: number, sensitive = false) => ({
  id, form_id: formId, competition_id: null, fillout_submission_id: null,
  submitted_at: `2026-11-${day}T09:00:00Z`, answers_updated_at: null,
  form: { title: `Intake ${formId}`, form_type: "onboarding", settings: { sensitive } },
});

const question = (submissionId: string, label: string, value: string, type = "text") => ({
  submission_id: submissionId, question_id: label, value_text: value,
  question: { form_id: "training", label, question_type: type, order_index: 0 },
});

describe("completed form context for Cleo", () => {
  beforeEach(() => clientAllowsAi.mockReset().mockResolvedValue({ ok: true }));

  it("reads only the selected client's completed records and cites the latest usable evidence", async () => {
    const db = database({
      nf_submissions: [native("latest", "training", 25), native("private", "screening", 22, true), native("old", "training", 21)],
      nf_answers: [
        question("latest", "Available training days", "Monday and Friday"),
        question("latest", "Gym equipment", "Dumbbells https://example.test/private"),
        question("latest", "Training file", "private attachment", "file"),
        question("latest", "Training injuries", "private medical answer"),
        question("old", "Available training days", "Stale schedule"),
      ],
      fillout_submissions: [{
        id: "external", fillout_form_id: "intake", form_name: "Nutrition Intake", created_at: "2026-11-23T09:00:00Z",
        response_json: { questions: [
          { name: "Meals per day", value: 3 },
          { name: "Emergency contact", value: "Private contact" },
          { name: "Cooking equipment", value: ["Oven", "Microwave"] },
        ] },
      }],
    });

    const result = await completedFormContextText(db, "client-a");
    expect(db.calls.nf_submissions).toEqual(expect.arrayContaining([
      ["eq", "client_id", "client-a"], ["not", "submitted_at", "is", null],
      ["neq", "status", "in_progress"], ["is", "competition_id", null],
    ]));
    expect(db.calls.fillout_submissions).toEqual(expect.arrayContaining([["eq", "client_id", "client-a"], ["eq", "unmatched", false]]));
    expect(db.calls.nf_answers).toContainEqual(["in", "submission_id", ["latest"]]);
    expect(result).toContain('"submissionId":"latest"');
    expect(result).toContain('"submittedAt":"2026-11-25T09:00:00Z"');
    expect(result).toContain("Monday and Friday");
    expect(result).toContain("Dumbbells");
    expect(result).toContain('"submissionId":"external"');
    expect(result).toContain('"question":"Meals per day","answer":"3"');
    expect(result).toContain("Oven, Microwave");
    expect(result).not.toMatch(/example\.test|Stale schedule|private attachment|private medical answer|Private contact/);
  });

  it("skips forms passed into the builder separately, including duplicate imported copies", async () => {
    const primary = { ...native("primary", "nutrition", 25), fillout_submission_id: "original" };
    const db = database({
      nf_submissions: [primary],
      fillout_submissions: [{
        id: "duplicate", fillout_submission_id: "original", form_name: "Nutrition Intake", submitted_at: "2026-11-25T09:00:00Z",
        response_json: { questions: [{ name: "Meals per day", value: 3 }] },
      }],
    });
    await expect(completedFormContextText(db, "client-a", { primarySubmissionId: "primary" })).resolves.toBeNull();
    expect(db.from).not.toHaveBeenCalledWith("nf_answers");
  });

  it("keeps the workflow's answers when other questions fill the context limit", async () => {
    const db = database({
      nf_submissions: [native("intake", "training", 25)],
      nf_answers: [
        ...Array.from({ length: 6 }, (_, index) => question("intake", `Training schedule ${index + 1}`, `Session ${index + 1}`)),
        question("intake", "Meals per day", "Three"),
      ],
    });
    const result = await completedFormContextText(db, "client-a", { focus: "nutrition" });
    expect(result).toContain('"question":"Meals per day","answer":"Three"');
    expect(result).not.toContain("Training schedule 6");
  });

  it("fails closed for a client who has not permitted AI processing", async () => {
    clientAllowsAi.mockResolvedValueOnce({ ok: false });
    const db = database({});
    await expect(completedFormContextText(db, "client-a")).resolves.toBeNull();
    expect(clientAllowsAi).toHaveBeenCalledWith("client-a");
    expect(db.from).not.toHaveBeenCalled();
  });
});
