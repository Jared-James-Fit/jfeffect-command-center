import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  COACHING_APPLY_TO,
  COACHING_CTA,
  COACHING_TO,
  JOIN_CTA,
  JOIN_TO,
  LANDING_COPY,
  proofTiles,
} from "@/components/landing/landing-page";

const read = (path: string) => readFileSync(path, "utf8");
/** What a visitor reads: the file without its comments. */
const visibleOf = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const page = read("src/components/landing/landing-page.tsx");
const visible = visibleOf(page);

/** Every public marketing page a visitor can read. */
const PUBLIC_PAGES = [
  "src/components/landing/landing-page.tsx",
  "src/components/landing/price-reveal.tsx",
  "src/lib/coaching-packages/trainer-cost.ts",
  "src/lib/coaching-packages/online-coaching-cost.ts",
  "src/components/landing/cost-anchors.tsx",
  "src/components/join/activate-page.tsx",
  "src/components/member/membership-pending-gate.tsx",
  "src/lib/free-signup.ts",
  "src/lib/membership-apply.ts",
  "src/routes/challenges.index.tsx",
  "src/routes/coaching.index.tsx",
  "src/routes/about.tsx",
  "src/routes/coaching.apply.tsx",
  "src/components/join/membership-application.tsx",
  "src/components/sales/public-header.tsx",
  "src/components/sales/public-menu.tsx",
  "src/lib/public-nav.ts",
];

