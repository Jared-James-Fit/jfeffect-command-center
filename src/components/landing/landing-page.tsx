/**
 * jfeffect.com's front door (signed-out visitors on "/"). JF Effect is a
 * coaching brand with its own app: the app is free to use (by application, no
 * card) and 1:1 online coaching with Jared is a paid service (by application).
 *
 * Dec 2 2026: the page was cut to what earns its place. Ten parts, in the
 * order a visitor decides:
 *
 *   1. The promise, the product and both ways in (hero), with the proof strip.
 *   2. Who's behind it (MeetJared): Jared's story, record and credentials, all
 *      from the About page's verified facts, in his words, with a way to the
 *      full record.
 *   3. The app, six screens in one swipe, then sourced cost examples and its
 *      price ($0) with its single CTA, in compact sections.
 *   4. What coaching adds (the dark section: five rows and the check-in).
 *   5. Proof straight after: client photos and words.
 *   6. A compact price reveal (Plus, Complete and Nutrition), then every
 *      plan in one selection from coaching_packages.
 *   7. Questions, then one closing ask.
 *
 * The price story is restored in compact form, without the three full-screen
 * cost stages or staged coaching cards. The four stacked app chapters, desktop
 * builder figure, the pull quote and the "Which one is you?" list (all said
 * again by the plans) remain out.
 *
 * Honesty rules are unchanged: examples are labelled examples, no crossed-out
 * or "worth" prices, prices read from coaching_packages (never typed here,
 * only what's listed shows), the app is "the same app my coaching clients
 * train in" (true), every credential is on the About page, and the live JF
 * Effect program count is read from the members' library (proofTiles).
 *
 * Words are Jared's: plain, short, first person, no fitness-marketing lines
 * (landing-free-vs-coaching.test.ts keeps them out). Coaching is online only.
 *
 * Measured anonymously (site-funnel.ts): the landing view, the trainer-cost
 * line, the free app's $0 coming into view, the pricing section, which button
 * was tapped and which package.
 */
import { Suspense, useEffect, useRef, type ReactNode } from "react";
import "./landing-hero-motion.css";
import { Await, Link } from "@tanstack/react-router";
import { ChevronDown, Dumbbell, Gauge, History, Quote, Users } from "lucide-react";
import { SalesPageShell } from "@/components/sales/sales-page-shell";
import { PhoneShot } from "@/components/sales/coaching-hero";
import { MacroTargetsChart } from "@/components/nutrition/MacroTargetsChart";
import { StickyMobileCta } from "@/components/sales/sticky-mobile-cta";
import { Reveal } from "@/components/sales/reveal";
import { TRANSFORMATION_PHOTOS } from "@/components/sales/transformations-strip";
import { CLIENT_QUOTES } from "@/components/sales/client-quotes";
import { Block, Group, Heading, PrimaryCta, Rail, Surface, TextLink } from "@/components/sales/apple";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { COACH_NAME } from "@/lib/social-links";
import { trackJoin } from "@/lib/join-funnel";
import { trackSite } from "@/lib/site-funnel";
import { currentLaunchMode } from "@/lib/landing-launch";
import { HOME_CTA_ZONES } from "@/lib/public-nav";
import { CoachingPackagesGrid } from "@/components/sales/coaching-packages";
import { CostAnchorLine } from "@/components/landing/cost-anchors";
import { costAnchors } from "@/lib/coaching-packages/cost-anchors";
import { nutritionUpgrade, priceReveal } from "@/lib/coaching-packages/price-reveal";
import { FREE_SETTLE, PRICE_SETTLE, motion, useSeen, useStage } from "@/components/landing/stage-motion";
import {
  costAnswer,
  listedPackages,
  paidPackages,
  priceLabel,
  type PublicPackage,
} from "@/lib/coaching-packages/packages";
import { cn } from "@/lib/utils";
import { hostedImageProps } from "@/lib/hosted-image";
import shotLog from "@/assets/landing/app-log.webp";
import shotHome from "@/assets/landing/app-home.webp";
import shotFocus from "@/assets/landing/app-focus.webp";
import shotWeek from "@/assets/landing/app-week.webp";
import shotInsights from "@/assets/landing/app-insights.webp";
import shotBuild from "@/assets/landing/app-build.webp";
import shotChat from "@/assets/coaching/app-coach-chat.webp";
import shotPlan from "@/assets/coaching/app-nutrition.webp";
import jaredAsset from "@/assets/athletes/jared-napf-2026.jpg.asset.json";

export const JOIN_TO = "/join" as const;
/** Straight into the coaching application (seven questions, then a call). */
export const COACHING_APPLY_TO = "/coaching/apply" as const;
/** The full coaching page, for anyone who wants to read before applying. */
export const COACHING_TO = "/coaching" as const;
export const JOIN_CTA = "Get the free app";
export const COACHING_CTA = "Apply for coaching";
export const EXPLORE_CTA = "Explore coaching";
/** The hero's way down to the options, without saying a price before the app's been shown. */
export const PLANS_JUMP = "See plans and prices";

/** The options section's words; the cards themselves come from the packages. */
const PRICING = {
  eyebrow: "Plans and prices",
  title: "Start free. Add a coach when you want one.",
  sub: "Every coaching package includes the full app. Prices in Canadian dollars, plus applicable tax.",
  note: "Applying doesn't charge you. We talk on a short call first, and you only pay once we've agreed to start.",
  more: "How coaching works",
};

const HERO = {
  title: "Train like you have a coach.",
  body: "Follow my programs, build your own, or upload a plan you already have. Log every set in seconds and see what's working. It's the same app my coaching clients train in.",
};

