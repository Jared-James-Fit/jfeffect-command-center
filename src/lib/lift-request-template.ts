import type { NfQuestion, NfQuestionType } from "@/lib/native-forms";

export const LIFT_REQUEST_CATEGORY = "Powerlifting & Competitions";
export const LIFT_REQUEST_GUIDANCE = "Include the video, weight and RPE for each.\n\nTry to fill out as much as you can. You can submit an incomplete form and come back to finish it anytime.";
const PREVIOUS_FINAL_PREP_INSTRUCTIONS = "Please share your 3 heaviest completed lifts from this prep and your last warm-up before your heaviest lift.\n\n" + LIFT_REQUEST_GUIDANCE;
const NINE_LIFT_INSTRUCTIONS = "Share your 3 heaviest completed lifts for each exercise from this prep, in any order. Add weight, RPE and video where possible. Fill in as much as you can.";
const PREVIOUS_HEAVY_SET_INSTRUCTIONS = "Share at least one recent heavy set for each lift if possible. Singles and rep sets are welcome. Add more if you think they’ll give me a better idea of how you lift. Include weight, reps, RPE and video where possible.";
export const FINAL_PREP_INSTRUCTIONS = "Share at least one recent heavy set for each lift from your current prep, if possible. Singles and rep sets are welcome. Add more if you think they’ll give me a better idea of how you’re lifting. Include weight, reps, RPE and video where possible.";
export const FINAL_PREP_MAX_PER_EXERCISE = 12;
const LEGACY_FINAL_PREP_INSTRUCTIONS = "Share your three heaviest successfully completed lifts from this competition prep, ranked by weight (not RPE), for each exercise. Choose three separate lifts and include the final warm-up before your heaviest lift. This helps your coach review technique, strength and potential competition attempts.";
export const LIFT_REQUEST_TEMPLATES = {
  final: { title: "Final Prep Lift Review", instructions: FINAL_PREP_INSTRUCTIONS, items: ["Lift 1"] },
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
  if(text==="Add your recent heavy sets from this prep for each exercise. Singles and rep sets are welcome. Include weight, reps, RPE and video where possible. Add as many as you can.")return FINAL_PREP_INSTRUCTIONS;
  if(text===PREVIOUS_HEAVY_SET_INSTRUCTIONS)return FINAL_PREP_INSTRUCTIONS;
  if(text===FINAL_PREP_INSTRUCTIONS||text===NINE_LIFT_INSTRUCTIONS)return text;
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
  if(isExpandableFinalPrepDraft(draft)) return [draft.title.trim(),draft.instructions.trim(),"Squat · Bench Press · Deadlift","You can add up to 12 sets per exercise. Footage from another coach or training app is fine. Send what you have now and add more later. No need to record or perform new lifts."].join("\n\n");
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
/** Only the untouched default is expandable. Explicit coach customization stays fixed. */
export function isExpandableFinalPrepDraft(draft: LiftRequestDraft): boolean {
  return draft.title.trim() === LIFT_REQUEST_TEMPLATES.final.title &&
    draft.instructions.trim() === FINAL_PREP_INSTRUCTIONS &&
    draft.groups.length === 3 &&
    ["Squat","Bench Press","Deadlift"].every(exercise => draft.groups.some(g =>
      g.exercise.trim() === exercise && g.items.length === 1 &&
      g.items[0].title.trim() === "Lift 1" && !g.items[0].instructions.trim()));
}
/** Allocate private native-form slots once, when the coach creates the form.
 * The athlete reveals rows locally; no permission to edit shared form definitions is needed. */
export function materializeExpandableFinalPrep(draft: LiftRequestDraft, id: () => string = newId): LiftRequestDraft {
  if (!isExpandableFinalPrepDraft(draft)) return draft;
  return { ...draft, groups: draft.groups.map(g=>({ ...g, items: [
    ...g.items, ...Array.from({length: FINAL_PREP_MAX_PER_EXERCISE-1},(_,i)=>({id:id(),title:"Lift "+(i+2),instructions:""})),
  ] })) };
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

/** Standard final-prep presentation. Preserve every original question, answer and media
 * identity. Existing fixed templates remain readable even before spare slots are provisioned. */
export function finalPrepView(
  form: { title: string; description?: string | null; settings?: Record<string, unknown> | null },
  questions: NfQuestion[],
) {
  if (form.settings?.lift_request !== true || form.title !== LIFT_REQUEST_TEMPLATES.final.title) return null;
  const description = form.description?.trim();
  const expandable = form.settings?.dynamic_final_prep === true;
  if (!expandable && description !== PREVIOUS_FINAL_PREP_INSTRUCTIONS && description !== LEGACY_FINAL_PREP_INSTRUCTIONS && description !== NINE_LIFT_INSTRUCTIONS) return null;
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
    if (!group) return null;
    const schema = [current, older].find(set => set.every(title => group.items.some(i => i.title === title)));
    const numbers: number[] = [];
    for (const item of group.items) {
      const index = schema?.indexOf(item.title) ?? -1;
      if (index === 3) { item.questions.forEach(q => hidden.add(q.id)); continue; }
      const number = index >= 0 ? index+1 : Number(/^Lift (\d+)$/.exec(item.title)?.[1]);
      if (!Number.isInteger(number) || number < 1 || number > FINAL_PREP_MAX_PER_EXERCISE || numbers.includes(number)) return null;
      numbers.push(number);
      titles.set(item.id, "Lift " + number);
    }
    const expected = expandable ? FINAL_PREP_MAX_PER_EXERCISE : 3;
    if (numbers.length !== expected || numbers.some(n=>n>expected)) return null;
  }
  return { hidden, titles, instructions: FINAL_PREP_INSTRUCTIONS };
}

/** Show the first slot, user-requested slots, and any saved/in-progress slots (even with gaps). */
export function visibleFinalPrepItems<T extends { id: string }>(items: T[], revealed: ReadonlySet<string>, hasData: (item: T) => boolean): T[] {
  return items.filter((item,index)=>index===0 || revealed.has(item.id) || hasData(item));
}
