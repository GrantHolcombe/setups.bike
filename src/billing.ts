// Calls to the plan and billing endpoints. Requests are kept "simple" (no custom headers,
// text body) so the browser doesn't need a CORS preflight, like the app's other calls.
export const API_BASE = 'https://l7s3m81i09.execute-api.us-west-1.amazonaws.com/test';

export type BillingInterval = 'month' | 'year';

export interface IAccount {
  plan: 'free' | 'pro';
  planSource: 'stripe' | 'apple' | 'google' | 'comp' | null;
  planStatus: string | null;
  interval: BillingInterval | null;
  renewsAt: string | null;
  cancelAtPeriodEnd: boolean;
  canManageBilling: boolean;
  bikes: number;
  //false while Pro is still being rolled out to this user: no limit, no Go Pro
  billingEnabled: boolean;
  bikeLimit: number | null;
  canAddBike: boolean;
  //news and offers by email; null = never asked (the app shows a one-time prompt)
  marketingEmails?: boolean | null;
}

export class ApiError extends Error {
  constructor(public status: number, public code: string | undefined, message: string) {
    super(message);
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}/${path}`, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, body.code, body.error || `Request failed (${res.status})`);
  return body as T;
}

// Input goes in the body, never the URL: addresses end up in access logs, and the token signs in.
export const post = <T>(path: string, body: Record<string, unknown>, init?: RequestInit) =>
  call<T>(path, { ...init, method: 'POST', body: JSON.stringify(body) });

// What to tell the rider: the API's own message for a refused request, the fallback for a server
// error or no connection (their messages are for logs, not people).
export const errorText = (err: unknown, fallback: string) =>
  err instanceof ApiError && err.status < 500 ? err.message : fallback;

export const getAccount = (token: string) => post<IAccount>('account', { token });

// Both return a Stripe URL; the caller sends the browser there.
export const startCheckout = (token: string, interval: BillingInterval) =>
  call<{ url: string }>('checkout', { method: 'POST', body: JSON.stringify({ token, interval }) });

export const openBillingPortal = (token: string) =>
  call<{ url: string }>('portal', { method: 'POST', body: JSON.stringify({ token }) });

export const PRICES = {
  month: { amount: '$2.99', label: '$2.99 / month', detail: 'Billed monthly' },
  year: { amount: '$24', label: '$24 / year', detail: 'Save 33% vs monthly' },
};

// The auto-renewal terms shown right above the plan buttons (California's automatic renewal law
// wants them clear and next to the button): that Pro renews, how often, at what price, that there's
// no minimum term, and how to cancel. The welcome email from stripeWebhook says the same.
export const renewalTerms = () =>
  `Pro renews automatically until you cancel: every year at ${PRICES.year.amount} on the yearly plan, ` +
  `or every month at ${PRICES.month.amount} on the monthly plan. No minimum term. Cancel anytime from ` +
  `Manage Subscription in the menu; you keep Pro until the end of the period you've paid for.`;