/** Who's behind it, in numbers that are true and easy to check. The fourth tile is the app's live program count (proofTiles). */
const PROOF: Array<[string, string, string]> = [
  ["8", "International medals", "Team Canada, 7 of them gold"],
  ["2×", "International champion", "NAPF and Commonwealth, 2026"],
  ["100+", "People coached", "Beginners to IPF Worlds"],
];

/** When the program count can't be read: another true number, so the strip still has four. */
const EXERCISES_TILE: [string, string, string] = ["2,000+", "Exercises", "Almost all with a how-to video"];

/**
 * The proof strip: the three numbers above, then how many JF Effect programs
 * are live in the members' app, read from the library (public_program_count()),
 * never typed, so a program added there shows here.
 */
export function proofTiles(programs: number | null | undefined): Array<[string, string, string]> {
  const tile: [string, string, string] =
    programs && programs > 0
      ? [String(programs), programs === 1 ? "Program in the app" : "Programs in the app", "Strength, muscle, running, home"]
      : EXERCISES_TILE;
  return [...PROOF, tile];
}

/** The live program count, whether it came with the page or is still on its way. */
type ProgramsIn = Promise<number | null> | number | null | undefined;

/** The app, one capability at a time, each on its own screen: the first four in the app's own order. */
type AppChapter = { eyebrow: string; title: string; body: string } & (
  { src: string; alt: string; preview?: never } | { preview: "nutrition" | "league"; src?: never; alt?: never }
);
const CHAPTERS: AppChapter[] = [
  {
    eyebrow: "Programs",
    title: "Your program, on your days.",
    body: "Follow one of mine. The workouts land on your training days.",
    src: shotWeek,
    alt: "The Workouts screen: this week's calendar, today's lower body workout in progress, the program at week 7 of 13 and this month's progress",
  },
  {
    eyebrow: "Logging",
    title: "Log a set in seconds.",
    body: "Log one set at a time, with your previous session and prescribed targets right there.",
    src: shotLog,
    alt: "The workout logger: Romanian deadlift, 3 × 8 at RPE 7, last time 230 lb × 8, the first set logged at 235 lb and the next two with their reps and RPE already filled in",
  },
  {
    eyebrow: "Progress",
    title: "See what's working.",
    body: "Estimated maxes, PRs, volume and consistency from every set.",
    src: shotInsights,
    alt: "Training analytics over 12 weeks: estimated maxes up on the squat, bench and deadlift, every planned workout done, and sets a week",
  },
  {
    eyebrow: "Nutrition",
    title: "Eat for your goal.",
    body: "Set your calorie and macro targets. Log your meals and see how much you have left today.",
    preview: "nutrition",
  },
];

/** Your own program: built in the app, or brought in from a file. Both are in the free app today. */
const OWN: AppChapter[] = [
  {
    eyebrow: "Your own",
    title: "Build your own",
    body: "Build or import your own program. Make it fit your training days.",
    src: shotBuild,
    alt: "The program builder on a phone: week 5 of a 12 week program, the Strength block's lower day with a back squat top set and its back-offs at 85%, and the weeks along the bottom grouped by block",
  },
  {
    eyebrow: "Crew & League",
    title: "Make every session count.",
    body: "See your workout recap, compete in the monthly League and stay connected with the Crew.",
    preview: "league",
  },
];

/** The rest of the free app, one line each. Each is something a member has today. */
const FREE: Array<{ icon: typeof Dumbbell; text: string }> = [
  { icon: Dumbbell, text: "2,000+ exercises, almost all with a how-to video" },
  { icon: Gauge, text: "Bar speed on any set, if you train with a velocity tracker" },
  { icon: History, text: "Pause or switch programs and pick up where you left off" },
  { icon: Users, text: "The Crew, and a League that resets every month" },
];

/** The reveal: everything above, said in one line, then the price. */
const REVEAL = {
  lead: "Programs. Logging. Progress. Nutrition. The Crew.",
  /** The app's price, from the same formatter as every package price. */
  price: priceLabel(0),
  title: "The JF Effect app is free.",
  body: "No card, and nothing turns into a charge later. It's the same app my coaching clients train in.",
  /** Said plainly, so nobody reads free as free coaching. */
  without: "Not in it: a coach. Nobody writes a program around you or reads your check-ins. That's coaching, and it's next.",
};

/** What Jared does as an online coach. Each line is something a coaching client gets today. */
const COACHING: Array<{ title: string; body: string }> = [
  {
    title: "Your program",
    body: "Written for your goal, schedule and equipment, and changed as you progress.",
  },
  {
    title: "Weekly check-ins",
    body: "You check in from the app. I go through it with your numbers and tell you what's changing and why.",
  },
  {
    title: "Nutrition",
    body: "Calories, macros and a meal plan built around the food you eat, updated as your bodyweight moves.",
  },
  {
    title: "Technique and questions",
    body: "Film a set and I see it with its weight, reps and RPE, plus the bar path and speed the app reads from the video. Ask me anything in our chat. I usually reply within a day.",
  },
  {
    title: "Meet prep",
    body: "If you compete, we plan your season, peak and weight class, and before each meet you get a game plan with every attempt and warm-up.",
  },
];

