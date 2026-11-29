import type { NfQuestion, NfQuestionType } from "@/lib/native-forms";

export const LIFT_REQUEST_CATEGORY = "Powerlifting & Competitions";
export const LIFT_REQUEST_GUIDANCE = "Include the video, weight and RPE for each.\n\nTry to fill out as much as you can. You can submit an incomplete form and come back to finish it anytime.";
const PREVIOUS_FINAL_PREP_INSTRUCTIONS = "Please share your 3 heaviest completed lifts from this prep and your last warm-up before your heaviest lift.\n\n" + LIFT_REQUEST_GUIDANCE;
export const FINAL_PREP_INSTRUCTIONS = "Share your 3 heaviest completed lifts for each exercise from this prep, in any order. Add weight, RPE and video where possible. Fill in as much as you can.";
const LEGACY_FINAL_PREP_INSTRUCTIONS = "Share your three heaviest successfully completed lifts from this competition prep, ranked by weight (not RPE), for each exercise. Choose three separate lifts and include the final warm-up before your heaviest lift. This helps your coach review technique, strength and potential competition attempts.";
export const LIFT_REQUEST_TEMPLATES = {
  final: { title: "Final Prep Lift Review", instructions: FINAL_PREP_INSTRUCTIONS, items: ["Lift 1", "Lift 2", "Lift 3"] },
  attempts: { title: "Attempt Selection", instructions: "Share recent heavy singles and warm-up footage to help your coach plan your competition attempts. Use lifts you have already performed; do not attempt new weights just for this request.", items: ["Final warm-up before heavy single", "Most recent heavy single", "Heaviest successful single", "Opener practice"] },
  technique: { title: "Technique Review", instructions: "Share footage of the requested sets so your coach can review your technique. Use the sets you have already performed.", items: ["Heavy lift", "Working set", "Back-off set"] },
  post: { title: "Post-Meet Lift Review", instructions: "Share your actual competition attempts and final warm-up for each lift. Include missed attempts and note whether each attempt was successful.", items: ["Final warm-up before first attempt", "First attempt", "Second attempt", "Third attempt"] },
  custom: { title: "Lift Request", instructions: "", items: [] },
} as const;
export type LiftRequestTemplate = keyof typeof LIFT_REQUEST_TEMPLATES;
/** Preserve custom coach instructions; replace only the exact legacy default. */
export function liftRequestInstructions(description?:string|null):string {
  const text=description?.trim()??"";
  if(text===LEGACY_FINAL_PREP_INSTRUCTIONS)return PREVIOUS_FINAL_PREP_INSTRUCTIONS;
  if(text===FINAL_PREP_INSTRUCTIONS)return text;
  if(text.includes(LIFT_REQUEST_GUIDANCE))return text;
  return [text,LIFT_REQUEST_GUIDANCE].filter(Boolean).join("\n\n");
}
const LIFT_HINTS: Record<string,string> = {
  "Heaviest lift":"Your highest successfully completed weight during this prep.",
  "2nd heaviest lift":"Your next heaviest completed lift, separate from the first.",
  "3rd heaviest lift":"Your third heaviest completed lift, separate from the first two.",
  "Final warm-up before heaviest lift":"The last warm-up set you performed immediately before your heaviest lift.",
  "Final warm-up before heavy single":"The last warm-up set immediately before the heavy single you share.",
  "Most recent heavy single":"Your latest heavy set of one rep.",
  "Heaviest successful single":"Your highest completed one-rep lift during this prep.",
  "Opener practice":"A lift you have already performed at or near your proposed opening attempt.",
  "Heavy lift":"A heavy set you want your coach to review.",
  "Working set":"A regular programmed working set, not a warm-up.",
  "Back-off set":"A lighter working set after your heavy set.",
  "Final warm-up before first attempt":"Your final warm-up set before your first competition attempt.",
  "First attempt":"Your actual first attempt at the meet, whether successful or missed.",
  "Second attempt":"Your actual second attempt at the meet, whether successful or missed.",
  "Third attempt":"Your actual third attempt at the meet, whether successful or missed.",
  // Legacy drafts remain readable without changing their saved titles or identities.
  "1st heaviest of prep":"Your highest weight from this competition prep.",
  "2nd heaviest of prep":"Your next heaviest lift by weight, not RPE.",
  "3rd heaviest of prep":"Your third heaviest lift by weight, not RPE.",
  "Last warm-up":"The final warm-up before the relevant heavy lift or competition attempt.",
};
export function liftRequestHint(title:string):string {
  return Object.prototype.hasOwnProperty.call(LIFT_HINTS,title) ? LIFT_HINTS[title] : "";
}
export type LiftDraftItem = { id: string; title: string; instructions: string };
export type LiftDraftGroup = { id: string; exercise: string; items: LiftDraftItem[] };
export type LiftRequestDraft = { title: string; instructions: string; groups: LiftDraftGroup[] };
const newId = () => crypto.randomUUID();
export function makeLiftDraft(template: LiftRequestTemplate, id: () => string = newId): LiftRequestDraft {
  const preset = LIFT_REQUEST_TEMPLATES[template];
  return {
    title: preset.title, instructions: preset.instructions,
    groups: ["Squat", "Bench Press", "Deadlift"].map(exercise => ({
      id: id(), exercise, items: preset.items.map(title => ({ id: id(), title, instructions: "" })),
    })),
  };
}
/** A request can also be shared with an athlete who trains elsewhere. No account or private link is included in this text. */
export function liftRequestShareText(draft:LiftRequestDraft):string {
  const error=validateLiftDraft(draft);if(error)throw new Error(error);
  return [draft.title.trim(),draft.instructions.trim(),...draft.groups.filter(g=>g.items.length).map(g=>g.exercise.trim()+":\n"+g.items.map(i=>"- "+i.title.trim()+[liftRequestHint(i.title),i.instructions.trim()].filter(Boolean).map(h=>"\n  "+h).join("")).join("\n")),"For each lift, send me the video if available, weight (kg or lb), reps, RPE if known, date and any useful notes. Footage from any training app, your camera roll or another coach is fine. Send whatever you have now and add the rest later. No need to record or perform new lifts."].filter(Boolean).join("\n\n");
}
export function liftRequestCount(draft: LiftRequestDraft): number {
  return draft.groups.reduce((sum, group) => sum + group.items.length, 0);
}
export function validateLiftDraft(draft: LiftRequestDraft): string | null {
  const count = liftRequestCount(draft);
  if (!draft.title.trim()) return "Enter a request title.";
  if (!count) return "Add at least one lift.";
  if (count > 36) return "Use a maximum of 36 lifts in one request.";
  if (draft.groups.some(g => g.items.length && (!g.exercise.trim() || g.items.some(i => !i.title.trim())))) return "Give each exercise and lift a title.";
  const ids = draft.groups.flatMap(g => g.items.map(i => i.id));
  if (new Set(ids).size !== ids.length) return "Each lift must have its own identity.";
  return null;
}
type QuestionDraft = Omit<NfQuestion, "id" | "form_id" | "archived_at">;
/** Stable grouping metadata; all fields optional. Use the existing native form records and private media pipeline. */
export function liftRequestQuestions(draft: LiftRequestDraft): QuestionDraft[] {
  const error = validateLiftDraft(draft);
  if (error) throw new Error(error);
  const out: QuestionDraft[] = [];
  for (const group of draft.groups) {
    for (const item of group.items) {
      const prefix = `${group.exercise.trim()} · ${item.title.trim()}`;
      const add = (field: string, type: NfQuestionType, label: string, extra: Record<string, unknown> = {}, help: string | null = null) => {
        out.push({ order_index: out.length, question_type: type, label, help_text: help, required: false, options: [], validation: { ...extra, lift_request: { item_id: item.id, exercise: group.exercise.trim(), title: item.title.trim(), field } }, conditional_logic: {} });
      };
      add("heading", "info", prefix, {}, item.instructions.trim() || null);
      add("video", "video", `${prefix} — Video`);
      add("weight", "number", `${prefix} — Weight`, { units: ["kg", "lb"], min: 0 });
      add("reps", "number", `${prefix} — Reps`, { min: 1 });
      add("rpe", "number", `${prefix} — RPE`, { min: 0, max: 10 });
      add("date", "date", `${prefix} — Date performed`);
      add("notes", "long_text", `${prefix} — Notes`, {}, "Add any context your coach should know (e.g. missed lift, pain, commands or equipment). Leave blank if nothing to add.");
    }
  }
  return out;
}

