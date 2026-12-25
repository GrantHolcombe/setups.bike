// POST /stripeWebhook   (called by Stripe, not the app)
// Keeps app_user's plan in step with the user's Stripe subscription.
//
// Safety rules:
//   - Every event's Stripe-Signature is checked against the raw body with
//     STRIPE_WEBHOOK_SECRET. Anything that fails is rejected with 400.
//   - Each event id is recorded in stripe_event in the same transaction as the update,
//     so a repeated delivery is ignored and a failed one is retried by Stripe.
//   - The subscription is always re-read from Stripe instead of trusting the event's copy,
//     so events arriving out of order can't leave a stale plan behind. Events for the same
//     subscription take turns (a lock taken before that read), and so do events for the same user.
//
// A new subscriber (checkout.session.completed that turns Pro on) also gets one welcome email
// through Resend with the plan, price, renewal interval, next renewal date and how to cancel
// (California's automatic renewal law asks for an acknowledgment the buyer can keep). It's sent
// after COMMIT; a failure is logged and never fails the webhook, since a retry would be a
// duplicate anyway. Env: RESEND_API_KEY (without it the email is skipped), optional
// BILLING_EMAIL_FROM.
const { Client } = require("pg");
const Stripe = require("stripe");

const json = (statusCode, body) => ({
  statusCode,
  body: JSON.stringify(body),
  headers: { "Content-Type": "application/json" }
});

// One database connection per warm Lambda container, reused across calls instead of opening a
// new one every time (saves ~100-200 ms per request). Handlers still call connect()/end() as
// before: connect() reuses the open connection (checking it with a quick SELECT 1 if it has been
// idle for a minute, e.g. Neon paused or the container was frozen), and end() keeps it open.
// A connection-level error marks it broken so the next call reconnects; a query is never retried.
let shared = null;
let lastUsed = 0;
const IDLE_CHECK_MS = 60_000;
const isConnectionError = (err) => !err || !err.code || /^(08|57P0)/.test(err.code) ||
  ["ECONNRESET", "EPIPE", "ETIMEDOUT", "ECONNREFUSED"].includes(err.code);

async function openShared() {
  const c = new Client({
    host: process.env.NEON_HOSTNAME,
    user: process.env.NEON_USERNAME,
    password: process.env.NEON_PASSWORD,
    database: process.env.NEON_DATABASE,
    keepAlive: true
  });
  c.on("error", () => { c.broken = true; }); // the socket died while idle
  await c.connect();
  shared = c;
}

const newClient = () => ({
  async connect() {
    if (shared && !shared.broken && Date.now() - lastUsed > IDLE_CHECK_MS) {
      try {
        await Promise.race([
          shared.query("SELECT 1"),
          new Promise((_, reject) => setTimeout(() => reject(new Error("idle check timed out")), 2000))
        ]);
      } catch {
        shared.broken = true;
      }
    }
    if (!shared || shared.broken) {
      if (shared) shared.end().catch(() => {});
      shared = null;
      await openShared();
    }
    lastUsed = Date.now();
  },
  async query(...args) {
    try {
      return await shared.query(...args);
    } catch (err) {
      if (isConnectionError(err)) shared.broken = true;
      throw err;
    } finally {
      lastUsed = Date.now();
    }
  },
  async end() {
    // keep the connection for the next call on this container
  }
});

// Statuses that keep Pro. past_due keeps it while Stripe retries the card; if every retry
// fails, Stripe cancels the subscription and the deleted event moves the user to Free.
const PRO_STATUSES = new Set(["active", "trialing", "past_due"]);

const HANDLED = new Set([
  "checkout.session.completed",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "invoice.paid",
  "invoice.payment_failed"
]);

const header = (headers, name) => {
  const key = Object.keys(headers || {}).find((k) => k.toLowerCase() === name);
  return key ? headers[key] : undefined;
};

// Works with both older (invoice.subscription) and newer (invoice.parent...) API shapes.
const subscriptionIdFrom = (event) => {
  const o = event.data.object;
  if (event.type.startsWith("customer.subscription.")) return o.id;
  if (event.type === "checkout.session.completed") return o.subscription;
  if (event.type.startsWith("invoice.")) {
    return o.subscription || o.parent?.subscription_details?.subscription || null;
  }
  return null;
};

