import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  CLOUDFLARE_ACCOUNT_ID,
  SECRET_NAMES,
  TARGET_SCRIPTS,
  fingerprint,
  nonceProblem,
  presentSecrets,
  putSecretRequest,
  scriptCheckRequest,
  tokenProblem,
  withRetry,
} from "@/lib/secret-transfer";

const NONCE = "k3Vq9Zt7Lp2Wx8Rb5Nc1Hd6Fg4Js0MaY";

describe("secret transfer to Cloudflare", () => {
  it("covers exactly the names in the secrets template", () => {
    const tpl = fs.readFileSync(
      path.resolve(__dirname, "../../deploy/cloudflare/secrets.env.example"),
      "utf8",
    );
    const names = tpl
      .split("\n")
      .map((l) => l.match(/^([A-Z0-9_]+)=/)?.[1])
      .filter(Boolean)
      .sort();
    expect([...SECRET_NAMES].sort()).toEqual(names);
  });

  it("only ever targets the two JF Effect Workers", () => {
    expect([...TARGET_SCRIPTS]).toEqual(["jfeffect-staging", "jfeffect"]);
  });

  it("writes only to the JF Effect Cloudflare account", () => {
    expect(CLOUDFLARE_ACCOUNT_ID).toBe("e10958b17e19c8651d2257cab987c666");
    for (const script of TARGET_SCRIPTS) {
      expect(scriptCheckRequest(script, "x".repeat(40)).url).toBe(
        `https://api.cloudflare.com/client/v4/accounts/e10958b17e19c8651d2257cab987c666/workers/scripts/${script}/settings`,
      );
      const put = putSecretRequest(script, "x".repeat(40), "OPENAI_API_KEY", "v");
      expect(put.url).toBe(
        `https://api.cloudflare.com/client/v4/accounts/e10958b17e19c8651d2257cab987c666/workers/scripts/${script}/secrets`,
      );
      expect(put.init.method).toBe("PUT");
      expect(JSON.parse(String(put.init.body))).toEqual({
        name: "OPENAI_API_KEY",
        text: "v",
        type: "secret_text",
      });
    }
  });

  it("refuses a Worker or a name outside the lists", () => {
    expect(() =>
      putSecretRequest("someone-elses-worker", "x".repeat(40), "OPENAI_API_KEY", "v"),
    ).toThrow();
    expect(() => putSecretRequest("jfeffect", "x".repeat(40), "HOME" as never, "v")).toThrow();
  });

  it("fingerprints are keyed: same nonce matches, another nonce doesn't, and the value isn't in it", async () => {
    const a = await fingerprint(NONCE, "VAPID_SUBJECT", "mailto:a@b.c");
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(await fingerprint(NONCE, "VAPID_SUBJECT", "mailto:a@b.c")).toBe(a);
    expect(
      await fingerprint(NONCE.split("").reverse().join(""), "VAPID_SUBJECT", "mailto:a@b.c"),
    ).not.toBe(a);
    expect(await fingerprint(NONCE, "VAPID_SUBJECT", "mailto:a@b.d")).not.toBe(a);
    // a plain SHA-256 of the value (guessable) is never what's shown
    const plain = Buffer.from(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode("mailto:a@b.c")),
    )
      .toString("hex")
      .slice(0, 16);
    expect(a).not.toBe(plain);
  });

  it("asks for a long random nonce and a token-shaped token", () => {
    expect(nonceProblem("short")).toBeTruthy();
    expect(nonceProblem("a".repeat(40))).toBeTruthy();
    expect(nonceProblem(NONCE)).toBeNull();
    expect(tokenProblem("not a token")).toBeTruthy();
    expect(tokenProblem("Abc123_-".repeat(5))).toBeNull();
  });

  it("reads only allowed, non-empty values", () => {
    const got = presentSecrets({
      OPENAI_API_KEY: "k",
      STRIPE_SECRET_KEY: "",
      PATH: "/bin",
      HOME: "/root",
    });
    expect(got).toEqual([{ name: "OPENAI_API_KEY", value: "k" }]);
  });
});

