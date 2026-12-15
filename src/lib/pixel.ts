/**
 * Meta Pixel — loads only after the visitor taps "Allow" in Privacy choices (NDPA consent).
 * Events are standard Meta names; no names, emails or report details are ever sent.
 */
const PIXEL_ID = "1695702572204307";
const KEY = "tyche:analytics";
type Fbq = ((...args: unknown[]) => void) & { queue?: unknown[]; loaded?: boolean; version?: string; callMethod?: (...a: unknown[]) => void; push?: unknown };
declare global { interface Window { fbq?: Fbq; _fbq?: Fbq } }

const allowed = () => { try { return localStorage.getItem(KEY) === "yes"; } catch { return false; } };
let loaded = false;

export function loadPixel() {
  if (loaded || typeof window === "undefined" || !allowed()) return;
  loaded = true;
  if (!window.fbq) {
    const n: Fbq = function (...args: unknown[]) { n.callMethod ? n.callMethod(...args) : n.queue!.push(args); } as Fbq;
    n.push = n; n.loaded = true; n.version = "2.0"; n.queue = [];
    window.fbq = n; window._fbq = n;
    const s = document.createElement("script");
    s.async = true; s.src = "https://connect.facebook.net/en_US/fbevents.js";
    document.head.appendChild(s);
  }
  window.fbq!("init", PIXEL_ID);
  window.fbq!("track", "PageView");
}

/** Standard event (PageView, CompleteRegistration, Lead, InitiateCheckout, Purchase…). Silently ignored without consent. */
export function track(event: string, params?: Record<string, string | number>) {
  if (!allowed()) return;
  if (!loaded) loadPixel();
  if (event === "PageView" && !params) { window.fbq?.("track", "PageView"); return; }
  window.fbq?.("track", event, params || {});
}