const BILLING_FROM = process.env.BILLING_EMAIL_FROM || "Setups.Bike <billing@mail.setups.bike>";
const SITE = "https://setups.bike";
const SUPPORT = "support@setups.bike";

// $24, $2.99, or 24.00 CAD for anything but US dollars.
const money = (cents, currency = "usd") => {
  if (currency.toLowerCase() !== "usd") return `${(cents / 100).toFixed(2)} ${currency.toUpperCase()}`;
  return cents % 100 === 0 ? `$${cents / 100}` : `$${(cents / 100).toFixed(2)}`;
};

// The acknowledgment after someone subscribes. Plain text, so Resend's click tracking (on for
// mail.setups.bike) leaves the links alone. The amount is Stripe's, so it's what will be charged.
function proWelcomeEmail({ email, firstName, interval, cents, currency, renewsAt }) {
  const period = interval === "year" ? "year" : "month";
  const charge = Number.isInteger(cents) ? ` at ${money(cents, currency || "usd")}` : "";
  const renew = renewsAt
    ? ` Your next renewal is on ${renewsAt.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" })}.`
    : "";
  return {
    from: BILLING_FROM,
    to: [email],
    subject: "You're on Setups.Bike Pro",
    text:
      `${firstName ? `Hi ${firstName},\n\n` : ""}` +
      "Thanks for going Pro. Unlimited bikes, multiple saved setups, ride notes and sharing are on now.\n\n" +
      `Your plan: Setups.Bike Pro, billed every ${period}. It renews automatically every ${period}${charge} ` +
      `until you cancel. There's no minimum term.${renew}\n\n` +
      "To cancel: in Setups.Bike, open the menu and choose Manage Subscription, then cancel there. " +
      "You keep Pro until the end of the period you've paid for, and you won't be charged again.\n\n" +
      `Terms: ${SITE}/terms.html\n` +
      `Refunds and cancellation: ${SITE}/refunds.html\n` +
      "Receipts for each payment come from Stripe.\n\n" +
      `Questions? Write to ${SUPPORT}.\n`
  };
}

async function sendProWelcome(details) {
  const key = process.env.RESEND_API_KEY;
  if (!key) return "skipped (no RESEND_API_KEY)";
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      "User-Agent": "setups-bike/1.0" // Resend rejects requests without one
    },
    body: JSON.stringify(proWelcomeEmail(details))
  });
  if (!res.ok) throw new Error(`Resend ${res.status} ${(await res.text()).slice(0, 200)}`);
  return "sent";
}

// current_period_end moved from the subscription to its items in newer API versions.
const periodEnd = (sub) => sub.current_period_end || sub.items?.data?.[0]?.current_period_end || null;