describe("secret transfer retries", () => {
  const respond = (statuses: number[]) => {
    let i = 0;
    return () =>
      Promise.resolve(new Response(null, { status: statuses[Math.min(i++, statuses.length - 1)] }));
  };
  const noSleep = () => Promise.resolve();

  it("retries Cloudflare's transient 500 until a write succeeds", async () => {
    const attempt = respond([500, 500, 200]);
    const res = await withRetry(attempt, { sleep: noSleep });
    expect(res.status).toBe(200);
  });

  it("gives up after the allowed tries and returns the last failure", async () => {
    let calls = 0;
    const res = await withRetry(
      () => {
        calls++;
        return Promise.resolve(new Response(null, { status: 500 }));
      },
      { tries: 3, sleep: noSleep },
    );
    expect(res.status).toBe(500);
    expect(calls).toBe(3);
  });

  it("never retries a definite refusal", async () => {
    let calls = 0;
    const res = await withRetry(
      () => {
        calls++;
        return Promise.resolve(new Response(null, { status: 403 }));
      },
      { sleep: noSleep },
    );
    expect(res.status).toBe(403);
    expect(calls).toBe(1);
  });
});

describe("secret transfer caller", () => {
  const base = {
    iss: "https://token.actions.githubusercontent.com",
    aud: "jfeffect-secret-transfer",
    exp: 2_000_000_000,
    iat: 1_900_000_000,
    repository: "Jared-James-Fit/jfeffect-command-center",
    repository_id: "1261494398",
    repository_owner_id: "291368398",
    ref: "refs/heads/main",
    event_name: "workflow_dispatch",
    job_workflow_ref:
      "Jared-James-Fit/jfeffect-command-center/.github/workflows/secret-transfer.yml@refs/heads/main",
    runner_environment: "github-hosted",
  };
  const now = 1_900_000_100;

  it("accepts only the secret-transfer workflow, hand-started on main", async () => {
    const { workflowClaimsProblem } = await import("@/lib/lift-analysis/worker-oidc");
    const { SECRET_TRANSFER_WORKFLOW } = await import("@/lib/secret-transfer");
    expect(workflowClaimsProblem(base, now, SECRET_TRANSFER_WORKFLOW)).toBeNull();
    expect(
      workflowClaimsProblem({ ...base, event_name: "pull_request" }, now, SECRET_TRANSFER_WORKFLOW),
    ).toBe("event");
    expect(
      workflowClaimsProblem({ ...base, event_name: "push" }, now, SECRET_TRANSFER_WORKFLOW),
    ).toBe("event");
    expect(
      workflowClaimsProblem({ ...base, ref: "refs/heads/claude/x" }, now, SECRET_TRANSFER_WORKFLOW),
    ).toBe("ref");
    expect(
      workflowClaimsProblem(
        { ...base, runner_environment: "self-hosted" },
        now,
        SECRET_TRANSFER_WORKFLOW,
      ),
    ).toBe("runner");
    expect(
      workflowClaimsProblem({ ...base, repository_id: "1" }, now, SECRET_TRANSFER_WORKFLOW),
    ).toBe("repository");
  });

  it("never accepts the velocity worker's token, and the velocity worker never accepts this one", async () => {
    const { workflowClaimsProblem, workerClaimsProblem } =
      await import("@/lib/lift-analysis/worker-oidc");
    const { SECRET_TRANSFER_WORKFLOW } = await import("@/lib/secret-transfer");
    const velocity = {
      ...base,
      aud: "jfeffect-velocity-worker",
      job_workflow_ref:
        "Jared-James-Fit/jfeffect-command-center/.github/workflows/velocity-worker.yml@refs/heads/main",
    };
    expect(workflowClaimsProblem(velocity, now, SECRET_TRANSFER_WORKFLOW)).toBe("audience");
    expect(workerClaimsProblem(base, now)).toBe("audience");
    expect(
      workflowClaimsProblem(
        { ...base, job_workflow_ref: velocity.job_workflow_ref },
        now,
        SECRET_TRANSFER_WORKFLOW,
      ),
    ).toBe("workflow");
  });

  it("the workflow never prints a value, a fingerprint or the nonce", () => {
    const wf = fs.readFileSync(
      path.resolve(__dirname, "../../.github/workflows/secret-transfer.yml"),
      "utf8",
    );
    expect(wf).toContain("::add-mask::$nonce");
    expect(wf).toContain("::add-mask::$token");
    expect(wf).not.toMatch(/cat (out|src|dst)\.json/);
    expect(wf).toContain("workflow_dispatch");
    expect(wf).not.toMatch(/^\s+(push|pull_request|schedule):/m);
  });
});