/** Who's behind it: every line is on the About page. Jared's words, first person. */
const MEET = {
  eyebrow: "Your coach",
  title: "I coach the way I train.",
  body: "I started lifting in 2014 and coaching in 2017, working with clients full days in a commercial gym. Since 2021 JF Effect has been my full-time job, and I still compete for Team Canada. Whatever I ask of my clients, I'm doing myself.",
  /** The record, newest first: what a coach's word is worth is what they've done. */
  record: [
    ["2026", "Won the total at the NAPF North American and Commonwealth Championships"],
    ["2026", "Canadian Nationals: 2nd at 66 kg, 662.5 kg total, 9 for 9 attempts"],
    ["2026", "Top 50 all-time in the world at 66 kg powerlifting"],
    ["2018", "MABBA Men's Physique champion"],
  ] as Array<[string, string]>,
  athletes: "Athletes I've coached: Phillip Bennett, national champion and 6th at IPF Worlds in 2025. Dwayne Gordon, Central Canadian champion.",
  credentials: "GLPTI · DTS Level 1 · ISSA CPT · 5× drug-tested competitor",
  more: "My full record and story",
  photoAlt: "Jared McIntyre representing Canada in international powerlifting competition",
};

/** Its answer comes from the packages on the site (costAnswer), these words only while they load. */
const COST_QUESTION = "What does coaching cost?";

const FAQ: Array<{ q: string; a: string }> = [
  {
    q: "What's free?",
    a: "The app: my programs, building or uploading your own, the training log, your PRs and progress, calories and macros, a meal plan you build, the food log and the Crew. No card, and nothing turns into a charge later.",
  },
  {
    q: "Why do I have to apply for a free app?",
    a: "I read every application myself. It keeps the Crew to people who train, and I can point you to the right program on day one. Most people are in within a day.",
  },
  {
    q: "Can I bring a program I already follow?",
    a: "Yes. Upload the spreadsheet, Word doc, PDF or photos, or paste it in. You check it before it's saved and it stays private to you. Reading a PDF or photos uses some of your free monthly credits. Only upload programs you wrote or have permission to use.",
  },
  {
    q: "How does online coaching work?",
    a: "Everything runs through the app: your program, your nutrition, weekly check-ins, video feedback and our chat. It works wherever you train, at home or in a gym. You can start with the free app and add coaching later. Your training history stays, so I start from everything you've already logged.",
  },
  {
    q: "Is it the same as a personal trainer?",
    a: "No. A personal trainer is beside you for the sessions you book. I'm not in the room: I write every session, read your check-ins, review the sets you film and change your plan as you go. You get a coach for your whole week rather than an hour at a time.",
  },
  {
    q: COST_QUESTION,
    a: "Applying is free. We talk on a short call before you commit to anything.",
  },
  {
    q: "I'm new to lifting. Is this for me?",
    a: "Yes. Some of my programs are written for beginners, and the app shows you what to do each day. Some are for training at home.",
  },
];

