import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { RECOVERY_COLORS, RECOVERY_STATES, WORKLOAD_LEVELS } from "@/lib/analytics/body-palette";
import { MARK_COLORS, pulseMarkFor, marksAt, type BodyMark } from "@/lib/body3d/paint";
import { atlasView } from "@/lib/pain/anatomy/atlas";
const read=(p:string)=>readFileSync(p,"utf8");
describe("injury detail and heatmap precision",()=>{
  it("keeps reported symptoms visually distinct from the red heatmap",()=>{
    for(const theme of ["light","dark"] as const){
      const colors=RECOVERY_STATES.map(s=>RECOVERY_COLORS[theme][s]);
      expect(new Set(colors).size).toBe(4);
      expect(colors).not.toContain(MARK_COLORS[theme].limit);
      expect(WORKLOAD_LEVELS[theme]).not.toContain(MARK_COLORS[theme].limit);
    }
  });
  it("uses shared colors and opens the same detail for card and anatomical selection",()=>{
    const map=read("src/components/analytics/muscle-map.tsx");
    expect(map).toContain("RECOVERY_COLORS[dark?");
    expect(map).toContain("onMarkPick={symptomMode?");
    expect(map).toContain("preferMuscles={recovering&&!symptomMode}");
    expect(map).toContain("if(preferMuscles&&muscle)return onPick(muscle)");
    expect(map).toContain('pointerEvents="none"');
    expect(map).toContain("marksAt(k,x,y,marks,18)");
    expect(map).toContain("openReport([r])");
    expect(map).toContain("<InjuryDetail");
    expect(map).toContain("<InjuryArchive");
  });
  it("only animates a selected atlas twice and respects reduced motion",()=>{
    const detail=read("src/components/analytics/injury-detail.tsx");
    expect(detail).toContain("prefers-reduced-motion:no-preference");
    expect(detail).toContain("ease-out 2");
    expect(detail).not.toContain("infinite");
    expect(detail).toContain("[data-injury-atlas] [data-injury-ripple]");
  });
  it("selects one drawable reported pain area, never soreness or an unlocated symptom",()=>{
    const front={region:"quad",site:null,side:"R",tone:"limit"} as const;
    const back={region:"hamstring",site:null,side:"L",tone:"limit"} as const;
    const soreness={region:"quad",site:null,side:"L",tone:"reported"} as const;
    const unknown={region:"general",site:null,side:null,tone:"limit"} as const;
    expect(pulseMarkFor([soreness,unknown,front,back],"front")).toEqual(front);
    expect(pulseMarkFor([soreness,unknown])).toBeNull();
    expect(pulseMarkFor([back],"back")).toEqual(back);
  });
  it("animates the actual 3D body and 2D fallback; pauses while a sheet is open or offscreen",()=>{
    const map=read("src/components/analytics/muscle-map.tsx");
    const renderer=read("src/lib/body3d/renderer.ts");
    expect(map).toContain("pulsePaused={detailOpen}");
    expect(map).toContain("r.setPulseMasks");
    expect(map).toContain("r.setPulse(Math.pow");
    expect(map).toContain("IntersectionObserver");
    expect(map).toContain("document.hidden");
    expect(map).toContain("window.setTimeout(run,emphasizeMarks?2400:7600)");
    expect(map).toContain("emphasizeMarks={symptomMode}");
    expect(map).toContain("data-pulse-mark");
    expect(renderer).toContain("uPulseFront");
    expect(renderer).toContain("uPulseSideSign");
    expect(renderer).toContain("mask * uPulse");
  });
  it("expands only reported touch targets and prefers exact anatomical hits",()=>{
    const p=atlasView("front","R").parts.find(p=>p.region==="head"&&p.site&&!p.deep);
    if(!p||!p.region)throw new Error("Missing head atlas");
    const mark:BodyMark={region:p.region,site:p.site,side:p.side==="L"||p.side==="R"?p.side:null,tone:"general"};
    const point=p.poly[0];
    expect(marksAt("front",point[0],point[1],[mark],18)).toContain(mark);
    expect(marksAt("front",-100,-100,[mark],18)).toEqual([]);
    expect(marksAt("front",point[0],point[1],[],18)).toEqual([]);
  });
  it("retains original notes and uses append-only scoped writes",()=>{
    const detail=read("src/components/analytics/injury-detail.tsx");
    expect(detail).toContain('from("pain_report_updates").insert');
    expect(detail).not.toContain('from("pain_reports").update');
    expect(detail).toContain("original.note");
    const sql=read("supabase/migrations/20271205140000_pain_report_updates.sql");
    expect(sql).toContain("ENABLE ROW LEVEL SECURITY");
    expect(sql).toContain("GRANT SELECT, INSERT");
    expect(sql).toContain("NEW.created_by := auth.uid()");
    expect(sql).toContain("NEW.created_at := now()");
    expect(sql).toContain("NEW.original_report :=");
    expect(sql).toContain("p.client_id = pain_report_updates.client_id");
    expect(sql).toContain("NEW.score IS DISTINCT FROM 0");
  });
});
