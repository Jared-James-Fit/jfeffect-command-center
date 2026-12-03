/**
 * Works out, for one person, every requirement that applies to them and where
 * each stands. Pure and deterministic (model.ts says what goes in).
 *
 * The promises it keeps:
 *  - Evidence is only ever read. A requirement is complete because a record
 *    says so (an acceptance of that document, a signature, a submitted form,
 *    accepted terms); nothing here stands in for one.
 *  - An earlier acceptance counts for the current version only where the rule
 *    allows it (Terms and Privacy, as they always have) and only at or above
 *    the re-acceptance floor: the newest version that asked everyone again.
 *    It's labelled as earlier ("applies by notice"), never as the current one.
 *    The Membership Agreement uses its own rule (memberAgreementSatisfied).
 *  - Nothing that isn't live is ever asked for: a draft, a version that still
 *    needs professional review, an archived or emergency-disabled document, an
 *    inactive form. The owner sees "Not live"; the person never sees it.
 *  - An exemption is the owner's explicit decision with a reason. It reads as
 *    "Exempt", never as accepted, never applies to a rule an existing flow
 *    enforces, and lapses once a later version of the document asks again.
 *  - A response that needs the coach's review (a "Yes" on the health
 *    screening) is waiting on the coach, not done.
 *  - A gate blocks only once live and past its grace: people who were already
 *    here when it went live get `graceDays`; anyone who arrives after is asked
 *    from day one. For a managed rule this only reports the flow's own gate.
 */
import { resolveAgreementState } from "@/lib/coaching-agreement/rules";
import { memberAgreementSatisfied } from "@/lib/membership-agreement/acks";
import {
  deriveTags,
  ruleApplies,
  ruleKind,
  TEAM_TAGS,
  type Enforcement,
  type Exemption,
  type LegalAcceptance,
  type RelationshipTag,
  type RequirementRule,
  type RuleSource,
  type Sources,
  type Subject,
} from "./model";

export type RequirementStatus = "complete" | "complete_prior" | "awaiting_review" | "outstanding" | "exempt" | "not_live";

export type RecordKind = "legal_acceptance" | "coaching_signature" | "form_submission" | "handling_terms";

export type ResolvedRequirement = {
  ruleId: string;
  key: string;
  /** The key the older screens use: "coaching", "setup_goals", "legal:<doc id>", "form:<id>"… */
  legacyKey: string;
  title: string;
  source: RuleSource;
  managed: boolean;
  kind: "team" | "client";
  /** One meet, for a requirement asked once per meet. */
  occurrence: { id: string; label: string; date: string } | null;
  status: RequirementStatus;
  /** Plain words: why it's in this state. */
  reason: string;
  live: boolean;
  enforcement: Enforcement;
  /** It blocks the person right now (a live, outstanding gate past its grace). */
  blocking: boolean;
  /** When a gate starts blocking (null: never). */
  gateFrom: string | null;
  /** When it's due: an assignment's date, a meet, the next in-person session, or a gate's start. */
  dueAt: string | null;
  assigned: boolean;
  doneAt: string | null;
  recordId: string | null;
  recordKind: RecordKind | null;
  /** The version the record is for ("v9", "3.2"). */
  versionLabel: string | null;
  exemption: Exemption | null;
  /** The source's own id: the legal document, the form. */
  sourceId: string | null;
};

const DAY = 86_400_000;

function later(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  return new Date(a).getTime() >= new Date(b).getTime() ? a : b;
}

function plusDays(iso: string, days: number): string {
  return new Date(new Date(iso).getTime() + days * DAY).toISOString();
}

/**
 * The newest version, at or below the current one, that was published asking
 * everyone to accept again: no acceptance below it counts for the current
 * version (null: no version is current).
 */
export function reacceptFloorOf(
  versions: readonly { versionNumber: number; publishedAt: string | null; requiresReacceptance: boolean }[],
  currentNumber: number | null,
): number | null {
  if (currentNumber == null) return null;
  let floor: number | null = null;
  for (const v of versions) {
    if (v.publishedAt && v.requiresReacceptance && v.versionNumber <= currentNumber) floor = Math.max(floor ?? 0, v.versionNumber);
  }
  return floor;
}

/**
 * When a gate starts blocking one person: from the moment they joined if they
 * joined after it went live, else when it went live plus its grace.
 */
export function gateStart(liveSince: string | null, startedAt: string | null, graceDays: number): string | null {
  if (!liveSince) return null;
  if (startedAt && new Date(startedAt).getTime() > new Date(liveSince).getTime()) return startedAt;
  return graceDays > 0 ? plusDays(liveSince, graceDays) : liveSince;
}

