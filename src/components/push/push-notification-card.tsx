import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Bell, BellOff, Smartphone, Share, Plus, CheckCircle2, AlertCircle, Loader2, Volume2, VolumeX, Moon, Vibrate } from "lucide-react";
import {
  appSoundVolume,
  appSoundsEnabled,
  setAppSoundVolume,
  setAppSoundsEnabled,
  subscribeAppSoundVolume,
  subscribeAppSounds,
} from "@/lib/app-sounds";
import { crewTrackRotation, setCrewTrackRotation } from "@/lib/crew-workout-track";
import { hapticRoute, hapticsEnabled, setHapticsEnabled, subscribeHaptics, type HapticRoute } from "@/platform/haptics";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Slider } from "@/components/ui/slider";
import { Separator } from "@/components/ui/separator";
import { toast } from "sonner";
import {
  detectPushSupport,
  currentPermission,
  enablePushOnThisDevice,
  disablePushOnThisDevice,
  hasPushSubscriptionLocally,
  isIos,
  isStandalonePwa,
} from "@/lib/push/push-client";
import {
  getNotificationPreferences,
  updateNotificationPreferences,
  sendTestPushNotification,
  listMyPushDevices,
} from "@/lib/push/push.functions";

type Prefs = {
  master_enabled: boolean;
  messages: boolean;
  check_ins: boolean;
  lift_reviews: boolean;
  workouts: boolean;
  billing: boolean;
  coaching_apps: boolean;
  wins: boolean;
  reminders: boolean;
  community: boolean;
  quiet_hours_enabled: boolean;
  quiet_start: number;
  quiet_end: number;
  timezone: string | null;
  /** Call and session reminders (session-reminders.ts): missing = on. */
  session_reminders: { day?: boolean; hour?: boolean; soon?: boolean } | null;
};

type BoolPref = { [K in keyof Prefs]: Prefs[K] extends boolean ? K : never }[keyof Prefs];

const SESSION_REMINDERS: Array<{ key: "day" | "hour" | "soon"; label: string; help: string }> = [
  { key: "day", label: "A day before", help: "Calls and sessions tomorrow (coaches: one summary at 6pm)" },
  { key: "hour", label: "An hour before", help: "Calls and training sessions" },
  { key: "soon", label: "Just before", help: "10 minutes before a call, with Join (coaches: 15 before a session)" },
];

const CATEGORY_LABELS: Array<{ key: BoolPref; label: string; help: string }> = [
  { key: "messages", label: "Messages", help: "New coach or client messages" },
  { key: "check_ins", label: "Check-Ins & Forms", help: "Check-in / nutrition requests, submissions, reviews and new plans" },
  { key: "lift_reviews", label: "Lift Reviews", help: "New videos and coach feedback" },
  { key: "workouts", label: "Workouts", help: "Assigned workouts and program updates" },
  { key: "wins", label: "Wins & Milestones", help: "Your monthly recap and big moments" },
  { key: "community", label: "Crew Activity", help: "Reactions, comments and replies on your posts" },
  { key: "reminders", label: "Daily Reminder", help: "One morning nudge max — only if something's due" },
  { key: "billing", label: "Billing", help: "Failed payments and subscription alerts" },
  { key: "coaching_apps", label: "Coaching Applications", help: "Admin only — new applications" },
];

/**
 * Settings: in-app sounds toggle + push notification controls. `bare` (the
 * client's Account section) drops the cards for plain blocks split by a
 * hairline; without it (the staff Account page) it's two cards as before.
 */
export function PushNotificationCard({ showCoachingApps = false, bare = false }: { showCoachingApps?: boolean; bare?: boolean }) {
  if (bare) {
    return (
      <div className="divide-y divide-border [&>*]:py-4 [&>*:first-child]:pt-0 [&>*:last-child]:pb-0">
        <AppSoundsCard bare />
        <PushNotificationControls showCoachingApps={showCoachingApps} bare />
      </div>
    );
  }
  return (
    <>
      <AppSoundsCard />
      <PushNotificationControls showCoachingApps={showCoachingApps} />
    </>
  );
}

/** A card, or in `bare` mode the same content as a plain block. */
function Panel({ bare, className, children }: { bare?: boolean; className?: string; children: React.ReactNode }) {
  if (bare) return <div className={className}>{children}</div>;
  return <Card className={"border-border bg-card p-5" + (className ? ` ${className}` : "")}>{children}</Card>;
}

/**
 * Sounds & haptics: two switches and the sounds' volume, each this device's
 * own and kept across sessions (feedback.ts decides what each moment gets).
 * The volume moves while it's dragged and plays a set's pop at the new level
 * when it's let go. The haptics row shows only where the phone can give a
 * tap at all, and says what an iPhone's web view allows.
 */
