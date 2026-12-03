/**
 * The deck editor's state (Dec 2 2026): the deck on screen, changed at once by
 * each edit (applyDeckOp, the same function the server runs) and saved as ops,
 * one request at a time in the order they were made (the command centre's
 * plan editor does the same), with Undo and Redo as diffs of what each edit
 * changed (deckDiffOps), so undoing never touches a slide the edit didn't.
 * The deck on screen is only replaced by the server's once every edit has
 * landed, so a refresh or another window never throws away what's typed.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { updateDeckFn, type getDeckFn } from "@/lib/coaching-sessions/deck.functions";
import {
  applyDeckOp,
  buildDeck,
  deckDiffOps,
  deckUpdates,
  normalizeDeck,
  sameDeck,
  type Deck,
  type DeckOp,
  type DeckTemplateKey,
} from "@/lib/coaching-sessions/deck";
import { presentChannel, type PresentMessage } from "@/lib/coaching-sessions/script";
import { sessionKey } from "./keys";

export const deckKey = (sessionId: string) => ["coaching-deck", sessionId] as const;

export type DeckData = Awaited<ReturnType<typeof getDeckFn>>;

type Entry = { before: Deck; after: Deck; tag: string | null; at: number };

/** Say on the meeting's channel that the deck changed (an open shared screen reads it again at once). */
export function announceDeckChange(sessionId: string) {
  if (typeof BroadcastChannel === "undefined") return;
  try {
    const c = new BroadcastChannel(presentChannel(sessionId));
    c.postMessage({ type: "deck" } satisfies PresentMessage);
    c.close();
  } catch {
    /* a browser without the channel: the screen reads it on its own a little later */
  }
}