describe("the landing page sells the free app first and online coaching as its own offer", () => {
  it("leads with the promise, the product and both ways in: Get the free app, then Explore coaching", () => {
    const hero = visible.slice(
      visible.indexOf("data-landing-hero"),
      visible.indexOf("<ProofStrip"),
    );
    expect(LANDING_COPY.HERO.title).toBe("Train like you have a coach.");
    expect(hero).toContain("{COACH_NAME} · Team Canada powerlifter");
    expect(LANDING_COPY.HERO.body).toContain("It's the same app my coaching clients train in.");
    expect(hero.indexOf("<PrimaryCta to={JOIN_TO}")).toBeGreaterThan(-1);
    expect(hero.indexOf('<SecondaryCta href="#coaching"')).toBeGreaterThan(
      hero.indexOf("<PrimaryCta to={JOIN_TO}"),
    );
    expect(hero).toContain("{EXPLORE_CTA}");
    // the hero's product shot is the app itself
    expect(hero).toContain("<HeroDevices />");
  });

  it("shows who's behind it, then the app, then that it's free, then coaching, proof and prices (Dec 2 2026)", () => {
    // trust first, value next, the free price as a band, then coaching, proof, prices, one closing ask
    const order = ["data-landing-hero", "<MeetJared />", "data-landing-app", "<CostAnchorLine", "<FreeBand />", "data-landing-coaching", 'id="results"', 'id="pricing"', "data-landing-close"];
    const at = order.map((m) => visible.indexOf(m));
    expect(at.every((i) => i > -1)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(LANDING_COPY.CHAPTERS.map((c) => c.eyebrow)).toEqual(["Programs", "Logging", "Progress", "Nutrition"]);
    // restore the compact price story, not the full-screen stages
    expect(visible).not.toContain("<CostAnchorsSection");
    expect(visible).not.toContain("<PriceRevealSection");
    expect(visible).toContain("<CompactCoachingReveal packages={list} />");
    expect(visible).toContain("<CostAnchorLine");
    expect(LANDING_COPY.REVEAL.title).toBe("The JF Effect app is free.");
    // free never reads as free coaching
    expect(LANDING_COPY.REVEAL.without).toMatch(/^Not in it: a coach\./);
    // the anchor is true: it's the app coaching clients use, never a "worth" or crossed-out price
    expect(LANDING_COPY.REVEAL.body).toContain("It's the same app my coaching clients train in.");
    expect(visible).not.toMatch(/worth \$|value of \$|<s>|line-through|regularly \$/i);
  });

  it("keeps the app on screen all the way down: a screen in every part of the page", () => {
    for (const shot of ["shotHome", "shotFocus", "shotWeek", "shotLog", "shotInsights", "shotBuild", "shotChat", "shotPlan"]) {
      expect(page, shot).toMatch(new RegExp(`src(=\\{|: )${shot}\\b`));
    }
    // no screen twice on the page
    for (const shot of ["shotHome", "shotFocus", "shotWeek", "shotLog", "shotInsights"]) {
      const imported = page.match(new RegExp(`import ${shot} from`, "g"))?.length ?? 0;
      expect(imported, shot).toBe(1);
    }
    expect(page.match(/src=\{shotLog\}|src: shotLog/g)?.length).toBe(1);
    expect(page).toContain('preview: "nutrition"');
    expect(page).toContain('preview: "league"');
    expect(page).toContain("<MacroTargetsChart");
    expect(page).toContain("Example data");
    expect(page).not.toContain("app-food.webp");
    expect(read("src/components/sales/coaching-hero.tsx")).toContain("aspect-[390/555]");
  });

  it("never sells the whole thing as free, and never prices coaching in a table", () => {
    expect(visible).not.toContain("Free to join · No card");
    expect(visible).not.toMatch(/\["\$0"/);
    // coaching is its own section, not a "Paid" column beside the free one
    expect(visible).not.toMatch(/>Paid</);
    expect(visible).not.toContain("data-landing-plan");
    expect(visible).toContain("data-landing-coaching");
  });

  it("says what the coach does, and its price comes from the published packages (Nov 22 2026)", () => {
    const titles = LANDING_COPY.COACHING.map((c) => c.title);
    expect(titles).toEqual([
      "Your program",
      "Weekly check-ins",
      "Nutrition",
      "Technique and questions",
      "Meet prep",
    ]);
    expect(visible).toContain("I'll run your training.");
    expect(visible).toContain("The app gives you the tools.");
    // the price is the coaching packages' (coaching_packages, edited in Sales → Coaching packages), never typed here
    expect(visible).toContain("Applying doesn't charge you.");
    expect(visible).toContain('<CoachingPackagesGrid packages={list} from="home" calls={false} free chooser />');
    expect(visible).not.toMatch(/\$[0-9]{2,3}\b/);
    // replies are what the app's own coach chat promises, never "unlimited"
    expect(LANDING_COPY.COACHING.map((c) => c.body).join(" ")).toContain(
      "I usually reply within a day.",
    );
    expect(visible).not.toMatch(/unlimited/i);
    expect(LANDING_COPY.FAQ.map((f) => f.q)).toEqual(
      expect.arrayContaining([
        "What's free?",
        "What does coaching cost?",
        "How does online coaching work?",
      ]),
    );
  });

  it("closes with one ask, both ways in, and the plans say the rest (Dec 2 2026)", () => {
    const close = visible.slice(visible.indexOf("data-landing-close"));
    expect(close).toContain("{JOIN_CTA}");
    expect(close).toContain("{COACHING_CTA}");
    expect(close).toContain('to="/auth"');
    // the plans are said once, by the packages: no second list repeating them
    expect(visible).not.toContain("DecisionList");
    expect(visible).not.toContain("Which one is you?");
    // no "Most Popular", only the package marked recommended
    expect(visible).not.toMatch(/most popular/i);
  });

  it("puts Jared's record on the front page, every line one the About page states (Dec 2 2026)", () => {
    const about = visibleOf(read("src/routes/about.tsx"));
    const m = LANDING_COPY.MEET;
    expect(m.body).toContain("2014");
    expect(m.body).toContain("2017");
    expect(m.body).toContain("2021");
    expect(visible).toContain("<TextLink to=\"/about\">");
    // each credential is on the About page
    expect(about).toContain("Top 50");
    expect(about).toContain("662.5 kg total");
    expect(about).toContain("9/9 attempts");
    expect(about).toContain("1st Place · Men's Physique");
    expect(about).toContain("GLPTI · DTS Level 1 · ISSA CPT");
    expect(about).toContain("6th Place · IPF World Championships");
    expect(about).toContain("Central Canadian Champion");
    expect(m.record.map((r) => r[1]).join(" ")).toMatch(/NAPF North American and Commonwealth/);
    expect(visible).not.toMatch(/IPF world champion|world champion|Olympi/i);
  });

  it("says what the app does: follow, build, upload, track, and bar speed (Nov 21 2026)", () => {
    expect(LANDING_COPY.HERO.body).toContain("Follow my programs, build your own, or upload a plan you already have.");
    // Dec 8 2026 (the coach's own redesign): one "Build your own" chapter covers building and importing,
    // and the second is the Crew & League preview
    expect(LANDING_COPY.OWN.map((o) => o.title)).toEqual(["Build your own", "Make every session count."]);
    expect(LANDING_COPY.OWN[0].body).toMatch(/Build or import your own program/);
    expect(visible).toContain("data-landing-own");
    // uploads say they're private and that you check it before it saves (never "read with AI": Nov 22 2026)
    const upload = LANDING_COPY.FAQ.find((f) => f.q === "Can I bring a program I already follow?")?.a;
    expect(upload).toMatch(/You check it before it's saved/);
    expect(upload).not.toMatch(/\bAI\b/);
    expect(LANDING_COPY.FAQ.find((f) => f.q === "Can I bring a program I already follow?")?.a).toMatch(/private to you/);
    // bar speed for everyone is typed from a tracker; read from video only in coaching
    expect(LANDING_COPY.FREE.map((f) => f.text)).toContain("Bar speed on any set, if you train with a velocity tracker");
    expect(LANDING_COPY.COACHING.find((c) => c.title === "Technique and questions")?.body).toMatch(/bar path and speed/);
    expect(LANDING_COPY.FAQ.find((f) => f.q === "Can I bring a program I already follow?")?.a).toMatch(/permission/);
    // set videos are coaching's (lift_review), never listed as free
    expect(LANDING_COPY.FREE.map((f) => f.text).join(" ")).not.toMatch(/film/i);
  });

  it("asks for the coaching application while coaching is on screen", () => {
    expect(visible).toContain('data-cta-zone="coaching"');
    expect(visible).toContain("zones={HOME_CTA_ZONES} hideWhenInline");
    expect(visible).toContain("ctaZones={HOME_CTA_ZONES}");
  });

  it("each way in goes where it says, and is counted anonymously", () => {
    expect(JOIN_TO).toBe("/join");
    expect(COACHING_APPLY_TO).toBe("/coaching/apply");
    expect(COACHING_TO).toBe("/coaching");
    expect(JOIN_CTA).toBe("Get the free app");
    expect(COACHING_CTA).toBe("Apply for coaching");
    expect(page).toContain('trackSite("cta_free", "hero")');
    expect(page).toContain('trackSite("cta_coaching", "hero")');
    expect(page).toContain('trackSite("pricing_view", "home")');
  });

  it("claims only what's checked (Nov 20 2026)", () => {
    // the program count is the members' library's own (public_program_count()), never typed, so it never goes stale
    expect(LANDING_COPY.PROOF.map((p) => p[0])).toEqual(["8", "2×", "100+"]);
    expect(proofTiles(15).map((p) => p[0])).toEqual(["8", "2×", "100+", "15"]);
    expect(proofTiles(16)[3]).toEqual(["16", "Programs in the app", "Strength, muscle, running, home"]);
    // can't read it: another true number, never a guess (1,969 of 2,050 exercises have a video)
    expect(proofTiles(null)[3][0]).toBe("2,000+");
    expect(proofTiles(0)[3][0]).toBe("2,000+");
    expect(visible).not.toMatch(/my \d+ programs|\b(Four|Three|Fifteen) of my programs|"15"/);
    expect(read("src/routes/index.tsx")).toContain("programs: getPublicProgramCount()");
    const sql = read("supabase/migrations/20270519100000_public_program_count.sql");
    expect(sql).toContain("WHERE status = 'Published' AND membership_status = 'live'");
    expect(sql).toContain("GRANT EXECUTE ON FUNCTION public.public_program_count() TO anon, authenticated, service_role;");
    expect(LANDING_COPY.FREE[0].text).toBe("2,000+ exercises, almost all with a how-to video");
    expect(LANDING_COPY.FAQ.find((f) => f.q.startsWith("I'm new"))?.a).toContain(
      "Some of my programs are written for beginners",
    );
  });
});

describe("the public site reads like Jared wrote it", () => {
  const words = PUBLIC_PAGES.map((p) => visibleOf(read(p))).join(" ");

  it("has none of the lines Jared called out, or the usual fitness-marketing words", () => {
    for (const line of [
      /Real programs/i,
      /Structure beats motivation/i,
      /crew that notices/i,
      /the paid part/i,
      /actually prep/i,
      /Real results/i,
      /Real coaching/i,
      /Visible proof/i,
      /your result could be next/i,
      /Spots are limited/i,
      // Jared: "remove real from your vocabulary"
      /\breal(ly)?\b/i,
      /\bactually\b/i,
      /\bunlock/i,
      /\belevate/i,
      /\bjourney/i,
      /transform your/i,
      /game.?changer/i,
      /take your .* to the next level/i,
      /level up/i,
      /seamless/i,
      /empower/i,
    ]) {
      expect(words).not.toMatch(line);
    }
  });

  it("is in Jared's own voice: he talks about himself as I, never as Jared in the third person", () => {
    for (const third of [/Jared reads/, /Jared can/, /Jared know/, /reach you, Jared/, /Message Jared/, /with Jared\?/, /He reads/, /He might/]) {
      expect(words).not.toMatch(third);
    }
    expect(visibleOf(read("src/routes/about.tsx"))).toContain("Hey, I'm Jared.");
  });

  it("uses no dashes in what a visitor reads on the landing page", () => {
    expect(visible).not.toContain("—");
  });
});

describe("coaching is marketed online only", () => {
  it("names no town, gym or in-person training on any public page", () => {
    for (const p of [...PUBLIC_PAGES, "src/routes/__root.tsx", "src/routes/index.tsx"]) {
      const text = visibleOf(read(p));
      expect(text, p).not.toMatch(/Selkirk|Iron Image|in[- ]person|personal-trainer-selkirk/i);
    }
  });

  it("the old in-person pages send people to online coaching", () => {
    expect(read("src/routes/personal-trainer-selkirk.tsx")).toContain('redirect({ to: "/coaching"');
    expect(read("src/routes/personal-trainer-selkirk.apply.tsx")).toContain(
      `redirect({ to: "/coaching/apply"`,
    );
    expect(read("src/routes/personal-trainer-selkirk.tsx")).toContain(
      `redirect({ to: "/coaching/apply"`,
    );
    expect(read("src/routes/selkirk.tsx")).toContain('redirect({ to: "/coaching"');
    expect(read("public/sitemap.xml")).not.toContain("selkirk");
  });

  it("the site's own description is an organization, not a local gym", () => {
    const root = read("src/routes/__root.tsx");
    expect(root).not.toMatch(/LocalBusiness|geo\.position|openingHoursSpecification/);
    expect(read("src/routes/coaching.index.tsx")).not.toMatch(/LocalBusiness|geo\.placename/);
  });
});

describe("the rest of the way in says it the same way", () => {
  it("the free application says online coaching is paid", () => {
    expect(read("src/components/join/membership-application.tsx")).toContain(
      "Online coaching is paid and optional. The app is free either way.",
    );
  });

  it("the coaching page points people who aren't ready at the free app, and only asks for the application", () => {
    const coaching = read("src/routes/coaching.index.tsx");
    expect(coaching).toContain('q: "Is there a free option?"');
    expect(visibleOf(coaching)).not.toContain('to="/join"');
    expect(coaching).toContain("<StickyMobileCta label={CTA} href={APPLY_TO} hideWhenInline />");
  });

  it("the page's title and description name both", () => {
    const route = read("src/routes/index.tsx");
    expect(route).toContain('label: "Free Training App"');
    expect(route).toContain("Apply for paid 1:1 online coaching with Team Canada powerlifter Jared McIntyre.");
  });
});

describe("landing hero product entrance", () => {
  const css = read("src/components/landing/landing-hero-motion.css");
  it("uses separate entrance stages for copy, actions and the actual two phone screens", () => {
    expect(page).toContain('import "./landing-hero-motion.css"');
    for (const part of ["eyebrow", "headline", "body", "actions", "details", "back-phone", "front-phone"]) {
      expect(page).toContain(`data-hero-motion="${part}"`);
      expect(css).toContain(`[data-landing-hero] [data-hero-motion="${part}"]`);
    }
    const hero = visible.slice(visible.indexOf("data-landing-hero"), visible.indexOf("<ProofStrip"));
    expect(hero).not.toContain("jf-auth-rise");
    expect(hero).toContain("<HeroDevices />");
    expect(hero).toContain('href="#pricing"');
    expect(hero).toContain("data-inline-cta");
  });
  it("keeps the opening accessible, visible and lightweight with no loop or JS gate", () => {
    expect(css).toContain("@media (prefers-reduced-motion: no-preference)");
    expect(css).toContain(":focus-within");
    expect(css).not.toMatch(/opacity:\s*0\s*[;}]/);
    expect(css).not.toMatch(/\binfinite\b|animation-iteration-count|will-change|backdrop-filter|visibility:\s*hidden/);
    expect(css).toContain("backwards");
    expect(page).toContain("min-[380px]:ml-auto");
    expect(page).toContain("min-[380px]:block");
    expect(page).toContain("aria-hidden className=\"pointer-events-none absolute inset-0 -z-10\" data-hero-glow");
    expect(page).toContain("src={shotFocus}");
    expect(page).toContain("priority");
  });
});
