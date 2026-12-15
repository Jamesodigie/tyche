// Live mode: real accounts (Supabase Auth), data (Postgres + row-level security),
// evidence files (Storage), realtime chat/offers, and payments through /api (Bachs).
import type { Session } from "@supabase/supabase-js";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Account, Bid, Booking, CommunityMember, Evidence, Lawyer, Message, Payment, Report, SupportMessage } from "./data";
import { COMMUNITY_REF_KEY, EMAIL_NEEDS_OTHER, REF_KEY, NEEDS_CODE, StoreCtx, findIn, slugify, type AdminData, type LawyerPayout, type Ctx, type LawyerInput, type User } from "./store";
import { squareJpeg } from "./image";
import { track } from "./pixel";
import { supabase } from "./supabase";
import { usePush } from "./usePush";

const sb = supabase!;

// ---------------------------------------------------------------------------
// row → UI mappers
// ---------------------------------------------------------------------------

/* eslint-disable @typescript-eslint/no-explicit-any */
const toLawyer = (r: any): Lawyer => ({
  id: r.id,
  slug: r.slug,
  userId: r.user_id,
  name: r.name,
  title: r.title || "Barrister & Solicitor",
  state: r.state,
  city: r.city || "",
  yearCalled: r.year_called || 0,
  areas: r.areas || [],
  languages: r.languages || [],
  bio: r.bio || "",
  rating: Number(r.rating ?? 5),
  reviews: r.reviews ?? 0,
  consultFee: r.consult_fee ?? 0,
  consultFree: !!r.consult_free,
  bookingFee: r.booking_fee ?? 0,
  bookingFree: !!r.booking_free,
  sessionMins: r.session_mins ?? 30,
  days: r.days || [],
  from: r.time_from || "09:00",
  to: r.time_to || "17:00",
  channels: r.channels || [],
  verified: r.status ? r.status === "approved" : true, // directory rows are approved
  status: r.status || "approved",
  responds: r.responds || "within a day",
  hue: r.hue ?? 280,
  photoUrl: r.photo_url || undefined,
  meetLink: r.meet_link || undefined,
  payoutReady: r.payout_ready ?? !!r.subaccount_code,
  payoutBank: r.payout_bank || undefined,
  payoutAccountName: r.payout_account_name || undefined,
  payoutLast4: r.payout_last4 || undefined,
  hasLicence: !!r.licence_path,
});

const lawyerRow = (l: LawyerInput | Lawyer) => ({
  name: l.name,
  state: l.state,
  city: l.city,
  year_called: l.yearCalled || null,
  areas: l.areas,
  languages: l.languages,
  bio: l.bio,
  consult_fee: l.consultFree ? 0 : l.consultFee,
  consult_free: l.consultFree,
  booking_fee: l.bookingFree ? 0 : l.bookingFee,
  booking_free: l.bookingFree,
  session_mins: l.sessionMins,
  days: l.days,
  time_from: l.from,
  time_to: l.to,
  channels: l.channels,
  meet_link: l.meetLink || null,
});

const toEvidence = (e: any): Evidence => ({ id: e.id, name: e.name, kind: e.kind, size: Number(e.size || 0), path: e.path });

const toReport = (r: any, mine = false): Report => ({
  id: r.id,
  createdAt: r.created_at,
  alias: r.alias,
  category: r.category,
  setting: r.setting,
  when: r.when_text || "",
  state: r.state || "",
  relation: r.relation || "",
  description: r.description,
  wants: r.wants || [],
  evidence: (r.evidence || []).map(toEvidence),
  shareWithLawyers: r.share_with_lawyers ?? true,
  hideName: r.hide_name ?? true,
  authorities: r.authorities || [],
  hidden: !!r.hidden,
  mine,
});

const toBid = (b: any): Bid => ({
  id: b.id, reportId: b.report_id, lawyerId: b.lawyer_id, fee: b.fee, free: b.free, kind: b.kind, message: b.message, createdAt: b.created_at, status: b.status,
});

const BOOKING_STATUS: Record<string, Booking["status"]> = { pending_payment: "pending_payment", confirmed: "upcoming", completed: "done", cancelled: "cancelled" };
const toBooking = (b: any): Booking => ({
  id: b.id, lawyerId: b.lawyer_id, clientId: b.client_id, clientName: b.client_name, kind: b.kind, date: b.date, time: b.time,
  channel: b.channel, fee: b.fee, status: BOOKING_STATUS[b.status] || "upcoming", reportId: b.report_id || undefined,
  createdAt: b.created_at, meetLink: b.meet_link || undefined,
});

const toCommunity = (c: any): CommunityMember => ({
  name: c.name, phone: c.phone, city: c.state || "", joinedAt: c.joined_at || c.created_at, ref: c.reference || "", status: c.status, expiresAt: c.expires_at || undefined, email: c.email || undefined,
});

const toPayout = (p: any): LawyerPayout => ({ bookingId: p.booking_id, lawyerId: p.lawyer_id, amount: p.amount, status: p.status, error: p.last_error || undefined, updatedAt: p.updated_at });

const toSupport = (m: any): SupportMessage => ({ id: m.id, userId: m.user_id, fromAdmin: m.from_admin, text: m.body, at: m.created_at, readAt: m.read_at || undefined });

