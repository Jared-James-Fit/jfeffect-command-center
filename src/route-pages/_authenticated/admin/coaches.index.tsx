import { useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";

export function CoachesRedirect() {
  const navigate = useNavigate();
  useEffect(() => {
    navigate({ to: "/admin/team", search: { tab: "people" } as any, replace: true });
  }, [navigate]);
  return null;
}
