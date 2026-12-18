// The assistant conversation, shared by the side panel and the full-page view. The conversation is
// stored per user on the server; this keeps the copy on screen and sends each message with the
// context of the page the user is looking at. Nothing the assistant suggests changes data until the
// user applies or confirms it here.
import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject,
} from "react";
import { useLocation } from "react-router";
import { del, get, messageOf, post } from "../api";
import { invalidate } from "../lib/query";
import type { AssistantContext, ChatMessage, Draft } from "../types";

/** Every list that can change when a draft is saved, decided or regenerated. */
export const WORK_PATHS = ["/dashboard", "/accounts", "/briefs", "/drafts", "/tasks", "/recommendations", "/analytics", "/settings"];

export function invalidateWork(): void {
  invalidate(...WORK_PATHS);
}

interface AssistantValue {
  open: boolean;
  setOpen: (open: boolean) => void;
  messages: ChatMessage[];
  loading: boolean;
  loadError: string | null;
  reload: () => void;
  sending: boolean;
  failed: { text: string; message: string } | null;
  send: (text: string, extra?: AssistantContext) => Promise<void>;
  /** Open the panel and send in one step (used by "Why?" and "Ask the assistant" buttons). */
  ask: (text: string, extra?: AssistantContext) => void;
  retry: () => void;
  clear: () => Promise<void>;
  resolveProposal: (proposalId: string, action: "apply" | "discard") => Promise<Draft | null>;
  inputRef: RefObject<HTMLTextAreaElement | null>;
}

const Ctx = createContext<AssistantValue | null>(null);

/** What the user is looking at, so "summarise this account" or "make it more formal" resolve. */
export function routeContext(pathname: string): AssistantContext {
  const ctx: AssistantContext = { route: pathname };
  const account = /^\/(?:accounts|briefs)\/([^/]+)/.exec(pathname);
  const draft = /^\/drafts\/([^/]+)/.exec(pathname);
  if (account) ctx.account_id = decoded(account[1]!);
  if (draft) ctx.draft_id = decoded(draft[1]!);
  return ctx;
}

/** A mistyped address (a stray %) must not take the page down: use the text as it stands. */
function decoded(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

export function AssistantProvider({ children }: { children: ReactNode }) {
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState<{ text: string; message: string } | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const pathname = useRef(location.pathname);
  useEffect(() => {
    pathname.current = location.pathname;
  }, [location.pathname]);
  const lastExtra = useRef<AssistantContext | undefined>(undefined);
  const busy = useRef(false);

  const reload = useCallback(() => {
    setLoading(true);
    get<ChatMessage[]>("/assistant/history").then(
      (history) => {
        setMessages(history);
        setLoadError(null);
        setLoading(false);
      },
      (err: unknown) => {
        setLoadError(messageOf(err));
        setLoading(false);
      },
    );
  }, []);

  useEffect(() => {
    reload();
  }, [reload]);

  const send = useCallback(async (text: string, extra?: AssistantContext) => {
    const message = text.trim();
    if (!message || busy.current) return;
    busy.current = true;
    lastExtra.current = extra;
    setFailed(null);
    setSending(true);
    const optimistic: ChatMessage = { id: -Date.now(), role: "user", created_at: new Date().toISOString(), text: message };
    setMessages((list) => [...list, optimistic]);
    try {
      const reply = await post<ChatMessage>("/assistant/messages", {
        message,
        context: { ...routeContext(pathname.current), ...extra },
      });
      setMessages((list) => [...list, reply]);
    } catch (err) {
      // Take the unsent question back out of the conversation; it is shown as "not sent" with a retry.
      setMessages((list) => list.filter((m) => m.id !== optimistic.id));
      setFailed({ text: message, message: messageOf(err) });
    } finally {
      busy.current = false;
      setSending(false);
    }
  }, []);

  const ask = useCallback((text: string, extra?: AssistantContext) => {
    setOpen(true);
    void send(text, extra);
  }, [send]);

  const retry = useCallback(() => {
    if (failed) void send(failed.text, lastExtra.current);
  }, [failed, send]);

  const clear = useCallback(async () => {
    await del("/assistant/history");
    setMessages([]);
    setFailed(null);
  }, []);

  const resolveProposal = useCallback(async (proposalId: string, action: "apply" | "discard") => {
    const out = await post<{ status: string; draft?: Draft }>(`/assistant/proposals/${encodeURIComponent(proposalId)}/${action}`);
    if (action === "apply") invalidateWork();
    // Sibling suggestions for the same draft are now out of date: refresh their states.
    const history = await get<ChatMessage[]>("/assistant/history");
    setMessages(history);
    return out.draft ?? null;
  }, []);

  const value = useMemo<AssistantValue>(
    () => ({ open, setOpen, messages, loading, loadError, reload, sending, failed, send, ask, retry, clear, resolveProposal, inputRef }),
    [open, messages, loading, loadError, reload, sending, failed, send, ask, retry, clear, resolveProposal],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAssistant(): AssistantValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAssistant must be used inside AssistantProvider");
  return v;
}