type Evaluated = Pick<
  ResolvedRequirement,
  "status" | "reason" | "live" | "doneAt" | "recordId" | "recordKind" | "versionLabel"
> & { liveSince: string | null };

const notLive = (reason: string): Evaluated => ({
  status: "not_live",
  reason,
  live: false,
  doneAt: null,
  recordId: null,
  recordKind: null,
  versionLabel: null,
  liveSince: null,
});

/** A legal document rule for one person (null: this version isn't one the rule asks for). */
export function evaluateLegal(rule: RequirementRule, sources: Sources, acceptances: readonly LegalAcceptance[]): Evaluated | null {
  const doc = rule.legalDocumentId ? sources.legal[rule.legalDocumentId] : undefined;
  if (!doc) return notLive("The document is missing.");
  if (doc.archived) return notLive("The document is archived.");
  if (doc.emergencyDisabled) return notLive("The document is switched off.");
  const v = doc.current;
  if (!v || v.status !== "published") return notLive("No version is published yet.");
  if (v.needsLegalReview) return notLive("The current version still needs professional review.");
  // Earlier versions of this document were never asked for here (accepted at checkout).
  if (rule.options.minVersion && v.versionNumber < rule.options.minVersion) return null;
  const liveSince = v.publishedAt;
  const mine = acceptances
    .filter((a) => !a.revokedAt && a.documentId === doc.id)
    .sort((a, b) => b.acceptedAt.localeCompare(a.acceptedAt));
  const record = (a: LegalAcceptance, carried: boolean, reason: string): Evaluated => ({
    status: carried ? "complete_prior" : "complete",
    reason,
    live: true,
    doneAt: a.acceptedAt,
    recordId: a.id,
    recordKind: "legal_acceptance",
    versionLabel: a.versionNumber != null ? `v${a.versionNumber}` : null,
    liveSince,
  });

  if (rule.options.acceptance === "member_app") {
    const hit = memberAgreementSatisfied(
      { id: v.id, requires_reacceptance: v.requiresReacceptance },
      mine.map((a) => ({
        ...a,
        version_id: a.versionId,
        version_number: a.versionNumber,
        accepted_at: a.acceptedAt,
        revoked_at: a.revokedAt,
        signature_method: a.signatureMethod,
        context_ref: a.contextRef,
        checkbox_checked: a.checkboxChecked,
        acknowledgement_text: a.acknowledgementText,
      })),
    );
    if (hit) {
      return hit.carried
        ? record(hit.row, true, `Accepted version ${hit.row.versionNumber} in the app. Version ${v.versionNumber} changed only how it's accepted.`)
        : record(hit.row, false, `Accepted version ${v.versionNumber} in the app.`);
    }
  } else {
    const exact = mine.find((a) => a.versionId === v.id);
    if (exact) return record(exact, false, `Accepted version ${v.versionNumber}.`);
    if (rule.options.carryForward && !v.requiresReacceptance) {
      const floor = Math.max(doc.reacceptFloor ?? 1, rule.options.minVersion ?? 1);
      const prior = mine.find((a) => a.versionNumber != null && a.versionNumber >= floor && a.versionNumber < v.versionNumber);
      if (prior) {
        return record(prior, true, `Accepted version ${prior.versionNumber}. Version ${v.versionNumber} was published without asking again, so it applies by notice.`);
      }
    }
  }
  const earlier = mine[0];
  const floorWords = doc.reacceptFloor && earlier?.versionNumber != null && earlier.versionNumber < doc.reacceptFloor
    ? `; version ${doc.reacceptFloor} asked everyone to accept again`
    : "";
  return {
    status: "outstanding",
    reason: earlier ? `Accepted version ${earlier.versionNumber ?? "an earlier version"}${floorWords || `; version ${v.versionNumber} asks again`}.` : "Not accepted yet.",
    live: true,
    doneAt: null,
    recordId: null,
    recordKind: null,
    versionLabel: null,
    liveSince,
  };
}

function evaluateCoaching(subject: Subject): Evaluated {
  const c = subject.coaching ?? { latestSignature: null, exempt: null, resignRequestedAt: null, resignNote: null };
  const state = resolveAgreementState({
    latestSignature: c.latestSignature ? { ...c.latestSignature, hasGuardian: false } : null,
    exempt: c.exempt,
    resignRequestedAt: c.resignRequestedAt,
    resignNote: c.resignNote,
  });
  // The Coaching Agreement is always live (its text is in the app).
  const liveSince = null;
  if (state.state === "exempt") {
    return {
      status: "exempt",
      reason: state.kind === "offline_signed" ? "Signed outside the app." : "Not required for this client.",
      live: true,
      doneAt: state.setAt,
      recordId: null,
      recordKind: null,
      versionLabel: null,
      liveSince,
    };
  }
  if (state.state === "signed") {
    return { status: "complete", reason: `Signed version ${state.signature.version}.`, live: true, doneAt: state.signature.signedAt, recordId: state.signature.id, recordKind: "coaching_signature", versionLabel: state.signature.version, liveSince };
  }
  const reason =
    state.reason === "admin_request"
      ? "Asked to sign again."
      : state.reason === "new_version"
        ? `Signed version ${state.previous?.version}; the agreement changed since.`
        : "Not signed yet.";
  return { status: "outstanding", reason, live: true, doneAt: null, recordId: null, recordKind: null, versionLabel: state.previous?.version ?? null, liveSince };
}