// Returns what the welcome email needs when the user is now Pro through this subscription,
// otherwise null.
async function syncSubscription(stripe, db, subscriptionId, hintUserId) {
  // Held until COMMIT. Without it, a slower request could read the subscription first and save it last.
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [subscriptionId]);
  const sub = await stripe.subscriptions.retrieve(subscriptionId);
  const customerId = typeof sub.customer === "string" ? sub.customer : sub.customer.id;

  // Find the user: by customer id first, then the app_user_id we put on the checkout.
  let { rows } = await db.query(
    "SELECT app_user_id, stripe_subscription_id, plan_source, email_address, first_name FROM app_user WHERE stripe_customer_id = $1 FOR UPDATE",
    [customerId]
  );
  if (rows.length === 0) {
    const id = Number(hintUserId || sub.metadata?.app_user_id);
    if (Number.isInteger(id)) {
      ({ rows } = await db.query(
        "SELECT app_user_id, stripe_subscription_id, plan_source, email_address, first_name FROM app_user WHERE app_user_id = $1 FOR UPDATE",
        [id]
      ));
    }
  }
  if (rows.length === 0) {
    console.warn("No user for subscription", sub.id, "customer", customerId);
    return null;
  }
  const user = rows[0];

  // Comped accounts (free Pro, set by hand) are never changed by Stripe.
  if (user.plan_source === "comp") {
    console.log("Ignoring subscription", sub.id, "for comped user", user.app_user_id);
    return null;
  }

  // An old, finished subscription mustn't overwrite a newer one.
  if (user.stripe_subscription_id && user.stripe_subscription_id !== sub.id && !PRO_STATUSES.has(sub.status)) {
    console.log("Ignoring old subscription", sub.id, "for user", user.app_user_id);
    return null;
  }

  const isPro = PRO_STATUSES.has(sub.status);
  const end = periodEnd(sub);
  await db.query(
    `UPDATE app_user SET
        plan = $2,
        plan_source = 'stripe',
        plan_status = $3,
        plan_interval = $4,
        plan_renews_at = $5,
        plan_cancel_at_period_end = $6,
        plan_updated_at = now(),
        stripe_customer_id = $7,
        stripe_subscription_id = $8
      WHERE app_user_id = $1`,
    [
      user.app_user_id,
      isPro ? "pro" : "free",
      sub.status,
      sub.items?.data?.[0]?.price?.recurring?.interval || null,
      end ? new Date(end * 1000) : null,
      Boolean(sub.cancel_at_period_end || sub.cancel_at),
      customerId,
      sub.id
    ]
  );
  console.log("user", user.app_user_id, "->", isPro ? "pro" : "free", `(${sub.status})`);
  if (!isPro) return null;
  const price = sub.items?.data?.[0]?.price || {};
  return {
    userId: user.app_user_id,
    email: user.email_address,
    firstName: user.first_name,
    interval: price.recurring?.interval || null,
    cents: price.unit_amount,
    currency: price.currency,
    renewsAt: end ? new Date(end * 1000) : null
  };
}

exports.handler = async (event) => {
  if (!process.env.STRIPE_SECRET_KEY || !process.env.STRIPE_WEBHOOK_SECRET) {
    console.error("Stripe env vars are not set");
    return json(500, { error: "not configured" });
  }
  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

  const raw = event.isBase64Encoded ? Buffer.from(event.body || "", "base64") : event.body || "";
  let stripeEvent;
  try {
    stripeEvent = stripe.webhooks.constructEvent(
      raw,
      header(event.headers, "stripe-signature"),
      process.env.STRIPE_WEBHOOK_SECRET
    );
  } catch (err) {
    console.warn("Rejected webhook:", err.message);
    return json(400, { error: "bad signature" });
  }

  if (!HANDLED.has(stripeEvent.type)) return json(200, { ignored: stripeEvent.type });

  const db = newClient();
  try {
    await db.connect();
    await db.query("BEGIN");
    const seen = await db.query(
      "INSERT INTO stripe_event (event_id, event_type) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING 1",
      [stripeEvent.id, stripeEvent.type]
    );
    if (seen.rowCount === 0) {
      await db.query("ROLLBACK");
      return json(200, { duplicate: stripeEvent.id });
    }

    const subscriptionId = subscriptionIdFrom(stripeEvent);
    let welcome = null;
    if (subscriptionId) {
      const completed = stripeEvent.type === "checkout.session.completed";
      const hint = completed ? stripeEvent.data.object.client_reference_id : null;
      const synced = await syncSubscription(stripe, db, subscriptionId, hint);
      // Only the completed checkout sends the welcome, and a repeat delivery is a duplicate
      // above, so each subscriber gets it once.
      if (completed && synced) welcome = synced;
    }
    await db.query("COMMIT");
    console.log("handled", stripeEvent.type, stripeEvent.id);
    if (welcome) {
      try {
        console.log("Pro welcome for user", welcome.userId, await sendProWelcome(welcome));
      } catch (err) {
        console.error("Pro welcome email failed for user", welcome.userId, String(err));
      }
    }
    return json(200, { received: true });
  } catch (err) {
    await db.query("ROLLBACK").catch(() => {});
    console.error("Webhook failed, Stripe will retry:", stripeEvent.type, stripeEvent.id, err);
    return json(500, { error: "processing failed" });
  } finally {
    await db.end().catch(() => {});
  }
};

// For tests.
exports._test = { money, proWelcomeEmail };
