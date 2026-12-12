import { createContext, useContext } from "react";

/**
 * Whose program an import becomes: the person's own (null, My programs), or a
 * client's when their coach imports it from the client's Training tab. The
 * screens are the same; only where they go and what Save writes differ.
 */
export type ImportTarget = { clientId: string; clientName: string | null } | null;

const Ctx = createContext<ImportTarget>(null);
export const ImportTargetProvider = Ctx.Provider;
export const useImportTarget = () => useContext(Ctx);

/** The import screen, and where its Back and its end go, for whoever it's for. */
export function useImportPaths() {
  const t = useImportTarget();
  if (t) {
    const home = `/admin/clients/${t.clientId}?tab=training`;
    return {
      importTo: { to: "/admin/client-programs/$clientId/import", params: { clientId: t.clientId } } as const,
      home,
      homeLabel: "Back to their training",
    };
  }
  return { importTo: { to: "/portal/programs/import" } as const, home: "/portal/programs", homeLabel: "Go to programs" };
}
