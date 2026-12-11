import { casualize, coachPerspectiveLeak, type VoiceProfile } from "@/lib/coach-voice";
import { FALSE_AUTHORSHIP, type ReplyStyle } from "./reply";

function answer(value: unknown): string {
  if (typeof value !== "string" || FALSE_AUTHORSHIP.test(value) || coachPerspectiveLeak(value)) return "";
  const text = value.trim().replace(/\s+/g, " ");
  if (text.length <= 130) return text;
  return text.slice(0, 130).replace(/\s+\S*$/, "").trimEnd() + "…";
}

function quote(value: string): string {
  return `“${value.replace(/[.!?]+$/, "")}”`;
}

type CheckinReply = {
  answers: Record<string, unknown>;
  current?: string;
  style?: ReplyStyle;
  custom?: string | null;
  voice?: VoiceProfile;
  missed?: { firstName?: string };
};

/** Text a coach can edit and send. Facts come from the submitted answers, never another draft. */
export function internalCheckinReply({ answers, current, style, custom, voice, missed }: CheckinReply): string {
  if (missed) {
    const greeting = missed.firstName ? `Hey ${missed.firstName}, ` : "Hey, ";
    return casualize(greeting + "I haven’t heard how the last couple of weeks have gone. How are training and recovery, and is there anything making it harder to check in?");
  }
  const win = answer(answers.win);
  const goal = answer(answers.next_week_goal) || answer(answers.goal);
  const pain = answer(answers.pain_details);
  const flags = Array.isArray(answers.recovery_flags) ? answers.recovery_flags : [];
  const help = answer(answers.help) || answer(answers.hardest) || answer(answers.food_changes);
  const weeklyNote = answer(answers.weekly_note);
  const cardio = answer(answers.cardio_issue);
  const water = answer(answers.water_issue);
  const training = Number(answers.training_rating);
  const nutrition = Number(answers.nutrition_rating);
  const strengths = [
    training >= 4 && training <= 5 ? "training" : "",
    nutrition >= 4 && nutrition <= 5 ? "nutrition" : "",
  ].filter(Boolean).join(" and ");
  const winLine = win ? `Good work on ${quote(win)}.` : "";
  const strengthLine = strengths ? `Good week for ${strengths}.` : "";
  const goalLine = goal ? `For ${quote(goal)}, whats the first thing you can get done this week?` : "";
  const goalAlternative = goal ? `Where could ${quote(goal)} get knocked off track this week?` : "";
  const trainingFocus = training >= 1 && training <= 2 ? "Which part of training do we need to look at first?" : "";
  const trainingConcern = training >= 1 && training <= 3 || flags.includes("Training");
  const nutritionFocus = nutrition >= 1 && nutrition <= 2 ? "Which meal was hardest to keep consistent?" : "";

  let options: string[][];
  if (pain || flags.includes("Pain / injury")) {
    options = [
      [pain ? `On the pain you flagged (${quote(pain)}), what still brings it on?` : "What movement brings on the pain now?", winLine],
      ["Has the pain settled since the check-in, or is it still cutting any sets short?", goal ? `We can talk through ${quote(goal)} once I know whats still bothering you.` : strengthLine],
      ["Before the next session, tell me where you feel the pain and whether its changed since you wrote in.", winLine],
    ];
  } else if (help || cardio || water) {
    const issue = help || cardio || water;
    const topic = help ? "the thing you asked for help with" : cardio ? "cardio" : "water";
    options = [
      [`On ${topic} (${quote(issue)}), whats the part we need to sort out first?`, winLine || strengthLine],
      [winLine || strengthLine, `What would make ${quote(issue)} easier to deal with this week?`, goalLine],
      [`I saw your note about ${quote(issue)}. When did it get most in the way?`, goalLine || winLine],
    ];
  } else if (answers.recovery_rating === "Struggling") {
    options = [
      ["Where are you feeling the recovery issues most, in your sessions or outside the gym?", winLine],
      ["What has been the biggest thing affecting your recovery this week?", goalLine],
      ["Before we push the next week, whats one thing we can do to make recovery more manageable?", winLine],
    ];
  } else if (weeklyNote) {
    // Keep private text inside the app. Recognize only explicit topics; never infer a meet date,
    // work commitments, missed sessions or a plan change. Vary the question, not just punctuation.
    const work = /\b(work week|workload|work schedule|work was|audit|busy at work|long shifts?)\b/i.test(weeklyNote);
    const meet = /\b(meet|competition|comp prep)\b/i.test(weeklyNote);
    const opener = work ? "sounds like work was pretty demanding this week" : "";
    const focus = meet ? "lets start looking at what we need for the next meet" : "";
    if (work && meet) {
      options = [
        [opener + "! " + focus + ".", "hows your schedule looking this coming week & is there anything we need to work around for training?"],
        ["with the next meet in mind, I want to make sure training fits around work.", "what do you feel we need to focus on first?"],
        ["sounds like you've had a lot going on with work.", "lets talk through the next meet & what we can realistically get done this week."],
      ];
    } else if (work) {
      options = [
        [opener + ".", "whats your schedule looking like for training this week?"],
        ["lets make sure this coming week is manageable around work.", "is there anything with training we need to work around?"],
        ["with work being busy, what would make it easier to get your sessions in?", winLine || strengthLine],
      ];
    } else if (meet) {
      options = [
        [focus + "!", "what do you want us to focus on first?"],
        ["what are you thinking for the next meet?", "lets work through what we need to do in training leading into it."],
        ["lets talk through the next meet.", "is there anything you want to work on before we put together the plan?"],
      ];
    } else {
      options = [
        [winLine || strengthLine, "on your note from this week, whats the main thing you'd like us to work through?"],
        [trainingConcern ? "whats been the biggest thing affecting training this week?" : "what would make next week a bit more manageable?", goalLine],
        ["lets talk through your update before we decide what to focus on next.", "is there anything you want me to help with?"],
      ];
    }
  } else {
    options = [
      [winLine || strengthLine, trainingFocus || nutritionFocus || goalLine || "What made the biggest difference this week?"],
      [goalAlternative || nutritionFocus || "What would you change going into the next week?", winLine || strengthLine],
      [strengthLine || winLine, goalLine || trainingFocus || "What do you want to keep doing from this week?"],
    ];
  }

  const note = style === "custom" ? custom?.toLowerCase() ?? "" : "";
  const preferred = style === "direct" || /\b(pain|help|direct)\b/.test(note) ? 0
    : /\b(goal|focus)\b/.test(note) ? 1 : style === "shorter" || /\b(short|shorter|brief)\b/.test(note) ? 2 : 0;
  const ordered = [...options.slice(preferred), ...options.slice(0, preferred)];
  const banned = (voice?.banned ?? []).map((phrase) => phrase.toLowerCase().trim()).filter(Boolean);
  const drafts = ordered.map((lines) => {
    const usable = lines.filter((line) => line && !banned.some((phrase) => line.toLowerCase().includes(phrase)));
    return casualize((style === "shorter" ? [usable.find((line) => line.endsWith("?")) || usable[0]] : usable).filter(Boolean).join("\n\n"));
  }).filter(Boolean);
  const distinct = [...new Set(drafts)];
  const currentText = String(current ?? "").trim();
  // Rotate using the exact currently displayed wording. Never return the same text.
  // If a strict banned list or shorter style collapses all alternatives, the caller
  // reports that no new grounded draft is available instead of silently succeeding.
  const index = distinct.indexOf(currentText);
  const next = distinct[(index + 1) % distinct.length];
  return next && next !== currentText ? next : "";
}