function evaluateForm(rule: RequirementRule, sources: Sources, subject: Subject, now: Date): Evaluated {
  const form = rule.formId ? sources.forms[rule.formId] : undefined;
  if (!form) return notLive("The form is missing.");
  if (form.archived) return notLive("The form is archived.");
  if (!form.active) return notLive("The form isn't switched on yet.");
  const latest = subject.forms
    .filter((s) => s.formId === form.id)
    .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt))[0];
  const maxAge = rule.options.maxAgeDays;
  const fresh = latest && (!maxAge || now.getTime() - new Date(latest.submittedAt).getTime() <= maxAge * DAY);
  if (latest && fresh) {
    const flag = rule.options.flagWhen;
    const flagged = !!flag && flag.questionIds.some((q) => latest.answers?.[q] === flag.equals);
    if (flagged && !latest.reviewedAt) {
      return { status: "awaiting_review", reason: "Sent in. An answer needs the coach's review before it counts.", live: true, doneAt: latest.submittedAt, recordId: latest.id, recordKind: "form_submission", versionLabel: null, liveSince: null };
    }
    return {
      status: "complete",
      reason: flagged ? "Sent in and reviewed by the coach." : "Sent in.",
      live: true,
      doneAt: latest.submittedAt,
      recordId: latest.id,
      recordKind: "form_submission",
      versionLabel: null,
      liveSince: null,
    };
  }
  return {
    status: "outstanding",
    reason: latest ? `Last sent ${latest.submittedAt.slice(0, 10)}; it's due again.` : "Not sent yet.",
    live: true,
    doneAt: null,
    recordId: null,
    recordKind: null,
    versionLabel: null,
    liveSince: null,
  };
}

function legacyKeyOf(rule: RequirementRule): string {
  if (rule.source === "coaching_agreement") return "coaching";
  if (rule.source === "legal_document") return `legal:${rule.legalDocumentId}`;
  if (rule.source === "native_form") return `form:${rule.formId}`;
  return rule.systemCheck === "goals_setup" ? "setup_goals" : rule.systemCheck === "competition_setup" ? "setup_competition" : "handling_terms";
}

export type ResolveScope = {
  /**
   * "client": only client rules, and the person's team relationships left out
   * (what a coach may see about their client); "all": everything (the person
   * themselves, the admin).
   */
  scope?: "client" | "all";
};

/** Everything that applies to one person, in the catalogue's order. */
export function resolveRequirements(
  rules: readonly RequirementRule[],
  sources: Sources,
  subject: Subject,
  now: Date,
  opts: ResolveScope = {},
): ResolvedRequirement[] {
  const tags = deriveTags(subject, now);
  if (opts.scope === "client") for (const t of TEAM_TAGS) tags.delete(t);
  const scoped = opts.scope === "client" ? rules.filter((r) => ruleKind(r) === "client") : rules;
  return resolveWithTags(scoped, sources, subject, tags, now);
}