const toPayment = (p: any): Payment => ({
  reference: p.reference, purpose: p.purpose, amount: p.amount, tycheShare: p.tyche_share, lawyerShare: p.lawyer_share, status: p.status,
  bookingId: p.booking_id || undefined, createdAt: p.created_at,
});

/** The invite this visitor arrived with (?ref=…), if any. */
const readRef = () => {
  try { return localStorage.getItem(REF_KEY) || null; } catch { return null; }
};

/** Ask the server to send any emails waiting for this person now (fire-and-forget). */
const sendEmailsNow = (token: string) => {
  fetch("/api/email-worker", { method: "POST", headers: { Authorization: `Bearer ${token}` } }).catch(() => {});
};

const friendly = (msg?: string) => {
  if (!msg) return "Something went wrong. Please try again.";
  if (/invalid login/i.test(msg)) return "That email and password don't match. Please try again.";
  if (/already registered|already exists/i.test(msg)) return "There's already an account with this email. Try signing in instead.";
  if (/email not confirmed/i.test(msg)) return "Please verify your email first — enter the code we sent you.";
  if (/token has expired|otp.*expired|invalid.*(token|otp)|expired or is invalid/i.test(msg)) return "That code is wrong or has expired. Check the latest email from Tyche, or send a new code.";
  if (/password/i.test(msg) && /6/.test(msg)) return "Your password needs at least 6 characters.";
  if (/email rate limit/i.test(msg)) return "We're sending a lot of codes right now. Please try again in a few minutes.";
  if (/rate limit/i.test(msg)) return "Too many tries — please wait a minute and try again.";
  if (/error sending (confirmation|recovery|magic link)? ?email|sending.*email|not authorized/i.test(msg))
    return "We couldn't send your code email just now. Please try again in a few minutes — if it keeps happening, message Tyche support.";
  return msg;
};

const safeName = (n: string) => n.replace(/[^\w.\-]+/g, "_").slice(-80);

// ---------------------------------------------------------------------------

