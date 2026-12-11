import { createFileRoute } from "@tanstack/react-router";
import { PageHeader } from "@/components/app-shell";
import { Card } from "@/components/ui/card";
import { MemberCreationForm } from "@/components/members/member-creation-form";

export const Route = createFileRoute("/_authenticated/admin/members/new")({ component: NewMember });

function NewMember() {
  return <div className="space-y-5">
    <PageHeader title="New App Member" />
    <Card className="p-6"><MemberCreationForm /></Card>
  </div>;
}
