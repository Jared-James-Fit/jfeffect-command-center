type Answers = Record<string, unknown>;
const fieldGroups: { title: string; fields: [string, string][] }[] = [
  { title: "Goals & training", fields: [
    ["goals", "Goals"], ["goals_tags", "Goal categories"], ["experience_level", "Experience"],
    ["training_background", "Training background"], ["committed_training_days", "Training days"],
    ["committed_training_frequency", "Sessions per week"],
  ] },
  { title: "Nutrition & preferences", fields: [
    ["height_cm", "Height (cm)"], ["biological_sex", "Biological sex"], ["activity_level", "Activity level"],
    ["dietary_preferences", "Dietary preferences"], ["food_restrictions", "Food restrictions"],
    ["units_preference", "Preferred units"],
  ] },
  { title: "Contact & personal details", fields: [
    ["full_name", "Name"], ["phone", "Phone"], ["date_of_birth", "Date of birth"],
    ["address_line1", "Address"], ["address_city", "City"], ["address_state", "Province / state"],
    ["address_zip", "Postal / ZIP code"], ["address_country", "Country"],
    ["emergency_contact_name", "Emergency contact"], ["emergency_contact_phone", "Emergency phone"],
  ] },
];
const formatted = (value: unknown): string => {
  if (Array.isArray(value)) return value.filter(v => typeof v === "string" || typeof v === "number").join(", ");
  return typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
};
const missingLabels: Record<string,string> = {
  avatar_url:"Profile photo", phone:"Phone", sms_consent:"SMS consent", date_of_birth:"Date of birth",
  address_line1:"Address", emergency_contact_name:"Emergency contact", emergency_contact_phone:"Emergency phone",
  goals:"Goals", training_background:"Training experience", committed_training_days:"Training days",
};
export function StaffMemberIntakeDetails({ answers, missing, applies = false, omitContact = false }: {
  answers: Answers; missing?: string[]; applies?: boolean; omitContact?: boolean;
}) {
  return (
    <div className="space-y-4 text-sm">
      {applies && <p className="text-xs text-muted-foreground">
        {missing?.length ? "Still needed: " + missing.map(k => missingLabels[k] ?? k.replace(/_/g, " ")).join(", ") : "Required membership setup completed"}
      </p>}
      {fieldGroups.filter(g => !omitContact || g.title !== "Contact & personal details").map(group => (
        <section key={group.title} className="space-y-2">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{group.title}</h4>
          <dl className="grid gap-2 sm:grid-cols-2">
            {group.fields.map(([key, label]) => {
              const value = formatted(answers[key]);
              return <div key={key} className="min-w-0 rounded-md border border-border/60 p-2.5">
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="mt-0.5 break-words whitespace-pre-wrap">{value || <span className="text-muted-foreground">Not provided</span>}</dd>
              </div>;
            })}
          </dl>
        </section>
      ))}
    </div>
  );
}