export type LiftQuestionMeta = {item_id:string;exercise:string;title:string;field:string};
export function liftQuestionMeta(q:Pick<NfQuestion,"validation">):LiftQuestionMeta|null {
  const v=q.validation?.lift_request as Partial<LiftQuestionMeta>|undefined;
  return v&&typeof v.item_id==="string"&&typeof v.exercise==="string"&&typeof v.title==="string"&&typeof v.field==="string"?v as LiftQuestionMeta:null;
}
export function groupLiftQuestions(questions:NfQuestion[]) {
  const groups=new Map<string,{exercise:string;items:Array<{id:string;title:string;questions:NfQuestion[]}>}>();
  for(const q of questions){
    const m=liftQuestionMeta(q); if(!m)continue;
    let g=groups.get(m.exercise);
    if(!g){g={exercise:m.exercise,items:[]};groups.set(m.exercise,g);}
    let i=g.items.find(i=>i.id===m.item_id);
    if(!i){i={id:m.item_id,title:m.title,questions:[]};g.items.push(i);}
    i.questions.push(q);
  }
  return [...groups.values()];
}

/** Presentation-only upgrade for the exact previously issued default. Never delete questions,
 * answers, private media or review identities, and never reinterpret custom requests. */
export function legacyFinalPrepView(
  form: { title: string; description?: string | null; settings?: Record<string, unknown> | null },
  questions: NfQuestion[],
) {
  if (form.settings?.lift_request !== true || form.title !== LIFT_REQUEST_TEMPLATES.final.title) return null;
  const description = form.description?.trim();
  if (description !== PREVIOUS_FINAL_PREP_INSTRUCTIONS && description !== LEGACY_FINAL_PREP_INSTRUCTIONS) return null;
  const groups = groupLiftQuestions(questions);
  const exercises = ["Squat", "Bench Press", "Deadlift"];
  const current = ["Heaviest lift", "2nd heaviest lift", "3rd heaviest lift", "Final warm-up before heaviest lift"];
  const older = ["1st heaviest of prep", "2nd heaviest of prep", "3rd heaviest of prep", "Last warm-up"];
  if (groups.length !== exercises.length || questions.some(q => !liftQuestionMeta(q) || q.required ||
      (q.question_type === "info" && q.help_text?.trim()) ||
      q.conditional_logic?.show_if?.length || q.conditional_logic?.hide_if?.length)) return null;
  const hidden = new Set<string>();
  const titles = new Map<string, string>();
  for (const exercise of exercises) {
    const group = groups.find(g => g.exercise === exercise);
    if (!group || group.items.length !== 4) return null;
    const schema = [current, older].find(set => set.every(title => group.items.some(i => i.title === title)));
    if (!schema) return null;
    for (const [index, title] of schema.entries()) {
      const item = group.items.find(i => i.title === title)!;
      if (index === 3) item.questions.forEach(q => hidden.add(q.id));
      else titles.set(item.id, "Lift " + (index + 1));
    }
  }
  return { hidden, titles, instructions: FINAL_PREP_INSTRUCTIONS };
}
