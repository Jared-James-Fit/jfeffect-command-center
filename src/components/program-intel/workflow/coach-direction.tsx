/**
 * Program Intelligence's first section: the coach tells Cleo what they want,
 * typed or spoken. The words are the next program's direction (the setup's
 * coach notes: the strategy follows each one and says how it used it), kept
 * on this device until a run uses them. Send starts the run that uses them
 * (direction-send.ts: the strategy, or a new one when what's waiting was written
 * before these words). A change to the program the athlete is on now goes to
 * Adjust program instead (previewed, applied only when the coach says so).
 */
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { ArrowUp, Loader2, SlidersHorizontal } from "lucide-react";
import { AutoGrowTextarea } from "@/components/ui/auto-grow-textarea";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { CleoAvatar } from "@/components/summer/cleo-avatar";
import { useCleoAccess } from "@/hooks/use-cleo-access";
import { useCoachVoice, VoiceButton, VoiceStatus } from "@/components/program-ai/coach-voice";
import type { GeneratorIntel } from "@/lib/program-intel/intelligence";
import type { DirectionSend } from "@/lib/program-intel/direction-send";
import { MAX_PROGRAM_DIRECTION_CHARS } from "@/lib/program-intel/direction-limits";

const draftKey = (clientId: string) => `jf-program-direction:${clientId}`;
export function readDirectionDraft(clientId: string): string {
  try {
    return window.localStorage.getItem(draftKey(clientId)) ?? "";
  } catch {
    return "";
  }
}
export function clearDirectionDraft(clientId: string) {
  try {
    window.localStorage.removeItem(draftKey(clientId));
  } catch {
    // nothing kept
  }
}

export function CoachDirectionCard({ intel, clientId, value, onChange, onAdjustCurrent, send, sending, onSend, primary, options }: {
  intel: GeneratorIntel;
  clientId: string;
  value: string;
  onChange: (v: string) => void;
  /** The program they're on now: change it with Adjust program. */
  onAdjustCurrent?: (text: string) => void;
  /** What Send does right now (direction-send.ts); null with an empty box. */
  send?: DirectionSend | null;
  sending?: boolean;
  onSend?: () => void;
  /** Initial build action, shared with the mobile dock. Visible even with empty notes. */
  primary?: { label: string; disabled: boolean; onClick: () => void };
  options?: React.ReactNode;
}) {
  const cleo = useCleoAccess();
  const valueRef = useRef(value);
  valueRef.current = value;
  const voice = useCoachVoice((words) => {
    const t = valueRef.current.trim();
    const next = t ? `${t}\n${words}` : words;
    if (next.length > MAX_PROGRAM_DIRECTION_CHARS) {
      toast.error("Instructions are too long to add this recording. Edit the existing notes first.");
      return;
    }
    onChange(next);
  }, "program_notes");
  // what's typed stays on this phone until the program is generated
  useEffect(() => {
    try {
      if (value.trim()) window.localStorage.setItem(draftKey(clientId), value);
      else window.localStorage.removeItem(draftKey(clientId));
    } catch {
      // a private window: the box still works
    }
  }, [value, clientId]);
  const canSend = !!send?.action && !!onSend && !sending && !voice.recording;
  const submit = () => {
    if (voice.recording || sending) return;
    if (primary) { if (!primary.disabled) primary.onClick(); return; }
    if (canSend) onSend!();
  };
  const setupSaid = intel.ctx.goals.notes;
  return (
    <Card className="min-w-0 space-y-2 p-3 sm:p-4" data-testid="gen-notes" data-workflow-section="direction">
      <div className="flex items-start gap-3">
        {cleo ? <CleoAvatar size="sm" /> : null}
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold">{cleo ? "Tell Cleo" : "Your instructions"}</h2>
          <p className="text-[13px] text-muted-foreground">
            Optional coaching instructions.
          </p>
        </div>
      </div>
      {setupSaid && <details className="text-xs text-muted-foreground"><summary className="min-h-11 cursor-pointer py-3">Client setup notes</summary><p className="break-words pb-2">{setupSaid}</p></details>}
      <div className="relative">
        <AutoGrowTextarea
          value={value}
          onChange={(e) => onChange(e.target.value)}
          maxLength={MAX_PROGRAM_DIRECTION_CHARS}
          rows={2}
          maxHeight={260}
          placeholder="Anything to prioritize, change or keep?"
          aria-label="Instructions for the next program"
          className="min-h-[80px] w-full resize-none rounded-xl pr-14 text-base leading-relaxed md:text-[15px]"
          onKeyDown={(e) => {
            // ⌘ / Ctrl + Enter sends; Enter alone is a new line (instructions run to several)
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
          data-direction-input
        />
        <div className="absolute bottom-2 right-2">
          <VoiceButton voice={voice} className="h-11 w-11 rounded-full" />
        </div>
      </div>
      <VoiceStatus voice={voice} />
      <div className="space-y-2">
        <p className="text-xs text-muted-foreground" data-direction-hint>
          {send?.hint ?? (value.trim() ? "Used when you generate the next program below." : "Optional: the recommended setup works without it.")} {value.length > MAX_PROGRAM_DIRECTION_CHARS * 0.8 && <span className="tabular-nums">{value.length}/{MAX_PROGRAM_DIRECTION_CHARS}</span>}
        </p>
        {primary && <Button className="min-h-12 w-full whitespace-normal" disabled={primary.disabled || !!sending || voice.recording} onClick={submit} data-testid="gen-fast" data-direction-send="generate">{sending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <ArrowUp className="mr-2 h-4 w-4" />}{primary.label}</Button>}
        {onAdjustCurrent && <Button type="button" variant="outline" className="min-h-11 w-full whitespace-normal" disabled={!!sending || voice.recording} onClick={() => onAdjustCurrent(value.trim())} data-direction-adjust-current><SlidersHorizontal className="mr-1.5 h-4 w-4" /> Edit current program</Button>}
        {options}
        {!primary && send?.action && (
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-end">
            {send?.action && onSend && (
              <Button className="min-h-11 w-full whitespace-normal sm:w-auto" disabled={!canSend} onClick={submit} data-direction-send={send.action}>
                {sending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <ArrowUp className="mr-1.5 h-4 w-4" />} {send.label}
              </Button>
            )}
          </div>
        )}
      </div>
    </Card>
  );
}
