// One-off: copy the server's secrets to the Cloudflare Workers, server to server.
// Shows names, results and keyed fingerprints only, never a value.
// DELETE with src/lib/secret-transfer*.ts in the PR that confirms the copy.
import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { KeyRound } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { copySecretsToCloudflareFn, secretFingerprintsFn } from "@/lib/secret-transfer.functions";

type Fp = { name: string; fp: string };
type Result = {
  host?: string;
  workers?: Array<{
    script: string;
    copied: string[];
    failed: Array<{ name: string; error: string }>;
  }>;
  fingerprints: Fp[];
  missing: string[];
};

function randomNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return btoa(String.fromCharCode(...bytes)).replace(/[+/=]/g, "");
}

export function SecretTransferCard() {
  const copy = useServerFn(copySecretsToCloudflareFn);
  const prints = useServerFn(secretFingerprintsFn);
  const [token, setToken] = useState("");
  const [nonce, setNonce] = useState("");
  const [busy, setBusy] = useState<"copy" | "prints" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);

  async function run(kind: "copy" | "prints") {
    if (busy) return;
    setBusy(kind);
    setError(null);
    try {
      const r =
        kind === "copy"
          ? await copy({ data: { token, nonce } })
          : await prints({ data: { nonce } });
      setResult(r as Result);
      if (kind === "copy") setToken("");
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Something went wrong.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card className="space-y-4 p-5">
      <div className="flex items-center gap-2">
        <KeyRound className="h-4 w-4" />
        <h3 className="text-base font-semibold">Copy secrets to Cloudflare (one-off)</h3>
      </div>
      <p className="text-sm text-muted-foreground">
        Sends this server's secrets straight to the jfeffect-staging and jfeffect Workers. No value
        is shown. Use a Cloudflare token that can edit Workers and expires within hours, then revoke
        it. Use the same nonce on the new host to compare fingerprints.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-sm">
          <span>Cloudflare API token</span>
          <Input
            type="password"
            autoComplete="off"
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
        </label>
        <label className="space-y-1 text-sm">
          <span>Nonce (same on both hosts)</span>
          <div className="flex gap-2">
            <Input autoComplete="off" value={nonce} onChange={(e) => setNonce(e.target.value)} />
            <Button type="button" variant="outline" onClick={() => setNonce(randomNonce())}>
              New
            </Button>
          </div>
        </label>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          loading={busy === "prints"}
          onClick={() => run("prints")}
        >
          Fingerprints on this host
        </Button>
        <Button
          type="button"
          loading={busy === "copy"}
          disabled={!token}
          onClick={() => run("copy")}
        >
          Copy to Cloudflare
        </Button>
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
      {result && (
        <div className="space-y-3 text-sm">
          {result.host && <p>Host: {result.host}</p>}
          {result.workers?.map((w) => (
            <p key={w.script}>
              {w.script}: {w.copied.length} copied
              {w.failed.length > 0 &&
                `, failed: ${w.failed.map((f) => `${f.name} ${f.error}`).join("; ")}`}
            </p>
          ))}
          {result.missing.length > 0 && (
            <p className="text-muted-foreground">Not set here: {result.missing.join(", ")}</p>
          )}
          <div className="max-h-64 overflow-auto rounded-lg border">
            <table className="w-full text-xs">
              <tbody>
                {result.fingerprints.map((f) => (
                  <tr key={f.name} className="border-b last:border-0">
                    <td className="px-2 py-1 font-mono">{f.name}</td>
                    <td className="px-2 py-1 font-mono text-muted-foreground">{f.fp}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Card>
  );
}