export function LiveProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const [profile, setProfile] = useState<any>(null);
  const [directory, setDirectory] = useState<Lawyer[]>([]);
  const [myLawyer, setMyLawyer] = useState<Lawyer | null>(null);
  const [reports, setReports] = useState<Report[]>([]);
  const [caseBoard, setCaseBoard] = useState<Report[]>([]);
  const [bids, setBids] = useState<Bid[]>([]);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [community, setCommunity] = useState<CommunityMember | null>(null);
  const [communityInfo, setCommunityInfo] = useState({ count: 0, price: 5000, cap: 10000 });
  const [extraLawyers, setExtraLawyers] = useState<Lawyer[]>([]);
  const [admin, setAdmin] = useState<AdminData | null>(null);
  const [support, setSupport] = useState<SupportMessage[]>([]);
  const [myPayouts, setMyPayouts] = useState<LawyerPayout[]>([]);
  const bookingsRef = useRef<Booking[]>([]);
  bookingsRef.current = bookings;
  const uidRef = useRef<string | null>(null);
  const adminSupportRef = useRef<(() => void) | null>(null);

  const token = () => session?.access_token || "";
  const api = useCallback(
    async <T,>(path: string, init?: { method?: string; body?: unknown }): Promise<T> => {
      const { data } = await sb.auth.getSession();
      const t = data.session?.access_token;
      const r = await fetch(`/api/${path}`, {
        method: init?.method || "GET",
        headers: { "Content-Type": "application/json", ...(t ? { Authorization: `Bearer ${t}` } : {}) },
        body: init?.body ? JSON.stringify(init.body) : undefined,
      });
      const json = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(json.error || `Request failed (${r.status})`);
      return json as T;
    },
    [],
  );

  // ---------- public data ----------
  const loadPublic = useCallback(async () => {
    const [{ data: dir }, info] = await Promise.all([
      sb.from("lawyer_directory").select("*").order("rating", { ascending: false }),
      fetch("/api/community").then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ]);
    setDirectory((dir || []).map(toLawyer));
    if (info) setCommunityInfo({ count: info.count ?? 0, price: info.price ?? 5000, cap: info.cap ?? 10000 });
    else {
      const { data: count } = await sb.rpc("community_count");
      setCommunityInfo((c) => ({ ...c, count: (count as number) || 0 }));
    }
  }, []);

  // ---------- signed-in data ----------
  const loadActivity = useCallback(async (uid: string, lawyer: Lawyer | null) => {
    const [{ data: bidRows }, { data: bookingRows }, { data: comm }] = await Promise.all([
      sb.from("bids").select("*").order("created_at", { ascending: false }),
      sb.from("bookings").select("*").order("date", { ascending: true }),
      sb.from("community_members").select("*").eq("user_id", uid).maybeSingle(),
    ]);
    const bk = (bookingRows || []).map(toBooking);
    setBids((bidRows || []).map(toBid));
    setBookings(bk);
    setCommunity(comm ? toCommunity(comm) : null);
    const { data: sup } = await sb.from("support_messages").select("*").eq("user_id", uid).order("created_at");
    setSupport((sup || []).map(toSupport));

    const ids = bk.filter((b) => b.status === "upcoming" || b.status === "done").map((b) => b.id);
    if (ids.length) {
      const { data: msgRows } = await sb.from("messages").select("*").in("booking_id", ids).order("created_at");
      const byId = new Map(bk.map((b) => [b.id, b]));
      setMessages(
        (msgRows || []).map((m) => ({
          id: m.id, threadId: m.booking_id, text: m.body, at: m.created_at,
          from: byId.get(m.booking_id)?.clientId === m.sender_id ? "client" : "lawyer",
        })),
      );
    } else setMessages([]);

    // Lawyers referenced by offers/bookings who might not be in the public directory.
    const known = new Set(directory.map((l) => l.id));
    const missing = [...new Set([...(bidRows || []).map((b) => b.lawyer_id), ...bk.map((b) => b.lawyerId)])].filter((id) => !known.has(id) && id !== lawyer?.id);
    if (missing.length) {
      const { data: extra } = await sb.from("lawyer_directory").select("*").in("id", missing);
      setExtraLawyers((extra || []).map(toLawyer));
    }

    if (lawyer) {
      const { data: pos } = await sb.from("lawyer_payouts").select("*").order("created_at", { ascending: false });
      setMyPayouts((pos || []).map(toPayout));
    } else setMyPayouts([]);

    if (lawyer?.verified) {
      const [{ data: board }, { data: ev }] = await Promise.all([
        sb.from("case_board").select("*").order("created_at", { ascending: false }),
        sb.from("case_evidence").select("*"),
      ]);
      const evBy = new Map<string, Evidence[]>();
      (ev || []).forEach((e) => evBy.set(e.report_id, [...(evBy.get(e.report_id) || []), toEvidence(e)]));
      setCaseBoard((board || []).map((r) => ({ ...toReport(r), evidence: evBy.get(r.id) || [] })));
    } else setCaseBoard([]);
  }, [directory]);

  const ensureLawyerFromDraft = useCallback(async (s: Session): Promise<any | null> => {
    const draft = s.user.user_metadata?.lawyer_draft as LawyerInput | undefined;
    if (!draft) return null;
    const { data, error } = await sb
      .from("lawyers")
      .insert({ ...lawyerRow(draft), user_id: s.user.id, slug: slugify(draft.name), scn: draft.scn, nba_branch: draft.branch || null, hue: 200 + Math.floor(Math.random() * 120) })
      .select("*")
      .single();
    if (!error) await sb.auth.updateUser({ data: { lawyer_draft: null } });
    return data;
  }, []);

  /** Copies new sign-ups / uploads to Google (server decides what's new). Never blocks the UI. */
  const syncGoogle = useCallback(() => {
    let rounds = 0;
    const go = () =>
      api<{ more?: boolean }>("sync", { method: "POST", body: {} })
        .then((r) => { if (r.more && ++rounds < 4) go(); })
        .catch(() => {});
    go();
  }, [api]);

  const loadUser = useCallback(async (s: Session) => {
    const uid = s.user.id;
    uidRef.current = uid;
    const [{ data: prof }, { data: lw }, { data: reps }] = await Promise.all([
      sb.from("profiles").select("*").eq("id", uid).maybeSingle(),
      sb.from("lawyers").select("*").eq("user_id", uid).maybeSingle(),
      sb.from("reports").select("*, evidence(*)").eq("user_id", uid).order("created_at", { ascending: false }),
    ]);
    let lawyerRowData = lw;
    if (!lawyerRowData) lawyerRowData = await ensureLawyerFromDraft(s);
    const lawyer = lawyerRowData ? toLawyer(lawyerRowData) : null;
    setProfile(prof ? { ...prof, role: lawyer && prof.role === "client" ? "lawyer" : prof.role } : null);
    setMyLawyer(lawyer);
    setReports((reps || []).map((r) => toReport(r, true)));
    await loadActivity(uid, lawyer);
    syncGoogle();
  }, [ensureLawyerFromDraft, loadActivity, syncGoogle]);

  const clearUser = () => {
    uidRef.current = null;
    setProfile(null); setMyLawyer(null); setReports([]); setCaseBoard([]); setBids([]); setBookings([]);
    setMessages([]); setCommunity(null); setAdmin(null); setExtraLawyers([]); setSupport([]);
  };

  // auth lifecycle
  useEffect(() => {
    let alive = true;
    sb.auth.getSession().then(async ({ data }) => {
      if (!alive) return;
      setSession(data.session);
      await loadPublic();
      if (data.session) await loadUser(data.session).catch(console.error);
      setReady(true);
    });
    const { data: sub } = sb.auth.onAuthStateChange((event, s) => {
      setSession(s);
      if (event === "SIGNED_OUT") clearUser();
      if ((event === "SIGNED_IN" || event === "USER_UPDATED") && s && s.user.id !== uidRef.current) loadUser(s).catch(console.error);
    });
    return () => {
      alive = false;
      sub.subscription.unsubscribe();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // realtime: new messages, offers and booking changes
  useEffect(() => {
    if (!session) return;
    let t: number | undefined;
    const bump = () => {
      clearTimeout(t);
      t = window.setTimeout(() => uidRef.current && loadActivity(uidRef.current, myLawyer).catch(console.error), 300);
    };
    const ch = sb
      .channel("tyche-live")
      .on("postgres_changes", { event: "*", schema: "public", table: "messages" }, bump)
      .on("postgres_changes", { event: "*", schema: "public", table: "bids" }, bump)
      .on("postgres_changes", { event: "*", schema: "public", table: "bookings" }, bump)
      .on("postgres_changes", { event: "*", schema: "public", table: "support_messages" }, () => {
        bump();
        adminSupportRef.current?.();
      })
      .subscribe();
    // Fallback in case realtime is unavailable: refresh quietly every 30s while the app is open.
    const poll = window.setInterval(() => {
      if (document.visibilityState !== "visible" || !uidRef.current) return;
      loadActivity(uidRef.current, myLawyer).catch(() => {});
      adminSupportRef.current?.();
    }, 30000);
    return () => {
      clearTimeout(t);
      clearInterval(poll);
      sb.removeChannel(ch);
    };
  }, [session, myLawyer, loadActivity]);

  const user: User | null = useMemo(() => {
    if (!session) return null;
    const role = (profile?.role as User["role"]) || (myLawyer ? "lawyer" : "client");
    return {
      id: session.user.id,
      name: profile?.name || session.user.user_metadata?.name || session.user.email?.split("@")[0] || "Friend",
      email: session.user.email || "",
      phone: profile?.phone || undefined,
      role,
      lawyerId: myLawyer?.id,
      suspended: !!profile?.suspended,
      avatarUrl: profile?.avatar_url || myLawyer?.photoUrl || undefined,
      // Profile loaded and no consent on record → ask once (accounts made before 28 Oct 2026).
    };
  }, [session, profile, myLawyer]);

  const isAdmin = user?.role === "admin" && !user.suspended;

  const loadAdmin = useCallback(async () => {
    if (!isAdmin) return;
    const results = await Promise.all([
      sb.from("profiles").select("*").order("created_at", { ascending: false }),
      sb.from("lawyers").select("*").order("created_at", { ascending: false }),
      sb.from("reports").select("*, evidence(*)").order("created_at", { ascending: false }),
      sb.from("bookings").select("*").order("created_at", { ascending: false }),
      sb.from("payments").select("*").order("created_at", { ascending: false }),
      sb.from("community_members").select("*").order("created_at", { ascending: false }),
      sb.from("admin_log").select("*").order("at", { ascending: false }).limit(50),
      sb.from("support_messages").select("*").order("created_at").limit(2000),
      sb.from("lawyer_payouts").select("*").order("created_at", { ascending: false }).limit(500),
    ]);
    const failed = results.find((result) => result.error);
    if (failed?.error) throw new Error(`Admin data could not load: ${failed.error.message}. Check Supabase table access and admin RLS policies.`);
    const [
      { data: profs }, { data: lws }, { data: reps }, { data: bks }, { data: pays },
      { data: mems }, { data: log }, { data: sup }, { data: pos },
    ] = results;
    const lawyerByUser = new Map((lws || []).map((l) => [l.user_id, l.id]));
    setAdmin({
      accounts: (profs || []).map(
        (p): Account => ({
          id: p.id, name: p.name || "—", email: p.email || "", phone: p.phone || undefined, role: p.role,
          lawyerId: lawyerByUser.get(p.id), state: p.state || "—", joinedAt: p.created_at, suspended: p.suspended,
        }),
      ),
      lawyers: (lws || []).map(toLawyer),
      reports: (reps || []).map((r) => toReport(r)),
      bookings: (bks || []).map(toBooking),
      payments: (pays || []).map(toPayment),
      members: (mems || []).map((m) => ({ ...toCommunity(m), userId: m.user_id || "" })),
      log: (log || []).map((l) => ({ at: l.at, text: l.text })),
      support: (sup || []).map(toSupport),
      payouts: (pos || []).map(toPayout),
    });
  }, [isAdmin]);

  const loadAdminSupport = useCallback(async () => {
    if (!isAdmin) return;
    const { data: sup } = await sb.from("support_messages").select("*").order("created_at").limit(2000);
    setAdmin((a) => (a ? { ...a, support: (sup || []).map(toSupport) } : a));
  }, [isAdmin]);
  adminSupportRef.current = isAdmin ? () => loadAdminSupport().catch(() => {}) : null;

  // push notifications for this device
  const registerPush = useCallback(async (sub: PushSubscriptionJSON) => {
    await api("push", { method: "POST", body: { action: "subscribe", subscription: sub } });
  }, [api]);
  const unregisterPush = useCallback(async (endpoint: string) => {
    await api("push", { method: "POST", body: { action: "unsubscribe", endpoint } });
  }, [api]);
  const push = usePush(registerPush, unregisterPush);
  // Link this device to the account once someone signs in, so personal alerts (bookings) reach them.
  useEffect(() => {
    if (push.state !== "on" || !session) return;
    import("./notify").then(({ currentPushSubscription }) =>
      currentPushSubscription().then((sub) => sub && registerPush(sub.toJSON()).catch(() => {})),
    );
  }, [push.state, session?.user.id, registerPush]);

  const adminLog = async (text: string) => {
    await sb.from("admin_log").insert({ text });
  };

  const value = useMemo<Ctx>(() => {
    const own = myLawyer ? [myLawyer] : [];
    const seen = new Set<string>();
    const lawyers = [...own, ...directory, ...extraLawyers, ...(admin?.lawyers || [])].filter((l) => (seen.has(l.id) ? false : (seen.add(l.id), true)));

    return {
      mode: "live",
      ready,
      user,
      lawyers,
      publicLawyers: directory,
      myLawyer,
      findLawyer: (k) => findIn(lawyers, k),
      reports,
      caseBoard,
      bids,
      bookings,
      messages,
      community,
      communityCount: communityInfo.count,
      communityPrice: communityInfo.price,
      communityCap: communityInfo.cap,

      // ---------- auth ----------
      signUp: async (i) => {
        const { data, error } = await sb.auth.signUp({
          email: i.email.trim(),
          password: i.password,
          options: {
            emailRedirectTo: `${window.location.origin}/signin`,
            data: { name: i.name.trim(), phone: i.phone || null, role: i.role, lawyer_draft: i.lawyer || null, consent: i.consent || null, ref: readRef() },
          },
        });
        if (error) return { error: friendly(error.message) };
        // Supabase may intentionally return a user with no identities for an email
        // that is already registered, rather than returning a duplicate-email error.
        // Catch that here so every signup entry point shows the same clear message.
        if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
          return { error: friendly("already registered") };
        }
        if (!data.session) return { needsConfirm: true };
        await loadUser(data.session);
        return {};
      },
      signIn: async (email, password) => {
        const { data, error } = await sb.auth.signInWithPassword({ email: email.trim(), password });
        if (error) {
          if (/email not confirmed/i.test(error.message)) {
            await sb.auth.resend({ type: "signup", email: email.trim() }).catch(() => {});
            return NEEDS_CODE;
          }
          return friendly(error.message);
        }
        if (data.session) await loadUser(data.session);
        return null;
      },
      saveConsent: async (record) => {
        if (!session) return "Please sign in first.";
        const now = new Date().toISOString();
        const { error } = await sb.from("profiles").update({ adult_confirmed: !!record.adult_confirmed, terms_version: record.terms_version, consented_at: now }).eq("id", session.user.id);
        if (error) return friendly(error.message);
        setProfile((p: any) => (p ? { ...p, adult_confirmed: !!record.adult_confirmed, terms_version: record.terms_version, consented_at: now } : p));
        return null;
      },
      verifyEmailCode: async (email, code) => {
        const token = code.replace(/\D/g, "");
        let { data, error } = await sb.auth.verifyOtp({ email: email.trim(), token, type: "email" });
        if (error) ({ data, error } = await sb.auth.verifyOtp({ email: email.trim(), token, type: "signup" }));
        if (error) return friendly(error.message);
        track("CompleteRegistration");
        if (data.session) {
          await loadUser(data.session);
          sendEmailsNow(data.session.access_token); // founder welcome goes out straight away
        }
        return null;
      },
      resendEmailCode: async (email) => {
        const { error } = await sb.auth.resend({ type: "signup", email: email.trim() });
        return error ? friendly(error.message) : null;
      },
      signOut: async () => {
        await sb.auth.signOut();
        clearUser();
      },
      resetPassword: async (email) => {
        const { error } = await sb.auth.resetPasswordForEmail(email.trim(), { redirectTo: `${window.location.origin}/reset-password` });
        return error ? friendly(error.message) : null;
      },

      // ---------- lawyers ----------
      createLawyer: async (i, licence) => {
        if (!session) return "Please sign in first.";
        const { data, error } = await sb
          .from("lawyers")
          .insert({ ...lawyerRow(i), user_id: session.user.id, slug: slugify(i.name), scn: i.scn, nba_branch: i.branch || null, hue: 200 + Math.floor(Math.random() * 120) })
          .select("*")
          .single();
        if (error) return friendly(error.message);
        setMyLawyer(toLawyer(data));
        setProfile((p: any) => (p ? { ...p, role: p.role === "admin" ? "admin" : "lawyer" } : p));
        if (licence) {
          const path = `${session.user.id}/${Date.now()}-${safeName(licence.name)}`;
          const up = await sb.storage.from("licences").upload(path, licence);
          if (!up.error) await sb.from("lawyers").update({ licence_path: path }).eq("id", data.id);
        }
        return null;
      },
      updateLawyer: async (l) => {
        const { data, error } = await sb.from("lawyers").update(lawyerRow(l)).eq("id", l.id).select("*").single();
        if (error) return friendly(error.message);
        setMyLawyer(toLawyer(data));
        return null;
      },
      uploadLicence: async (file) => {
        const { data: sess } = await sb.auth.getSession();
        const uid = sess.session?.user.id;
        if (!uid) return "Please sign in first.";
        const { data: row } = await sb.from("lawyers").select("id").eq("user_id", uid).maybeSingle();
        if (!row) return "Please finish your lawyer profile first.";
        const path = `${uid}/${Date.now()}-${safeName(file.name)}`;
        const up = await sb.storage.from("licences").upload(path, file);
        if (up.error) return friendly(up.error.message);
        const { error } = await sb.from("lawyers").update({ licence_path: path, licence_synced_at: null }).eq("id", row.id);
        if (error) return friendly(error.message);
        setMyLawyer((m) => (m ? { ...m, hasLicence: true } : m));
        syncGoogle();
        return null;
      },

      // ---------- settings ----------
      uploadPhoto: async (file) => {
        // Read the live session (this can run straight after sign-up, before state updates).
        const { data: sess } = await sb.auth.getSession();
        const uid = sess.session?.user.id;
        if (!uid) return "Please sign in first.";
        let blob: Blob;
        try { blob = await squareJpeg(file); } catch (e) { return (e as Error).message; }
        const path = `${uid}/avatar-${Date.now()}.jpg`;
        const up = await sb.storage.from("avatars").upload(path, blob, { contentType: "image/jpeg", cacheControl: "31536000" });
        if (up.error) return friendly(up.error.message);
        const url = sb.storage.from("avatars").getPublicUrl(path).data.publicUrl;
        const { error } = await sb.from("profiles").update({ avatar_url: url }).eq("id", uid);
        if (error) return friendly(error.message);
        setProfile((p: any) => (p ? { ...p, avatar_url: url } : p));
        const { data: row } = await sb.from("lawyers").select("id").eq("user_id", uid).maybeSingle();
        if (row) {
          const r2 = await sb.from("lawyers").update({ photo_url: url }).eq("id", row.id);
          if (r2.error) return friendly(r2.error.message);
          setMyLawyer((m) => (m ? { ...m, photoUrl: url } : m));
        }
        return null;
      },
      updateProfile: async ({ name, phone }) => {
        if (!session) return "Please sign in first.";
        if (name.trim().length < 2) return "Please enter your name.";
        const { error } = await sb.from("profiles").update({ name: name.trim(), phone: phone?.trim() || null }).eq("id", session.user.id);
        if (error) return friendly(error.message);
        setProfile((p: any) => (p ? { ...p, name: name.trim(), phone: phone?.trim() || null } : p));
        return null;
      },
      changePassword: async (current, next) => {
        if (!session?.user.email) return "Please sign in first.";
        if (next.length < 6) return "Your new password needs at least 6 characters.";
        const check = await sb.auth.signInWithPassword({ email: session.user.email, password: current });
        if (check.error) return "Your current password isn't right.";
        const { error } = await sb.auth.updateUser({ password: next });
        if (error) return /different from the old/i.test(error.message) ? "Please choose a password you haven't used before." : friendly(error.message);
        return null;
      },
      changeEmail: async (newEmail, password) => {
        if (!session?.user.email) return "Please sign in first.";
        const check = await sb.auth.signInWithPassword({ email: session.user.email, password });
        if (check.error) return "Your password isn't right.";
        const e = newEmail.trim().toLowerCase();
        if (!/^\S+@\S+\.\S+$/.test(e)) return "Please enter a valid email.";
        if (e === session.user.email?.toLowerCase()) return "That's already your email.";
        const { error } = await sb.auth.updateUser({ email: e });
        return error ? friendly(error.message) : null;
      },
      confirmEmailChange: async (newEmail, code) => {
        const token = code.replace(/\D/g, "");
        const target = newEmail.trim().toLowerCase();
        const current = session?.user.email?.toLowerCase() || "";
        // The code may come from the new inbox or (with "secure email change") the current one.
        let r = await sb.auth.verifyOtp({ email: target, token, type: "email_change" });
        if (r.error && current) r = await sb.auth.verifyOtp({ email: current, token, type: "email_change" });
        if (r.error) return /expired|invalid/i.test(r.error.message) ? "That code is wrong or has expired. Check the latest email, or send a new code." : friendly(r.error.message);
        const { data: s2 } = await sb.auth.refreshSession();
        if (s2.session) await loadUser(s2.session);
        const now = (s2.session?.user.email || "").toLowerCase();
        return now === target ? null : EMAIL_NEEDS_OTHER;
      },
      deleteAccount: async (password) => {
        if (!session?.user.email) return "Please sign in first.";
        const check = await sb.auth.signInWithPassword({ email: session.user.email, password });
        if (check.error) return "That password isn't right.";
        const token = check.data.session?.access_token || session.access_token;
        const r = await fetch("/api/account", { method: "DELETE", headers: { Authorization: `Bearer ${token}` } }).catch(() => null);
        if (!r) return "We couldn't reach Tyche. Check your connection and try again.";
        const j = await r.json().catch(() => ({}));
        if (!r.ok) return j.error || "We couldn't delete your account. Please message support.";
        await sb.auth.signOut().catch(() => {});
        clearUser();
        return null;
      },
      referralCount: async () => {
        const { data } = await sb.rpc("my_referral_count");
        return typeof data === "number" ? data : 0;
      },

      // ---------- reports ----------
      addReport: async (r, files) => {
        if (!session) return { error: "Please sign in first." };
        const row: Record<string, unknown> = {
          alias: r.alias.trim(), category: r.category, setting: r.setting, when_text: r.when || null, state: r.state,
          relation: r.relation || null, description: r.description, wants: r.wants, share_with_lawyers: r.shareWithLawyers,
          hide_name: r.hideName, authorities: r.authorities,
          sensitive_consent_at: new Date().toISOString(),
        };
        let { data, error } = await sb.from("reports").insert(row).select("*").single();
        // Database not updated yet (schema.sql not re-run): save the report anyway.
        if (error && /sensitive_consent_at/.test(error.message)) {
          delete row.sensitive_consent_at;
          ({ data, error } = await sb.from("reports").insert(row).select("*").single());
        }
        if (error || !data) return { error: friendly(error?.message) };
        const uploaded: Evidence[] = [];
        const failed: string[] = [];
        for (const f of files) {
          if (!f.file) continue;
          const path = `${session.user.id}/${data.id}/${Date.now()}-${safeName(f.ev.name)}`;
          const up = await sb.storage.from("evidence").upload(path, f.file, { contentType: (f.file as File).type || undefined });
          if (up.error) { failed.push(f.ev.name); continue; }
          const { data: row } = await sb.from("evidence").insert({ report_id: data.id, name: f.ev.name, kind: f.ev.kind, size: f.ev.size, path }).select("*").single();
          if (row) uploaded.push({ ...toEvidence(row), preview: f.ev.preview });
        }
        setReports((p) => [{ ...toReport(data, true), evidence: uploaded }, ...p]);
        if (files.length) syncGoogle();
        return { id: data.id, error: failed.length ? `Saved, but ${failed.length} file(s) didn't upload: ${failed.join(", ")}` : undefined };
      },

      // ---------- offers ----------
      addBid: async (b) => {
        const { data, error } = await sb.from("bids").insert({ report_id: b.reportId, lawyer_id: b.lawyerId, kind: b.kind, fee: b.free ? 0 : b.fee, free: b.free, message: b.message }).select("*").single();
        if (error) return /duplicate/i.test(error.message) ? "You've already sent an offer on this case." : friendly(error.message);
        setBids((p) => [toBid(data), ...p]);
        return null;
      },
      setBidStatus: async (id, status) => {
        setBids((p) => p.map((b) => (b.id === id ? { ...b, status } : b)));
        await sb.from("bids").update({ status }).eq("id", id);
      },

      // ---------- bookings + payments ----------
      book: async (i) => {
        try {
          const out = await api<{ bookingId: string; payUrl?: string }>("book", { method: "POST", body: i });
          track(out.payUrl ? "InitiateCheckout" : "Schedule", { content_category: i.kind });
          if (!out.payUrl && uidRef.current) await loadActivity(uidRef.current, myLawyer);
          return out;
        } catch (e) {
          return { error: (e as Error).message };
        }
      },
      joinCommunity: async (i) => {
        try {
          const out = await api<{ payUrl?: string; active?: boolean; reference?: string }>("community", { method: "POST", body: i });
          if (out.payUrl) track("InitiateCheckout", { content_category: "community" });
          if (out.reference) try { localStorage.setItem(COMMUNITY_REF_KEY, out.reference); } catch { /* private mode */ }
          return out.payUrl ? { payUrl: out.payUrl } : { done: !!out.active };
        } catch (e) {
          return { error: (e as Error).message };
        }
      },
      communityInvite: async () => {
        try {
          const out = await api<{ inviteUrl: string | null }>("community");
          return out.inviteUrl;
        } catch {
          return null;
        }
      },
      communityByRef: async (reference) => {
        try {
          const out = await api<{ active: boolean; inviteUrl: string | null; member?: { name: string; phone: string; expires_at: string | null; reference: string } }>(`community?ref=${encodeURIComponent(reference)}`);
          return { active: out.active, inviteUrl: out.inviteUrl, name: out.member?.name, phone: out.member?.phone, expiresAt: out.member?.expires_at, reference: out.member?.reference };
        } catch {
          return null;
        }
      },
      verifyPayment: async (reference) => {
        try {
          const out = await api<any>("verify", { method: "POST", body: { reference } });
          if (uidRef.current) await loadActivity(uidRef.current, myLawyer);
          return out;
        } catch (e) {
          return { error: (e as Error).message };
        }
      },

      // ---------- chat + sessions ----------
      sendMessage: async (bookingId, text) => {
        const b = bookingsRef.current.find((x) => x.id === bookingId);
        const from = b && b.clientId === session?.user.id ? "client" : "lawyer";
        const temp: Message = { id: "tmp-" + Date.now(), threadId: bookingId, from, text, at: new Date().toISOString() };
        setMessages((p) => [...p, temp]);
        const { data, error } = await sb.from("messages").insert({ booking_id: bookingId, body: text }).select("*").single();
        setMessages((p) => p.map((m) => (m.id === temp.id ? (error ? { ...m, text: m.text + "  ⚠️ not sent" } : { ...m, id: data.id, at: data.created_at }) : m)));
      },
      setMeetLink: async (bookingId, link) => {
        const { error } = await sb.from("bookings").update({ meet_link: link || null }).eq("id", bookingId);
        if (error) return friendly(error.message);
        setBookings((p) => p.map((b) => (b.id === bookingId ? { ...b, meetLink: link || undefined } : b)));
        return null;
      },
      completeBooking: async (bookingId) => {
        await sb.from("bookings").update({ status: "completed" }).eq("id", bookingId);
        setBookings((p) => p.map((b) => (b.id === bookingId ? { ...b, status: "done" } : b)));
      },
      takenSlots: async (lawyerId) => {
        const { data } = await sb.rpc("taken_slots", { lid: lawyerId });
        return new Set(((data as { date: string; time: string }[]) || []).map((r) => `${r.date}|${r.time}`));
      },
      evidenceUrl: async (e) => {
        if (!e.path) return e.preview || null;
        const { data } = await sb.storage.from("evidence").createSignedUrl(e.path, 600);
        return data?.signedUrl || null;
      },
      banks: async () => {
        try {
          return (await api<{ banks: { name: string; code: string }[] }>("payout")).banks;
        } catch {
          return [];
        }
      },
      setupPayout: async (bankCode, bankName, accountNumber) => {
        try {
          const out = await api<{ payoutBank: string; payoutAccountName: string; payoutLast4: string }>("payout", { method: "POST", body: { bankCode, bankName, accountNumber } });
          if (myLawyer) setMyLawyer({ ...myLawyer, payoutReady: true, payoutBank: out.payoutBank, payoutAccountName: out.payoutAccountName, payoutLast4: out.payoutLast4 });
          return null;
        } catch (e) {
          return (e as Error).message;
        }
      },
      support,
      sendSupport: async (text) => {
        if (!session) return "Please sign in first.";
        const temp: SupportMessage = { id: "tmp-" + Date.now(), userId: session.user.id, fromAdmin: false, text, at: new Date().toISOString() };
        setSupport((p) => [...p, temp]);
        const { data, error } = await sb.from("support_messages").insert({ user_id: session.user.id, body: text }).select("*").single();
        if (error) {
          setSupport((p) => p.filter((m) => m.id !== temp.id));
          return friendly(error.message);
        }
        setSupport((p) => p.map((m) => (m.id === temp.id ? toSupport(data) : m)));
        return null;
      },
      markSupportRead: async () => {
        if (!session) return;
        const unread = support.filter((m) => m.fromAdmin && !m.readAt).map((m) => m.id);
        if (!unread.length) return;
        const now = new Date().toISOString();
        setSupport((p) => p.map((m) => (unread.includes(m.id) ? { ...m, readAt: now } : m)));
        await sb.from("support_messages").update({ read_at: now }).in("id", unread);
      },
      replySupport: async (userId, text) => {
        const { error } = await sb.from("support_messages").insert({ user_id: userId, body: text, from_admin: true });
        if (error) return friendly(error.message);
        await sb.from("support_messages").update({ read_at: new Date().toISOString() }).eq("user_id", userId).eq("from_admin", false).is("read_at", null);
        await loadAdminSupport();
        return null;
      },

      pushState: push.state,
      enablePush: push.enable,
      disablePush: push.disable,
      retryPayouts: async () => {
        try {
          await api("payout", { method: "PUT" });
          await loadAdmin();
          return null;
        } catch (e) {
          return (e as Error).message;
        }
      },
      myPayouts,
      googleAdmin: async (action) => {
        try {
          const out = await api<{ ok?: boolean; more?: boolean; configured?: boolean }>("sync", { method: "POST", body: { action } });
          if (out.configured === false) return { configured: false, error: "Google isn't connected yet — add GOOGLE_SCRIPT_URL and GOOGLE_SCRIPT_SECRET in Vercel." };
          return { more: !!out.more };
        } catch (e) {
          return { error: (e as Error).message };
        }
      },
      sendBroadcast: async (b) => {
        try {
          const out = await api<{ sent: number }>("push", { method: "POST", body: { action: "send", ...b } });
          await loadAdmin();
          return { sent: out.sent };
        } catch (e) {
          return { error: (e as Error).message };
        }
      },

      refresh: async () => {
        await loadPublic();
        if (session) await loadUser(session);
      },

      // ---------- admin ----------
      isAdmin,
      admin,
      loadAdmin,
      lawyerState: (l) => l.status || (l.verified ? "approved" : "pending"),
      reviewLawyer: async (id, decision) => {
        const { error } = await sb.from("lawyers").update({ status: decision }).eq("id", id);
        if (error) {
          alert(/photo/i.test(error.message) ? "This lawyer needs a profile photo before you can approve them." : friendly(error.message));
          return;
        }
        if (decision === "approved" && session) sendEmailsNow(session.access_token); // lawyer's founder welcome
        const l = admin?.lawyers.find((x) => x.id === id);
        await adminLog(`${decision === "approved" ? "Approved" : "Rejected"} lawyer ${l?.name || id}`);
        await Promise.all([loadAdmin(), loadPublic()]);
      },
      setSuspended: async (a, on) => {
        await sb.from("profiles").update({ suspended: on }).eq("id", a.id);
        await adminLog(`${on ? "Suspended" : "Restored"} ${a.email}`);
        await loadAdmin();
      },
      setReportHidden: async (id, on) => {
        await sb.from("reports").update({ hidden: on }).eq("id", id);
        await adminLog(`${on ? "Hid" : "Restored"} report ${id}`);
        await loadAdmin();
      },
      licenceUrl: async (lawyerId) => {
        const { data: l } = await sb.from("lawyers").select("licence_path").eq("id", lawyerId).single();
        if (!l?.licence_path) return null;
        const { data } = await sb.storage.from("licences").createSignedUrl(l.licence_path, 600);
        return data?.signedUrl || null;
      },
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, user, directory, extraLawyers, myLawyer, reports, caseBoard, bids, bookings, messages, community, communityInfo, admin, isAdmin, session, support, myPayouts, push.state, push.enable, push.disable, loadAdminSupport]);

  void token;
  return <StoreCtx.Provider value={value}>{children}</StoreCtx.Provider>;
}
