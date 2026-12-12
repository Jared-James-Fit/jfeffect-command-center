import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";

export const Route = createFileRoute("/_authenticated/admin/google-calendar")({
  // The router reads ?connected=1 as the number 1: take numbers as text, and never crash on a bad value.
  validateSearch: z.object({
    connected: z.coerce.string().optional().catch(undefined),
    error: z.coerce.string().optional().catch(undefined),
  }).parse,
  beforeLoad: ({ search }) => {
    throw redirect({
      to: "/admin/calendar",
      search: { tab: "booking", connected: search.connected, error: search.error } as any,
    });
  },
});
