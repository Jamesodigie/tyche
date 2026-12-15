/**
 * Meta Pixel events. The pixel itself is loaded in index.html (runs for every visitor);
 * this just reports the moments that matter. No names, emails or report details are ever sent.
 */
type Fbq = (...args: unknown[]) => void;
declare global { interface Window { fbq?: Fbq } }

/** Standard event (PageView, CompleteRegistration, Lead, InitiateCheckout, Purchase…). */
export function track(event: string, params?: Record<string, string | number>) {
  if (typeof window === "undefined" || !window.fbq) return;
  if (event === "PageView" && !params) { window.fbq("track", "PageView"); return; }
  window.fbq("track", event, params || {});
}