function AppSoundsCard({ bare = false }: { bare?: boolean }) {
  const [on, setOn] = useState(true);
  const [volume, setVolume] = useState(80);
  const [rotateTracks, setRotateTracks] = useState(false);
  const [haptics, setHaptics] = useState(true);
  const [route, setRoute] = useState<HapticRoute>("none");
  useEffect(() => {
    setOn(appSoundsEnabled());
    setVolume(Math.round(appSoundVolume() * 100));
    setRotateTracks(crewTrackRotation());
    setHaptics(hapticsEnabled());
    setRoute(hapticRoute());
    const a = subscribeAppSounds(setOn);
    const b = subscribeHaptics(setHaptics);
    const c = subscribeAppSoundVolume((v) => setVolume(Math.round(v * 100)));
    return () => {
      a();
      b();
      c();
    };
  }, []);
  return (
    <Panel bare={bare}>
      <div className="space-y-4" data-sounds-haptics>
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <Header icon={on ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />} title="Sounds" />
            <p className="mt-1 text-xs text-muted-foreground">
              Soft sounds for sets, PRs, rest, uploads and messages while the app is open. Plays over your music and follows your phone's silent switch.
            </p>
          </div>
          <Switch checked={on} onCheckedChange={(v) => setAppSoundsEnabled(v)} aria-label="Sounds" data-sounds-switch />
        </div>
        {on && (
          <div className="flex items-center gap-3" data-sounds-volume>
            <VolumeX className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
            <Slider
              tone="neutral"
              min={0}
              max={100}
              step={5}
              value={[volume]}
              onValueChange={([v]) => {
                setVolume(v);
                setAppSoundVolume(v / 100);
              }}
              onValueCommit={([v]) => setAppSoundVolume(v / 100, { preview: true })}
              aria-label="Sound volume"
              data-gesture="x"
            />
            <Volume2 className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
          </div>
        )}
        {on && (
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-sm font-medium">Rotate Crew workout music</div>
              <p className="mt-1 text-xs text-muted-foreground">Mix Main Event with nine companion tracks across posts.</p>
            </div>
            <Switch checked={rotateTracks} onCheckedChange={(value) => {
              setCrewTrackRotation(value);
              setRotateTracks(value);
            }} aria-label="Rotate Crew workout music" />
          </div>
        )}
        {route !== "none" && (
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <Header icon={<Vibrate className="h-4 w-4" />} title="Haptics" />
              <p className="mt-1 text-xs text-muted-foreground">
                {route === "ios"
                  ? "A light tap when you like, follow, save, log a set or flip a switch. On iPhone, the web allows a tap only right as you touch."
                  : "A light tap when you like, follow or log a set, a stronger one for PRs and finished workouts."}
              </p>
            </div>
            <Switch checked={haptics} onCheckedChange={(v) => setHapticsEnabled(v)} aria-label="Haptics" data-haptics-switch />
          </div>
        )}
      </div>
    </Panel>
  );
}