/** A client's words as they wrote them, starting with a capital (as quoted in print). */
function sentenceStart(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const SECONDARY_CLASS =
  "inline-flex h-[54px] items-center justify-center gap-1.5 rounded-2xl px-7 text-[17px] font-semibold text-foreground ring-1 ring-inset ring-foreground/20 transition hover:bg-secondary active:scale-[0.985] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/** The quiet second way in: same size as the primary, never red. */
function SecondaryCta({
  href,
  children,
  className,
  onClick,
}: {
  href: string;
  children: ReactNode;
  className?: string;
  onClick?: () => void;
}) {
  return (
    <a
      href={href}
      onClick={onClick}
      className={cn(
        "inline-flex h-[54px] items-center justify-center gap-1.5 rounded-2xl px-7 text-[17px] font-semibold text-foreground ring-1 ring-inset ring-foreground/20 transition hover:bg-secondary active:scale-[0.985] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
    >
      {children}
    </a>
  );
}

/** The packages, whether they came with the page or are still on their way (they never hold the page up). */
type PackagesIn = Promise<PublicPackage[]> | readonly PublicPackage[] | undefined;

function WithPackages({ packages, fallback = null, children }: { packages: PackagesIn; fallback?: ReactNode; children: (list: readonly PublicPackage[]) => ReactNode }) {
  if (!packages) return <>{fallback}</>;
  if (Array.isArray(packages)) return <>{children(packages as readonly PublicPackage[])}</>;
  return (
    <Suspense fallback={fallback}>
      <Await promise={packages as Promise<PublicPackage[]>}>{(list) => <>{children(list)}</>}</Await>
    </Suspense>
  );
}

/** Counts the pricing section once, the first time it's half on screen. */
function usePricingSeen() {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          trackSite("pricing_view", "home");
          io.disconnect();
        }
      },
      { threshold: 0.35 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return ref;
}

/** The proof strip, with the program count once it's read (it never holds the page up). */
function ProofStrip({ programs }: { programs?: ProgramsIn }) {
  const strip = (n: number | null) => (
    <div className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl bg-border/70 ring-1 ring-border/70 md:grid-cols-4" data-landing-proof>
      {proofTiles(n).map(([value, label, detail]) => (
        <div key={label} className="bg-card px-4 py-5 text-center">
          <div className="text-[24px] font-semibold leading-none tracking-[-0.02em] md:text-[30px]">{value}</div>
          <div className="mt-2 text-[13px] font-semibold">{label}</div>
          <div className="mt-1 text-[12px] leading-snug text-muted-foreground">{detail}</div>
        </div>
      ))}
    </div>
  );
  if (programs == null || typeof programs === "number") return strip(programs ?? null);
  return (
    <Suspense fallback={strip(null)}>
      <Await promise={programs}>{(n) => strip(n)}</Await>
    </Suspense>
  );
}

/**
 * Two of the app's screens, one in front of the other: the hero's product
 * shot. The back phone hides on the smallest phones, where one screen reads
 * better than two half-screens.
 */
function HeroDevices() {
  return (
    <div className="relative isolate mx-auto w-full max-w-[340px] pb-6 sm:max-w-[420px] lg:max-w-[460px]" data-hero-devices>
      <div aria-hidden className="pointer-events-none absolute inset-0 -z-10" data-hero-glow />
      <div className="absolute left-0 top-[9%] hidden w-[52%] -rotate-[5deg] min-[380px]:block">
        <div data-hero-motion="back-phone">
          <PhoneShot src={shotHome} eager sizes="(min-width: 1024px) 240px, (min-width: 640px) 220px, 180px" alt="Home in the JF Effect app: today's workout on the calendar and a bodyweight trend" />
        </div>
      </div>
      <div className="relative mx-auto w-[64%] min-[380px]:ml-auto min-[380px]:mr-0 min-[380px]:w-[60%]" data-hero-motion="front-phone">
        <PhoneShot
          src={shotFocus}
          priority
          sizes="(min-width: 1024px) 276px, (min-width: 640px) 252px, 50vw"
          alt="A workout in Focus mode: back squat, 4 × 5 at RPE 7, three sets logged at 295 lb with the bar speed of each"
          className="shadow-[0_40px_80px_-36px_rgba(0,0,0,0.6)]"
        />
      </div>
    </div>
  );
}

/** Isolated, read-only product detail: no account, network request or real client data.
 * Nutrition uses the same targets component as the member app. The League card
 * is an explicitly labelled example of the recap, not a live ranking. */
function FeaturePeek({ kind }: { kind: "nutrition" | "league" }) {
  return (
    <div className="relative mx-auto aspect-[390/555] w-full max-w-[230px] overflow-hidden rounded-[2rem] bg-[#0d0d0f] p-[6px] shadow-[0_28px_56px_-28px_rgba(0,0,0,0.5)] ring-1 ring-black/15 dark:ring-white/15">
      <div className="relative h-full overflow-hidden rounded-[1.65rem] bg-background text-foreground">
        <div aria-hidden className="absolute left-1/2 top-[3%] h-[6%] w-[31%] -translate-x-1/2 rounded-full bg-black" />
        <div className="px-3 pb-8 pt-[25%]">
          <div className="mb-2 flex items-center justify-between gap-1 text-[9px] font-medium text-muted-foreground"><span>JF Effect</span><span>Example data</span></div>
          {kind === "nutrition" ? (
            <>
              <div className="mb-2 text-sm font-semibold tracking-tight">Nutrition</div>
              <div className="space-y-2 rounded-xl border border-border bg-card p-2.5">
                <div className="text-[11px] font-semibold">Daily targets</div>
                <MacroTargetsChart calories={2000} protein={150} carbs={215} fats={60} compact className="[&_dl]:gap-1 [&_dl>div]:pl-1 [&_dt]:text-[9px] [&_dd]:text-[11px] [&_span.text-3xl]:text-xl" />
                <div className="border-t border-border pt-2 text-[11px] font-semibold">Food log <span className="float-right text-primary">+</span></div>
              </div>
            </>
          ) : (
            <>
              <div className="mb-2 text-sm font-semibold tracking-tight">Workout recap</div>
              <div className="rounded-xl border border-border bg-card p-3">
                <div className="text-[10px] font-semibold text-muted-foreground">Performance League</div>
                <div className="mt-1 text-3xl font-bold tracking-tight tabular-nums text-primary">#8</div>
                <div className="text-[10px] text-muted-foreground">Monthly rank · Example</div>
                <div className="mt-3 border-t border-border pt-2 text-[11px] font-semibold">Your next move</div>
                <div className="mt-1 text-[10px] text-muted-foreground">Stay consistent with your training.</div>
              </div>
              <div className="mt-2 rounded-xl border border-border bg-card p-2.5 text-[11px] font-semibold">The Crew <span className="float-right text-primary">→</span></div>
            </>
          )}
        </div>
        <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-[16%] bg-gradient-to-t from-background to-transparent" />
      </div>
    </div>
  );
}

/** One detail from the app, not an exhaustive product tour. */
function AppShot({ c }: { c: AppChapter }) {
  return (
    <div className="w-[58vw] max-w-[230px] shrink-0 snap-start md:w-auto md:max-w-none" data-landing-chapter>
      {c.preview ? <FeaturePeek kind={c.preview} /> : <PhoneShot src={c.src} alt={c.alt} className="max-w-[230px]" sizes="(min-width: 1024px) 165px, (min-width: 768px) 200px, 58vw" />}
      <p className="mt-4 text-[12px] font-semibold text-muted-foreground">{c.eyebrow}</p>
      <h3 className="mt-0.5 text-[16px] font-semibold leading-snug tracking-[-0.01em]">{c.title}</h3>
      <p className="mt-1 text-[14px] leading-snug text-muted-foreground">{c.body}</p>
    </div>
  );
}

/**
 * The app's price, as one compact band straight after the app is shown: $0
 * as the number, what's in it, what isn't (a coach, said plainly so free never
 * reads as free coaching), and the way in. Replaces the page-sized $0 screen;
 * counted the same (`free_reveal_view`). On the page from the first paint;
 * stage-motion.ts eases the number in only when it's still below the screen.
 */
function CompactCoachingReveal({ packages }: { packages: readonly PublicPackage[] }) {
  const premium = priceReveal(packages);
  const upgrade = nutritionUpgrade(packages);
  const flagship = premium?.flagship ?? upgrade?.flagship;
  const nutrition = upgrade?.flagship.slug === flagship?.slug ? upgrade : null;
  const [ref, phase] = useStage(0.25);
  useSeen(ref, "price_reveal_view", "home", 0.35);
  if (!flagship) return null;

  return (
    <div ref={ref} className="mx-auto mb-9 max-w-3xl overflow-hidden rounded-[28px] border border-border bg-card text-center" data-landing-compact-price-reveal>
      {premium && (
        <div className="px-5 py-5 md:py-6" data-compact-plus>
          <p className="text-[13px] font-semibold text-muted-foreground">{premium.anchor.name}</p>
          <p className="mt-1 font-semibold tracking-tight tabular-nums"><span className="text-[38px] md:text-[48px]">{premium.anchorPrice}</span><span className="ml-1 text-[16px] font-medium text-muted-foreground">{premium.per}</span></p>
          <p className="mx-auto max-w-md text-[14px] text-muted-foreground">{premium.callsSentence}</p>
          <p className="mt-3 text-[15px] font-medium">Don't need the private calls? Get the same coaching without them.</p>
        </div>
      )}
      <div className="border-y border-border bg-muted/40 px-5 py-7 md:py-9" data-compact-complete>
        <p className="text-[13px] font-semibold text-muted-foreground">{flagship.name} · Recommended</p>
        <p className="mt-2 font-semibold leading-none tracking-[-0.05em] tabular-nums" style={motion(phase, { ...PRICE_SETTLE, delay: 100, duration: 650, blur: 0 })}>
          <span className="text-primary text-[76px] md:text-[100px]">{priceLabel(flagship.priceCents)}</span><span className="ml-1 text-[19px] font-medium tracking-normal text-muted-foreground">/month</span>
        </p>
        {flagship.tagline && <p className="mx-auto mt-3 max-w-md text-balance text-[17px] font-medium">{flagship.tagline}</p>}
        <div className="mt-5 flex justify-center" data-inline-cta>
          <Link to={COACHING_APPLY_TO} search={{ package: flagship.slug, from: "reveal" } as never} onClick={() => trackSite("package_select", flagship.slug)} className="inline-flex min-h-[48px] w-full max-w-xs items-center justify-center rounded-2xl bg-primary px-5 py-3 text-[15px] font-semibold text-primary-foreground transition active:scale-[0.985] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {COACHING_CTA}
          </Link>
        </div>
      </div>
      {nutrition && (
        <div className="px-5 py-5 md:py-6" data-compact-nutrition>
          <p className="text-[15px] font-medium">Already have your training figured out?</p>
          <p className="mt-2 text-[13px] font-semibold text-muted-foreground">{nutrition.nutrition.name}</p>
          <p className="mt-1 font-semibold tracking-tight tabular-nums"><span className="text-[38px] md:text-[48px]">{nutrition.nutritionPrice}</span><span className="ml-1 text-[16px] font-medium text-muted-foreground">{nutrition.per}</span></p>
          {nutrition.nutrition.tagline && <p className="mx-auto max-w-md text-[14px] text-muted-foreground">{nutrition.nutrition.tagline}</p>}
          <p className="mx-auto mt-4 max-w-md text-balance text-[15px] leading-snug"><span className="font-semibold text-primary">{nutrition.difference} more per month</span> gets you {nutrition.flagship.name}, including a program written for you.</p>
        </div>
      )}
      <p className="px-4 pb-4 pt-2 text-[12px] text-muted-foreground">CAD, plus applicable tax.</p>
    </div>
  );
}

function FreeBand() {
  const [ref, phase] = useStage(0.3);
  useSeen(ref, "free_reveal_view", "home", 0.5);
  return (
    <section className="px-3 pb-4 sm:px-5" data-landing-reveal>
      <div
        ref={ref}
        className="mx-auto max-w-5xl rounded-[28px] bg-muted/50 px-6 py-9 ring-1 ring-border/60 md:px-10 md:py-11"
        data-reveal-stage={phase}
      >
        <div className="grid items-center gap-7 md:grid-cols-[auto_1fr] md:gap-12">
          <div className="text-center md:text-left">
            <p className="font-semibold leading-[0.9] tracking-[-0.06em]" style={motion(phase, FREE_SETTLE)} data-free-price>
              <span className="text-[96px] tabular-nums md:text-[132px]">{REVEAL.price}</span>
            </p>
          </div>
          <div className="text-center md:text-left">
            <h2 className="text-balance text-[26px] font-semibold leading-[1.1] tracking-[-0.025em] md:text-[34px]">
              {REVEAL.title}
            </h2>
            <p className="mt-2 text-[16px] leading-relaxed text-muted-foreground">{REVEAL.body}</p>
            <ul className="mx-auto mt-5 grid max-w-md gap-x-6 gap-y-2.5 text-left text-[14px] sm:grid-cols-2 md:mx-0 md:max-w-none" data-landing-free>
              {FREE.map(({ icon: Icon, text }) => (
                <li key={text} className="flex items-start gap-2.5">
                  <Icon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span>{text}</span>
                </li>
              ))}
            </ul>
            <p className="mt-4 text-balance text-[14px] leading-relaxed text-muted-foreground" data-free-without>
              {REVEAL.without}
            </p>
            <div className="mt-6 flex justify-center md:justify-start" data-inline-cta>
              <PrimaryCta to={JOIN_TO} className="w-full sm:w-auto sm:min-w-[240px]" onClick={() => trackSite("cta_free", "reveal")}>
                {JOIN_CTA}
              </PrimaryCta>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

/**
 * About me, on the front page: the photo, the story in a few lines, the record
 * and the credentials, and a way to the full page. It sits straight after the
 * proof strip because who you're trusting is the first thing to settle.
 */
function MeetJared() {
  const photo = hostedImageProps(jaredAsset.url, {
    sizes: "(min-width: 1024px) 372px, (min-width: 380px) 340px, calc(100vw - 40px)",
    fallback: 640,
  });
  return (
    <Reveal>
      <section className="scroll-mt-20" data-landing-meet>
        <div className="mx-auto grid max-w-5xl items-center gap-8 px-5 py-14 md:py-20 lg:grid-cols-[.8fr_1.2fr] lg:gap-14">
          <div className="mx-auto w-full max-w-[340px] lg:max-w-none">
            <img
              {...photo}
              alt={MEET.photoAlt}
              loading="lazy"
              decoding="async"
              width={800}
              height={1000}
              draggable={false}
              className="aspect-square w-full select-none rounded-[28px] bg-muted object-cover object-[50%_38%] ring-1 ring-border/70 sm:aspect-[4/5]"
            />
          </div>
          <div>
            <p className="text-[13px] font-semibold text-muted-foreground">{MEET.eyebrow}</p>
            <h2 className="mt-1.5 text-balance text-[30px] font-semibold leading-[1.1] tracking-[-0.025em] md:text-[40px]">
              {MEET.title}
            </h2>
            <p className="mt-3 text-[17px] leading-relaxed text-muted-foreground">{MEET.body}</p>
            <dl className="mt-6 divide-y divide-border/70 border-y border-border/70">
              {MEET.record.map(([year, line]) => (
                <div key={line} className="grid grid-cols-[48px_1fr] gap-3 py-3 text-[15px] leading-snug">
                  <dt className="font-semibold tabular-nums text-muted-foreground">{year}</dt>
                  <dd>{line}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-5 text-[15px] leading-relaxed text-muted-foreground">{MEET.athletes}</p>
            <p className="mt-2 text-[13px] text-muted-foreground">{MEET.credentials}</p>
            <div className="mt-5">
              <TextLink to="/about">{MEET.more}</TextLink>
            </div>
          </div>
        </div>
      </section>
    </Reveal>
  );
}

export function LandingPage({ packages, programs }: { packages?: PackagesIn; programs?: ProgramsIn } = {}) {
  useEffect(() => {
    // a signed-in launch renders this hidden for a moment: only real visitors count
    if (currentLaunchMode() === "landing") trackJoin("landing_view");
  }, []);
  const pricingRef = usePricingSeen();

  return (
    <SalesPageShell pageId="landing" ctaZones={HOME_CTA_ZONES}>
      {/* A. The promise, the product, and both ways in */}
      <section
        className="mx-auto grid max-w-5xl gap-10 px-5 pb-10 pt-6 md:pt-12 lg:grid-cols-[1.05fr_.95fr] lg:items-center lg:gap-10 lg:pb-14"
        data-landing-hero
      >
        <div className="text-center lg:text-left">
          <p className="text-[13px] font-semibold text-muted-foreground" data-hero-motion="eyebrow">
            {COACH_NAME} · Team Canada powerlifter
          </p>
          <h1 className="mx-auto mt-3 max-w-[14ch] text-balance text-[42px] font-semibold leading-[1.03] tracking-[-0.035em] md:text-[62px] lg:mx-0" data-hero-motion="headline">
            {HERO.title}
          </h1>
          <p className="mx-auto mt-5 max-w-xl text-[18px] leading-relaxed text-muted-foreground md:text-[19px] lg:mx-0" data-hero-motion="body">
            {HERO.body}
          </p>
          <div
            className="mt-7 flex flex-col gap-3 sm:flex-row sm:justify-center lg:justify-start"
            data-inline-cta
            data-hero-motion="actions"
          >
            <PrimaryCta to={JOIN_TO} className="sm:min-w-[210px]" onClick={() => trackSite("cta_free", "hero")}>
              {JOIN_CTA}
            </PrimaryCta>
            <SecondaryCta href="#coaching" className="sm:min-w-[210px]" onClick={() => trackSite("cta_coaching", "hero")}>
              {EXPLORE_CTA}
            </SecondaryCta>
          </div>
          <p className="mt-3 text-[13px] text-muted-foreground" data-hero-motion="details">
            Free, by application. About a minute to apply. No card.
          </p>
          <a
            href="#pricing"
            onClick={() => trackSite("cta_coaching", "hero-plans")}
            className="mt-4 inline-flex items-center gap-1 text-[15px] font-medium text-foreground underline-offset-4 hover:underline"
            data-landing-jump
            data-hero-motion="details"
          >
            {PLANS_JUMP}
            <ChevronDown className="h-4 w-4" aria-hidden />
          </a>
        </div>
        <HeroDevices />
      </section>

      {/* Why listen: the numbers, then who's behind them */}
      <div className="mx-auto max-w-5xl px-5">
        <Reveal y={8}>
          <ProofStrip programs={programs} />
        </Reveal>
      </div>
      <MeetJared />

      {/* The app: six screens in one swipe, then its price ($0) and the way in.
          The header's Free app stays lit while any of it is being read. */}
      <div data-nav-section="app">
        <section id="app" className="scroll-mt-20" data-landing-app>
          <div className="mx-auto max-w-6xl px-5 pb-8 pt-4 md:pt-8">
            <Heading eyebrow="The JF Effect app" title="Your training, nutrition and progress. One app." />
            <div
              role="region"
              aria-label="A glimpse inside the app"
              tabIndex={0}
              className="-mx-5 flex snap-x snap-mandatory gap-4 overflow-x-auto scroll-px-5 px-5 pb-3 [-webkit-overflow-scrolling:touch] [scrollbar-width:none] md:mx-0 md:grid md:grid-cols-3 md:gap-x-8 md:gap-y-10 md:overflow-visible md:px-0 md:pb-0 lg:grid-cols-6 lg:gap-x-5 [&::-webkit-scrollbar]:hidden"
              data-landing-own
            >
              {[...CHAPTERS, ...OWN].map((c) => (
                <AppShot key={c.title} c={c} />
              ))}
            </div>
          </div>
        </section>
        <WithPackages packages={packages}>
          {(list) => {
            const anchors = costAnchors(list);
            return anchors ? <CostAnchorLine anchors={anchors} /> : null;
          }}
        </WithPackages>
        <FreeBand />
      </div>

      {/* What a coach adds, then what it's done for people, then the prices */}
      <div data-cta-zone="coaching">
        <Reveal>
          <section id="coaching" className="scroll-mt-20 px-3 py-10 sm:px-5 md:py-14">
            <div
              className="mx-auto max-w-5xl overflow-hidden rounded-[28px] bg-foreground text-background"
              data-landing-coaching
            >
              <div className="grid gap-9 px-6 py-9 sm:px-8 md:py-12 lg:grid-cols-[1.15fr_.85fr] lg:items-center lg:gap-12 lg:px-14">
                <div>
                  <p className="text-[13px] font-semibold text-background/60">
                    The app gives you the tools. Coaching gives you a coach.
                  </p>
                  <h2 className="mt-2 text-balance text-[34px] font-semibold leading-[1.06] tracking-[-0.03em] md:text-[48px]">
                    I'll run your training.
                  </h2>
                  <p className="mt-4 max-w-xl text-[17px] leading-relaxed text-background/75">
                    I write your program and nutrition around your goal, your schedule and your
                    equipment. Every week I read your check-in, go through what you logged, and
                    decide what changes. Your job is to train and report back.
                  </p>

                  <dl className="mt-7 divide-y divide-background/15 border-y border-background/15">
                    {COACHING.map((c) => (
                      <div
                        key={c.title}
                        className="grid gap-0.5 py-3 sm:grid-cols-[170px_1fr] sm:gap-5"
                      >
                        <dt className="text-[15px] font-semibold">{c.title}</dt>
                        <dd className="text-[15px] leading-relaxed text-background/70">{c.body}</dd>
                      </div>
                    ))}
                  </dl>

                  <div className="mt-7 flex flex-col items-stretch gap-4 sm:flex-row sm:items-center" data-inline-cta>
                    <WithPackages
                      packages={packages}
                      fallback={
                        <Link
                          to={COACHING_APPLY_TO}
                          onClick={() => trackSite("cta_coaching", "coaching")}
                          className="inline-flex h-[54px] items-center justify-center rounded-2xl bg-background px-8 text-[17px] font-semibold text-foreground transition active:scale-[0.985] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          {COACHING_CTA}
                        </Link>
                      }
                    >
                      {(list) =>
                        paidPackages(listedPackages(list)).length ? (
                          <a
                            href="#pricing"
                            onClick={() => trackSite("cta_coaching", "see_packages")}
                            className="inline-flex h-[54px] items-center justify-center rounded-2xl bg-background px-8 text-[17px] font-semibold text-foreground transition active:scale-[0.985] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            See the packages
                          </a>
                        ) : (
                          <Link
                            to={COACHING_APPLY_TO}
                            onClick={() => trackSite("cta_coaching", "coaching")}
                            className="inline-flex h-[54px] items-center justify-center rounded-2xl bg-background px-8 text-[17px] font-semibold text-foreground transition active:scale-[0.985] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            {COACHING_CTA}
                          </Link>
                        )
                      }
                    </WithPackages>
                    <Link
                      to={COACHING_TO}
                      className="text-center text-[15px] font-medium text-background/80 underline-offset-4 hover:text-background hover:underline"
                    >
                      How coaching works
                    </Link>
                  </div>
                </div>

                {/* Coaching, on the screens it happens on: the check-in and the plan I write */}
                <div className="mx-auto w-full max-w-[250px] lg:max-w-[340px]">
                  <div className="relative pb-[18%]">
                    <div className="w-[76%]">
                      <PhoneShot
                        src={shotChat}
                        sizes="(min-width: 1024px) 260px, 190px"
                        alt="A weekly check-in in the JF Effect app and the coach's reply: calories stay the same, the squat moves up to 295, and a request for a video of the first set"
                        className="ring-white/15"
                      />
                    </div>
                    <div className="absolute bottom-0 right-0 w-[52%] rotate-[4deg]">
                      <PhoneShot
                        src={shotPlan}
                        sizes="(min-width: 1024px) 180px, 130px"
                        alt="A coach-written meal plan: training and rest days, five meals with each meal's foods and macros"
                        className="ring-white/15"
                      />
                    </div>
                  </div>
                  <p className="mt-5 text-center text-[13px] leading-snug text-background/60 lg:text-left">
                    A week of coaching: the check-in, my reply, and the plan I write.
                  </p>
                </div>
              </div>
            </div>
          </section>
        </Reveal>

        {/* Proof, right where the question "will it work for me?" comes up */}
        <Reveal>
          <Block className="!pb-6 !pt-8 md:!pt-12" id="results">
            <Heading eyebrow="Coaching clients" title="Some of the people I've coached." sub="Fat loss, muscle and strength." />
            <Rail label="Coaching client results">
              {TRANSFORMATION_PHOTOS.slice(0, 8).map((photo, i) => (
                <div
                  key={i}
                  className="w-[58vw] max-w-[240px] shrink-0 snap-start overflow-hidden rounded-2xl bg-muted ring-1 ring-border/70"
                >
                  <img
                    {...hostedImageProps(photo.url, { sizes: "(min-width: 414px) 240px, 58vw", fallback: 480 })}
                    alt="A coaching client's before and after"
                    loading="lazy"
                    decoding="async"
                    width={400}
                    height={400}
                    className="aspect-square w-full scale-[1.18] object-cover object-top"
                  />
                </div>
              ))}
            </Rail>
            <div className="-mx-5 mt-5 flex snap-x snap-mandatory gap-3 overflow-x-auto scroll-px-5 px-5 pb-3 [-webkit-overflow-scrolling:touch] [scrollbar-width:none] md:mx-0 md:grid md:grid-cols-3 md:gap-4 md:overflow-visible md:px-0 md:pb-0 [&::-webkit-scrollbar]:hidden">
              {CLIENT_QUOTES.map((c) => (
                <Surface
                  key={c.name}
                  className="flex w-[80vw] max-w-[330px] shrink-0 snap-start flex-col p-5 md:w-auto md:max-w-none"
                >
                  <Quote className="h-5 w-5 text-muted-foreground" aria-hidden />
                  <p className="mt-3 flex-1 text-[15px] leading-relaxed">“{sentenceStart(c.quote)}”</p>
                  <div className="mt-4 border-t border-border/70 pt-3">
                    <div className="text-[15px] font-semibold">{c.name}</div>
                    <div className="text-[13px] text-muted-foreground">
                      {c.result} · {c.role}
                    </div>
                  </div>
                </Surface>
              ))}
            </div>
            <p className="mt-3 text-center text-[12px] leading-relaxed text-muted-foreground">
              Coaching clients. Results depend on where you start and the work you put in.
            </p>
          </Block>
        </Reveal>

        {/* Every way in, side by side: the free app and each coaching package,
            read from the packages on the site, never typed here. The hero's
            "See plans and prices" and the nav's Pricing land here. */}
        <div ref={pricingRef} id="pricing" className="scroll-mt-20" data-landing-pricing data-nav-section="pricing">
          <WithPackages packages={packages}>
            {(list) =>
              paidPackages(listedPackages(list)).length ? (
                <Reveal>
                  <Block className="!pt-6 xl:max-w-6xl">
                    <Heading eyebrow={PRICING.eyebrow} title={PRICING.title} sub={PRICING.sub} />
                    <CompactCoachingReveal packages={list} />
                    <div data-inline-cta>
                      <CoachingPackagesGrid packages={list} from="home" calls={false} free chooser />
                    </div>
                    <p className="mx-auto mt-8 max-w-md text-center text-[13px] leading-relaxed text-muted-foreground">
                      {PRICING.note}{" "}
                      <Link to={COACHING_TO} className="font-medium text-foreground underline-offset-4 hover:underline">
                        {PRICING.more}
                      </Link>
                    </p>
                  </Block>
                </Reveal>
              ) : null
            }
          </WithPackages>
        </div>
      </div>

      {/* Questions */}
      <Reveal>
        <Block narrow tint className="!py-12 md:!py-16">
          <Heading title="Questions" />
          <Group>
            <Accordion type="single" collapsible>
              {FAQ.map((it, i) => (
                <AccordionItem
                  key={it.q}
                  value={`faq-${i}`}
                  className="border-0 px-5 [&:not(:last-child)]:border-b [&:not(:last-child)]:border-border/70"
                >
                  <AccordionTrigger className="py-4 text-left text-[17px] font-medium hover:no-underline">
                    {it.q}
                  </AccordionTrigger>
                  <AccordionContent className="text-[15px] leading-relaxed text-muted-foreground">
                    {it.q === COST_QUESTION ? (
                      <WithPackages packages={packages} fallback={it.a}>
                        {(list) => costAnswer(list) ?? it.a}
                      </WithPackages>
                    ) : (
                      it.a
                    )}
                  </AccordionContent>
                </AccordionItem>
              ))}
            </Accordion>
          </Group>
        </Block>
      </Reveal>

      {/* One closing ask: whichever way you've decided */}
      <Reveal>
        <Block narrow className="!py-12 md:!py-16" id="start">
          <div className="text-center" data-landing-close>
            <h2 className="text-balance text-[30px] font-semibold leading-[1.1] tracking-[-0.025em] md:text-[40px]">
              Ready when you are.
            </h2>
            <p className="mx-auto mt-3 max-w-md text-[17px] leading-relaxed text-muted-foreground">
              Start free with the app, or apply for coaching. Applying takes about a minute and I read every one.
            </p>
            <div className="mt-7 flex flex-col items-stretch justify-center gap-3 sm:flex-row" data-inline-cta>
              <PrimaryCta to={JOIN_TO} className="sm:min-w-[210px]" onClick={() => trackSite("cta_free", "closing")}>
                {JOIN_CTA}
              </PrimaryCta>
              <Link
                to={COACHING_APPLY_TO}
                search={{ from: "closing" } as never}
                onClick={() => trackSite("cta_coaching", "closing")}
                className={SECONDARY_CLASS}
              >
                {COACHING_CTA}
              </Link>
            </div>
            <p className="mt-6 text-[14px] text-muted-foreground">
              Already a member?{" "}
              <Link to="/auth" className="font-medium text-foreground underline-offset-4 hover:underline">
                Sign in
              </Link>
            </p>
          </div>
        </Block>
      </Reveal>

      <div className="pb-24 md:pb-0" />
      <StickyMobileCta label={JOIN_CTA} href={JOIN_TO} zones={HOME_CTA_ZONES} hideWhenInline />
    </SalesPageShell>
  );
}

/** For the tests: what the page promises, kept with the page. */
export const LANDING_COPY = { HERO, FREE, COACHING, FAQ, PROOF, CHAPTERS, OWN, REVEAL, PRICING, MEET } as const;
