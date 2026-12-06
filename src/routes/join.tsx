import { createFileRoute } from "@tanstack/react-router";
import { MembershipApplication } from "@/components/join/membership-application";
import { publicPageHead } from "@/lib/share-meta";

// /join: the free membership application (membership-apply.ts), on the web and
// inside the app alike. No account or payment: Jared approves it, then an
// activation link lets them in.
export const Route = createFileRoute("/join")({
  component: MembershipApplication,
  head: () => publicPageHead({
    path: "/join",
    label: "Join for Free",
    shareTitle: "Join JF Effect for free",
    description: "Apply for free access to training programs, workout and nutrition tracking, and the JF Effect Crew.",
  }),
});