function PushNotificationControls({ showCoachingApps = false, bare = false }: { showCoachingApps?: boolean; bare?: boolean }) {
  const qc = useQueryClient();
  const getPrefs = useServerFn(getNotificationPreferences);
  const updatePrefs = useServerFn(updateNotificationPreferences);
  const sendTest = useServerFn(sendTestPushNotification);
  const listDevices = useServerFn(listMyPushDevices);

  const [support] = useState(() => (typeof window === "undefined" ? null : detectPushSupport()));
  const [permission, setPermission] = useState<NotificationPermission | "unsupported">("default");
  const [hasLocalSub, setHasLocalSub] = useState(false);
  const [busy, setBusy] = useState<null | "enable" | "disable" | "test">(null);

  useEffect(() => {
    setPermission(currentPermission());
    hasPushSubscriptionLocally().then(setHasLocalSub);
  }, []);

  const prefsQ = useQuery({
    queryKey: ["push", "prefs"],
    queryFn: () => getPrefs(),
  });
  const devicesQ = useQuery({
    queryKey: ["push", "devices"],
    queryFn: () => listDevices(),
    enabled: hasLocalSub || (permission === "granted"),
  });

  const prefs: Prefs = useMemo(() => {
    const saved = prefsQ.data ?? null;
    // stored as jsonb: only an object of its three switches counts, anything else reads as all on
    const sr = saved?.session_reminders;
    const session_reminders = sr && typeof sr === "object" && !Array.isArray(sr) ? (sr as Prefs["session_reminders"]) : null;
    return {
      master_enabled: true, messages: true, check_ins: true, lift_reviews: true,
      workouts: true, billing: true, coaching_apps: true, wins: true, reminders: true, community: true,
      quiet_hours_enabled: true, quiet_start: 22, quiet_end: 7, timezone: null,
      ...(saved ?? {}),
      session_reminders,
    };
  }, [prefsQ.data]);

  async function setPref<K extends keyof Prefs>(key: K, value: Prefs[K]) {
    await updatePrefs({ data: { [key]: value } as any });
    qc.setQueryData(["push", "prefs"], { ...prefs, [key]: value });
  }

  // Keep the server's time zone in sync with this device so quiet hours and
  // morning reminders land at the right local time.
  useEffect(() => {
    if (!prefsQ.data) return;
    let tz = "";
    try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { /* ignore */ }
    if (tz && (prefsQ.data as any).timezone !== tz) {
      void updatePrefs({ data: { timezone: tz } }).catch(() => {});
    }
  }, [prefsQ.data, updatePrefs]);

  async function onEnable() {
    setBusy("enable");
    try {
      const r = await enablePushOnThisDevice();
      if (!r.ok) {
        toast.error(humanReason(r.reason));
      } else {
        toast.success("Notifications enabled on this device");
        setPermission("granted");
        setHasLocalSub(true);
        qc.invalidateQueries({ queryKey: ["push", "devices"] });
      }
    } catch (e: any) { toast.error(e?.message ?? "Could not enable notifications"); }
    finally { setBusy(null); }
  }

  async function onDisable() {
    setBusy("disable");
    try {
      await disablePushOnThisDevice();
      toast.success("Notifications disabled on this device");
      setHasLocalSub(false);
      qc.invalidateQueries({ queryKey: ["push", "devices"] });
    } finally { setBusy(null); }
  }

  async function onTest() {
    setBusy("test");
    try {
      const r: any = await sendTest();
      if (r?.sent > 0) toast.success(`Test sent to ${r.sent} device${r.sent === 1 ? "" : "s"}`);
      else toast.error("No active devices to send a test to");
    } catch (e: any) { toast.error(e?.message ?? "Test failed"); }
    finally { setBusy(null); }
  }

  // --- Render branches ---------------------------------------------------

  // SSR / unsupported environment
  if (!support) return null;

  if (!support.supported && support.reason === "ios_requires_install") {
    return (
      <Panel bare={bare} className="space-y-3">
        <Header icon={<Smartphone className="h-4 w-4" />} title="Install JF Effect First" />
        <p className="text-sm text-muted-foreground">
          To receive notifications on iPhone or iPad, open this page in Safari, tap{" "}
          <span className="inline-flex items-center gap-1 align-middle"><Share className="h-3.5 w-3.5" /> Share</span>, then{" "}
          <span className="inline-flex items-center gap-1 align-middle"><Plus className="h-3.5 w-3.5" /> Add to Home Screen</span>.
          Open the installed app and come back here to enable notifications.
        </p>
      </Panel>
    );
  }

  if (!support.supported) {
    return (
      <Panel bare={bare} className="space-y-3">
        <Header icon={<BellOff className="h-4 w-4" />} title="Notifications Not Supported" />
        <p className="text-sm text-muted-foreground">
          This browser doesn't support web push notifications. Try Chrome, Edge, Safari (installed PWA), or Firefox on a recent device.
        </p>
      </Panel>
    );
  }

  if (permission === "denied") {
    return (
      <Panel bare={bare} className="space-y-3">
        <Header icon={<AlertCircle className="h-4 w-4" />} title="Notifications Blocked" />
        <p className="text-sm text-muted-foreground">
          You blocked notifications for this site. To turn them back on, open your browser's site settings
          for this page (the lock icon in the URL bar) and allow Notifications, then return here.
        </p>
      </Panel>
    );
  }

  const enabledHere = permission === "granted" && hasLocalSub;

  return (
    <Panel bare={bare} className="space-y-4">
      {!enabledHere ? (
        <>
          <Header icon={<Bell className="h-4 w-4" />} title="Turn On Notifications" />
          <p className="text-sm text-muted-foreground">
            Get workout updates, coach messages, check-in reminders, and billing alerts on your phone.
          </p>
          <Button onClick={onEnable} disabled={busy === "enable"} className="bg-primary font-semibold">
            {busy === "enable" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Bell className="mr-2 h-4 w-4" />}
            Enable Notifications
          </Button>
          {isIos() && isStandalonePwa() ? (
            <p className="text-xs text-muted-foreground">iOS will prompt for permission once — tap Allow.</p>
          ) : null}
        </>
      ) : (
        <>
          <div className="flex items-center justify-between gap-3">
            <Header icon={<CheckCircle2 className="h-4 w-4 text-emerald-400" />} title="Notifications Enabled" />
            <span className="text-xs text-muted-foreground">on this device</span>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={onTest} disabled={busy === "test"}>
              {busy === "test" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
              Test Notification
            </Button>
            <Button size="sm" variant="ghost" onClick={onDisable} disabled={busy === "disable"}>
              {busy === "disable" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <BellOff className="mr-1.5 h-3.5 w-3.5" />}
              Disable on this device
            </Button>
          </div>
          {devicesQ.data && devicesQ.data.length > 0 && (
            <div className="text-xs text-muted-foreground">
              {devicesQ.data.length} device{devicesQ.data.length === 1 ? "" : "s"} registered for this account.
            </div>
          )}
        </>
      )}

      <Separator />

      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <div className="font-medium text-sm">All Push Notifications</div>
            <div className="text-xs text-muted-foreground">Master switch — applies to every device.</div>
          </div>
          <Switch
            checked={!!prefs.master_enabled}
            onCheckedChange={(v) => setPref("master_enabled", v)}
          />
        </div>

        <div className="rounded-md border border-border divide-y">
          {CATEGORY_LABELS
            .filter((c) => c.key !== "coaching_apps" || showCoachingApps)
            .map((c) => (
              <div key={c.key} className="flex items-start justify-between gap-3 p-3">
                <div className="min-w-0">
                  <div className="text-sm font-medium">{c.label}</div>
                  <div className="text-xs text-muted-foreground">{c.help}</div>
                </div>
                <Switch
                  checked={!!prefs[c.key]}
                  onCheckedChange={(v) => setPref(c.key, v)}
                  disabled={!prefs.master_enabled}
                />
              </div>
            ))}
        </div>

        <div className="rounded-md border border-border p-3 space-y-2" data-session-reminders>
          <div className="text-sm font-medium">Call &amp; session reminders</div>
          {SESSION_REMINDERS.map((r) => (
            <div key={r.key} className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="text-sm">{r.label}</div>
                <div className="text-xs text-muted-foreground">{r.help}</div>
              </div>
              <Switch
                checked={prefs.session_reminders?.[r.key] !== false}
                onCheckedChange={(v) => setPref("session_reminders", { ...(prefs.session_reminders ?? {}), [r.key]: v })}
                disabled={!prefs.master_enabled}
              />
            </div>
          ))}
        </div>

        <div className="rounded-md border border-border p-3 space-y-2">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-sm font-medium"><Moon className="h-3.5 w-3.5 text-muted-foreground" /> Quiet Hours</div>
              <div className="text-xs text-muted-foreground">
                Non-urgent alerts wait until morning. Messages still arrive — silently.
              </div>
            </div>
            <Switch
              checked={!!prefs.quiet_hours_enabled}
              onCheckedChange={(v) => setPref("quiet_hours_enabled", v)}
              disabled={!prefs.master_enabled}
            />
          </div>
          {prefs.quiet_hours_enabled && prefs.master_enabled && (
            <div className="flex items-center gap-2 text-xs">
              <HourSelect value={prefs.quiet_start} onChange={(h) => setPref("quiet_start", h)} />
              <span className="text-muted-foreground">to</span>
              <HourSelect value={prefs.quiet_end} onChange={(h) => setPref("quiet_end", h)} />
            </div>
          )}
        </div>
      </div>
    </Panel>
  );
}

function hourLabel(h: number) {
  const suffix = h < 12 ? "am" : "pm";
  const n = h % 12 === 0 ? 12 : h % 12;
  return `${n}${suffix}`;
}

function HourSelect({ value, onChange }: { value: number; onChange: (h: number) => void }) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
      className="h-8 rounded-md border border-border bg-background px-2 text-xs"
    >
      {Array.from({ length: 24 }, (_, h) => (
        <option key={h} value={h}>{hourLabel(h)}</option>
      ))}
    </select>
  );
}

function Header({ icon, title }: { icon: React.ReactNode; title: string }) {
  return (
    <div className="flex items-center gap-2">
      <span className="text-muted-foreground">{icon}</span>
      <h3 className="text-sm font-semibold">{title}</h3>
    </div>
  );
}

function humanReason(reason?: string): string {
  switch (reason) {
    case "permission_denied": return "Notifications were blocked. Update site permissions and try again.";
    case "permission_default": return "Notification prompt dismissed — try again.";
    case "ios_requires_install": return "Install JF Effect to your Home Screen first.";
    case "no_sw": case "no_push": return "This browser doesn't support web push.";
    case "no_vapid_key": return "Push isn't configured on the server yet.";
    case "missing_keys": return "Browser returned an incomplete push subscription.";
    default: return "Could not enable notifications.";
  }
}