export function resolveWithTags(
  rules: readonly RequirementRule[],
  sources: Sources,
  subject: Subject,
  tags: ReadonlySet<RelationshipTag>,
  now: Date,
): ResolvedRequirement[] {
  const out: ResolvedRequirement[] = [];
  const sorted = [...rules].sort((a, b) => a.sort - b.sort || a.title.localeCompare(b.title));
  for (const rule of sorted) {
    // A rule an existing flow enforces is only reported on: the generic
    // assignment and exemption never apply to it, so the tracker can't say
    // something the person's own screen doesn't (model.ts MANAGED_BY).
    const assignment = rule.managedBy ? null : subject.assignments.find((a) => a.ruleId === rule.id) ?? null;
    if (!ruleApplies(rule, tags, !!assignment)) continue;
    let exemption = rule.managedBy ? null : subject.exemptions.find((e) => e.ruleId === rule.id) ?? null;

    const occurrences: { occurrence: ResolvedRequirement["occurrence"]; ev: Evaluated }[] = [];
    if (rule.source === "legal_document") {
      const ev = evaluateLegal(rule, sources, subject.legal);
      if (!ev) continue;
      // An exemption given for an earlier version lapses once a later one asks everyone again.
      const doc = rule.legalDocumentId ? sources.legal[rule.legalDocumentId] : undefined;
      if (exemption && doc?.reacceptFloor && (exemption.versionNumber ?? 0) < doc.reacceptFloor) exemption = null;
      occurrences.push({ occurrence: null, ev });
    } else if (rule.source === "coaching_agreement") {
      if (!tags.has("coaching_client")) continue;
      occurrences.push({ occurrence: null, ev: evaluateCoaching(subject) });
    } else if (rule.source === "native_form") {
      occurrences.push({ occurrence: null, ev: evaluateForm(rule, sources, subject, now) });
    } else if (rule.systemCheck === "goals_setup") {
      if (!subject.client?.goalsRequired) continue;
      const done = subject.client.goalsComplete;
      occurrences.push({ occurrence: null, ev: { status: done ? "complete" : "outstanding", reason: done ? "Filled in." : "Not filled in yet.", live: true, doneAt: null, recordId: null, recordKind: null, versionLabel: null, liveSince: null } });
    } else {
      for (const m of subject.handlingMeets) {
        const terms = rule.systemCheck === "handling_terms";
        const done = terms ? m.termsDone : m.intakeDone;
        occurrences.push({
          occurrence: { id: m.id, label: m.name, date: m.date },
          ev: {
            status: done ? "complete" : "outstanding",
            reason: done ? (terms ? "Terms accepted." : "Filled in.") : "Not done yet.",
            live: true,
            doneAt: terms ? m.termsAcceptedAt : null,
            recordId: terms && m.termsDone ? m.id : null,
            recordKind: terms && m.termsDone ? "handling_terms" : null,
            versionLabel: null,
            liveSince: null,
          },
        });
      }
    }

    for (const { occurrence, ev } of occurrences) {
      let status = ev.status;
      let reason = ev.reason;
      // The owner's exemption stands in for nothing; it only says it isn't asked.
      if (exemption && ev.live && status === "outstanding") {
        status = "exempt";
        reason = exemption.kind === "signed_elsewhere" ? "Signed outside the app." : "Not needed for this person.";
      }
      const liveSince = later(ev.liveSince, rule.activatedAt);
      let gateFrom = rule.enforcement === "gate" && ev.live ? gateStart(liveSince, subject.startedAt, rule.graceDays) : null;
      if (gateFrom && assignment?.dueAt) gateFrom = later(gateFrom, assignment.dueAt);
      const outstandingNow = status === "outstanding";
      const blocking = outstandingNow && !!gateFrom && now.getTime() >= new Date(gateFrom).getTime();
      const dueAt = outstandingNow
        ? assignment?.dueAt ??
          (occurrence ? occurrence.date : null) ??
          (rule.stage === "before_service" && subject.nextInPersonAt ? subject.nextInPersonAt : null) ??
          gateFrom
        : null;
      out.push({
        ruleId: rule.id,
        key: rule.key,
        legacyKey: legacyKeyOf(rule),
        title: rule.title,
        source: rule.source,
        managed: !!rule.managedBy,
        kind: ruleKind(rule),
        occurrence,
        status,
        reason,
        live: ev.live,
        enforcement: rule.enforcement,
        blocking,
        gateFrom,
        dueAt,
        assigned: !!assignment,
        doneAt: ev.doneAt,
        recordId: ev.recordId,
        recordKind: ev.recordKind,
        versionLabel: ev.versionLabel,
        exemption: status === "exempt" ? exemption : null,
        sourceId: rule.legalDocumentId ?? rule.formId ?? null,
      });
    }
  }
  return out;
}

export const isDone = (r: Pick<ResolvedRequirement, "status">) =>
  r.status === "complete" || r.status === "complete_prior" || r.status === "exempt";

/** Live requirements the person still has to do. */
export function outstanding(list: readonly ResolvedRequirement[]): ResolvedRequirement[] {
  return list.filter((r) => r.live && r.status === "outstanding");
}

/** Live requirements someone (the person or the coach) still has to act on. */
export function needsAction(list: readonly ResolvedRequirement[]): ResolvedRequirement[] {
  return list.filter((r) => r.live && (r.status === "outstanding" || r.status === "awaiting_review"));
}

export const STATUS_WORD: Record<RequirementStatus, string> = {
  complete: "Done",
  complete_prior: "Accepted an earlier version",
  awaiting_review: "Needs the coach's review",
  outstanding: "Needed",
  exempt: "Exempt",
  not_live: "Not live",
};
