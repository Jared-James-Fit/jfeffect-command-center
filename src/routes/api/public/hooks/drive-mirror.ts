import { createFileRoute } from "@tanstack/react-router";

/**
 * One batch of the Drive-only media → R2 backup (src/lib/drive-mirror.server.ts).
 * Same caller as the Storage mirror: this repository's storage-backup workflow
 * on main (GitHub OIDC). Answers counts only.
 */
export const Route = createFileRoute("/api/public/hooks/drive-mirror")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { authorizeWorkflow } = await import("@/lib/lift-analysis/worker-oidc.server");
        const { STORAGE_BACKUP_WORKFLOW } = await import("@/lib/storage-mirror.server");
        let auth: Awaited<ReturnType<typeof authorizeWorkflow>>;
        try {
          auth = await authorizeWorkflow(request, STORAGE_BACKUP_WORKFLOW);
        } catch {
          return Response.json({ error: "auth_unavailable" }, { status: 503 });
        }
        if (!auth.ok)
          return Response.json({ error: "unauthorized", why: auth.why }, { status: 401 });

        const { r2Config } = await import("@/lib/r2.server");
        const cfg = r2Config();
        const drive = !!process.env.LOVABLE_API_KEY && !!process.env.GOOGLE_DRIVE_API_KEY;
        if (!cfg || !drive)
          return Response.json({ error: "not_configured", r2: !!cfg, drive }, { status: 503 });

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const { data, error } = await (supabaseAdmin as any)
          .from("media_items")
          .select("id, drive_file_id")
          .not("drive_file_id", "is", null)
          .order("created_at", { ascending: true });
        if (error) return Response.json({ error: "list_failed" }, { status: 502 });

        const { driveMirrorBatch } = await import("@/lib/drive-mirror.server");
        const { driveFileMeta, driveDownload } = await import("@/lib/drive.server");
        try {
          const result = await driveMirrorBatch({
            cfg,
            items: (data ?? []).map((r: { id: string; drive_file_id: string }) => ({
              id: r.id,
              driveFileId: r.drive_file_id,
            })),
            meta: driveFileMeta,
            download: driveDownload,
          });
          console.info("[drive-mirror]", {
            run: auth.claims.run_id,
            ...result,
            errors: result.errors.length,
          });
          return Response.json(result);
        } catch (err) {
          console.error(
            "[drive-mirror] batch failed",
            String((err as Error)?.message ?? err).slice(0, 300),
          );
          return Response.json({ error: "batch_failed" }, { status: 502 });
        }
      },
    },
  },
});