export function useDeckEditor(sessionId: string, data: DeckData) {
  const qc = useQueryClient();
  const update = useServerFn(updateDeckFn);
  const [deck, setDeckState] = useState<Deck>(() => data.deck as Deck);
  const deckRef = useRef(deck);
  const setDeck = (d: Deck) => {
    deckRef.current = d;
    setDeckState(d);
  };

  // the server's deck is taken only when nothing is waiting to be saved
  const pending = useRef(0);
  const [saving, setSaving] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  useEffect(() => {
    if (pending.current > 0) return;
    const incoming = normalizeDeck(data.deck) ?? (data.deck as Deck);
    if (!sameDeck(incoming, deckRef.current)) setDeck(incoming);
  }, [data.deck]); // eslint-disable-line react-hooks/exhaustive-deps

  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const lastServer = useRef<Deck | null>(null);
  const failed = useRef(false);
  const send = useCallback(
    (ops: DeckOp[]) => {
      pending.current += 1;
      setSaving(pending.current);
      queue.current = queue.current
        .then(() => update({ data: { sessionId, ops: ops as any } }))
        .then((r: any) => {
          if (r?.deck) lastServer.current = r.deck as Deck;
        })
        .catch((e: any) => {
          failed.current = true;
          setError(e?.message ?? "Couldn't save that");
          toast.error(e?.message ? `Couldn't save: ${e.message}` : "Couldn't save that change");
        })
        .finally(() => {
          pending.current -= 1;
          setSaving(pending.current);
          if (pending.current > 0) return;
          if (failed.current) {
            // what's on file wins: read it again and show it
            failed.current = false;
            lastServer.current = null;
            void qc.invalidateQueries({ queryKey: deckKey(sessionId) });
            return;
          }
          setError(null);
          setSavedAt(Date.now());
          const server = lastServer.current;
          lastServer.current = null;
          if (server) {
            qc.setQueryData(deckKey(sessionId), (old: any) =>
              old ? { ...old, deck: server, stored: true, updates: deckUpdates(server).map((u) => ({ slideId: u.slideId, title: u.title, reason: u.reason, at: u.at })) } : old,
            );
            if (!sameDeck(server, deckRef.current)) setDeck(server);
          }
          announceDeckChange(sessionId);
          void qc.invalidateQueries({ queryKey: ["coaching-presentation", sessionId] });
          void qc.invalidateQueries({ queryKey: sessionKey(sessionId) });
          void qc.invalidateQueries({ queryKey: ["meetings-workspace"] });
        });
      return queue.current;
    },
    [qc, sessionId, update],
  );

  /** Wait until every edit has landed (Present and Preview show what's saved). */
  const flush = useCallback(() => queue.current.catch(() => {}), []);

  // a template switch builds from the same plan the server does
  const seedRef = useRef(data);
  seedRef.current = data;
  const seed = useCallback(
    (key: DeckTemplateKey) =>
      buildDeck(seedRef.current.seed.agenda, {
        template: key,
        event: seedRef.current.seed.event,
        firstName: seedRef.current.client.firstName,
        forms: seedRef.current.forms as any,
        now: new Date().toISOString(),
      }),
    [],
  );

  // Undo / Redo: what each edit changed, kept here (side effects never run inside a state updater)
  const hist = useRef<{ past: Entry[]; future: Entry[] }>({ past: [], future: [] });
  const [, setHistoryTick] = useState(0);
  const setHistory = (h: { past: Entry[]; future: Entry[] }) => {
    hist.current = h;
    setHistoryTick((n) => n + 1);
  };

  /** One edit (or a few together): on screen now, saved in order, one step of Undo (`tag` folds quick edits of the same thing). */
  const apply = useCallback(
    (ops: DeckOp[], opts: { tag?: string | null } = {}) => {
      if (!ops.length) return false;
      const now = new Date().toISOString();
      const before = deckRef.current;
      const after = ops.reduce((d, op) => applyDeckOp(d, op, now, { seed }), before);
      if (after === before) return false;
      setDeck(after);
      const tag = opts.tag ?? null;
      const h = hist.current;
      const last = h.past[h.past.length - 1];
      if (tag && last && last.tag === tag && Date.now() - last.at < 1500) setHistory({ past: [...h.past.slice(0, -1), { ...last, after, at: Date.now() }], future: [] });
      else setHistory({ past: [...h.past, { before, after, tag, at: Date.now() }].slice(-80), future: [] });
      void send(ops);
      return true;
    },
    [send, seed],
  );

  const replay = useCallback(
    (ops: DeckOp[]) => {
      if (!ops.length) return;
      const now = new Date().toISOString();
      setDeck(ops.reduce((d, op) => applyDeckOp(d, op, now), deckRef.current));
      void send(ops);
    },
    [send],
  );

  const undo = useCallback(() => {
    const h = hist.current;
    const e = h.past[h.past.length - 1];
    if (!e) return;
    setHistory({ past: h.past.slice(0, -1), future: [e, ...h.future] });
    replay(deckDiffOps(e.after, e.before));
  }, [replay]);

  const redo = useCallback(() => {
    const h = hist.current;
    const e = h.future[0];
    if (!e) return;
    setHistory({ past: [...h.past, e], future: h.future.slice(1) });
    replay(deckDiffOps(e.before, e.after));
  }, [replay]);

  /**
   * A change the server made (Cleo's rewrite): shown, and one step of Undo back
   * to before it. With `slideId` only that slide (and its update) is taken, so
   * an edit still on its way to the server isn't lost.
   */
  const adopt = useCallback(
    (server: Deck, slideId?: string | null) => {
      const before = deckRef.current;
      let after: Deck = server;
      if (slideId) {
        const theirs = server.slides.find((x) => x.id === slideId);
        if (!theirs) return;
        const has = before.slides.some((x) => x.id === slideId);
        const slides = has ? before.slides.map((x) => (x.id === slideId ? theirs : x)) : [...before.slides, theirs];
        const waiting = [...(before.pending ?? []).filter((u) => u.slideId !== slideId), ...(server.pending ?? []).filter((u) => u.slideId === slideId)];
        after = { ...before, slides, pending: waiting.length ? waiting : undefined };
      }
      setDeck(after);
      const h = hist.current;
      setHistory({ past: [...h.past, { before, after, tag: null, at: Date.now() }].slice(-80), future: [] });
      if (pending.current === 0)
        qc.setQueryData(deckKey(sessionId), (old: any) =>
          old ? { ...old, deck: server, stored: true, updates: deckUpdates(server).map((u) => ({ slideId: u.slideId, title: u.title, reason: u.reason, at: u.at })) } : old,
        );
      announceDeckChange(sessionId);
    },
    [qc, sessionId],
  );

  return {
    deck,
    apply,
    undo,
    redo,
    adopt,
    flush,
    canUndo: hist.current.past.length > 0,
    canRedo: hist.current.future.length > 0,
    saving: saving > 0,
    error,
    savedAt,
  };
}
