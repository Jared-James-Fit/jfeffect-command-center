/**
 * Program Intelligence is the JF Effect admin's. Anyone else who reaches one
 * of its pages (an old link, a bookmark) is sent to the coach's program generator.
 */
import type { ReactNode } from "react";
import { Navigate } from "@tanstack/react-router";
import { useAuth } from "@/lib/auth";

export function ProgramIntelAdminOnly({ clientId, children }: { clientId: string; children: ReactNode }) {
  const { role, loading } = useAuth() as { role: string | null; loading?: boolean };
  if (loading || role == null) return null;
  if (role !== "admin") return <Navigate to="/admin/client-programs/$clientId/generator" params={{ clientId }} replace />;
  return <>{children}</>;
}
