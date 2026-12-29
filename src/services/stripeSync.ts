import Stripe from "stripe";
import { query } from "../db/pool.js";

const stripeSecretKey = process.env.STRIPE_SECRET_KEY || "";

export const stripe =
  stripeSecretKey && !stripeSecretKey.includes("replace_me")
    ? new Stripe(stripeSecretKey)
    : null;

function requireStripe(): Stripe {
  if (!stripe) {
    throw new Error("STRIPE_SECRET_KEY is not configured in backend/.env");
  }
  return stripe;
}

function serializeMetadata(limits: Record<string, any>, planId: string): Record<string, string> {
  const meta: Record<string, string> = { plan_id: planId };
  for (const [k, v] of Object.entries(limits || {})) {
    meta[k] = String(v);
  }
  return meta;
}

function parseMetadataToLimits(metadata: Stripe.Metadata | null | undefined): Record<string, any> {
  if (!metadata) return {};
  const parsed: Record<string, any> = {};
  for (const [k, v] of Object.entries(metadata)) {
    if (k === "plan_id") continue;
    if (v === "true") parsed[k] = true;
    else if (v === "false") parsed[k] = false;
    else if (v === "unlimited") parsed[k] = "unlimited";
    else if (!Number.isNaN(Number(v)) && v.trim() !== "") parsed[k] = Number(v);
    else parsed[k] = v;
  }
  return parsed;
}

/**
 * Push all paid subscription_plans from PostgreSQL -> Stripe Products, Prices & Metadata.
 * Creates Products/Prices if missing, or replaces Prices if amount changed.
 */
export async function syncPlansToStripe() {
  const client = requireStripe();
  const { rows: plans } = await query(`SELECT * FROM subscription_plans WHERE is_active = TRUE ORDER BY sort_order ASC`);
  const synced: any[] = [];

  for (const plan of plans) {
    if (plan.id === "free" || plan.monthly_price_cents === 0) continue;

    const metadata = serializeMetadata(plan.limits, plan.id);
    let productId: string | null = plan.stripe_product_id;

    // 1. Create or update Stripe Product with limits metadata
    if (!productId) {
      const product = await client.products.create({
        name: `Astra Academy — ${plan.name}`,
        description: plan.tagline,
        metadata,
      });
      productId = product.id;
    } else {
      await client.products.update(productId, {
        name: `Astra Academy — ${plan.name}`,
        description: plan.tagline,
        metadata,
      });
    }

    // 2. Ensure Monthly Price matches DB
    let monthlyPriceId: string | null = plan.stripe_monthly_price_id;
    let needNewMonthly = !monthlyPriceId;
    if (monthlyPriceId) {
      const existing = await client.prices.retrieve(monthlyPriceId);
      if (existing.unit_amount !== plan.monthly_price_cents || !existing.active) {
        await client.prices.update(monthlyPriceId, { active: false });
        needNewMonthly = true;
      }
    }
    if (needNewMonthly) {
      const newPrice = await client.prices.create({
        product: productId,
        unit_amount: plan.monthly_price_cents,
        currency: plan.currency || "usd",
        recurring: { interval: "month" },
        metadata: { ...metadata, billing_interval: "monthly" },
      });
      monthlyPriceId = newPrice.id;
    }

    // 3. Ensure Annual Price matches DB (billed yearly = annual_monthly_price_cents * 12)
    const annualTotalCents = plan.annual_monthly_price_cents * 12;
    let annualPriceId: string | null = plan.stripe_annual_price_id;
    let needNewAnnual = !annualPriceId;
    if (annualPriceId) {
      const existing = await client.prices.retrieve(annualPriceId);
      if (existing.unit_amount !== annualTotalCents || !existing.active) {
        await client.prices.update(annualPriceId, { active: false });
        needNewAnnual = true;
      }
    }
    if (needNewAnnual) {
      const newAnnual = await client.prices.create({
        product: productId,
        unit_amount: annualTotalCents,
        currency: plan.currency || "usd",
        recurring: { interval: "year" },
        metadata: { ...metadata, billing_interval: "annual" },
      });
      annualPriceId = newAnnual.id;
    }

    await query(
      `UPDATE subscription_plans
       SET stripe_product_id = $1,
           stripe_monthly_price_id = $2,
           stripe_annual_price_id = $3,
           stripe_metadata = $4::jsonb
       WHERE id = $5`,
      [productId, monthlyPriceId, annualPriceId, JSON.stringify(metadata), plan.id]
    );

    synced.push({ id: plan.id, productId, monthlyPriceId, annualPriceId });
  }

  return synced;
}

/**
 * Update a plan's price or limits metadata in PostgreSQL and automatically sync to Stripe.
 */
export async function updatePlanAndSyncStripe(
  planId: string,
  updates: {
    monthlyPriceCents?: number;
    annualMonthlyPriceCents?: number;
    limits?: Record<string, any>;
    features?: string[];
  }
) {
  const existingRes = await query(`SELECT * FROM subscription_plans WHERE id = $1`, [planId]);
  if (existingRes.rowCount === 0) {
    throw new Error(`Plan '${planId}' not found`);
  }
  const existing = existingRes.rows[0];

  const monthly = updates.monthlyPriceCents ?? existing.monthly_price_cents;
  const annual = updates.annualMonthlyPriceCents ?? existing.annual_monthly_price_cents;
  const limits = updates.limits ? { ...existing.limits, ...updates.limits } : existing.limits;
  const features = updates.features ?? existing.features;

  await query(
    `UPDATE subscription_plans
     SET monthly_price_cents = $1,
         annual_monthly_price_cents = $2,
         limits = $3::jsonb,
         features = $4::jsonb
     WHERE id = $5`,
    [monthly, annual, JSON.stringify(limits), JSON.stringify(features), planId]
  );

  if (stripe) {
    await syncPlansToStripe();
  }

  const updated = await query(`SELECT * FROM subscription_plans WHERE id = $1`, [planId]);
  return updated.rows[0];
}

/**
 * Pull active Stripe Products & Prices (with metadata) back into PostgreSQL.
 */
export async function syncPlansFromStripe() {
  const client = requireStripe();
  const products = await client.products.list({ active: true, limit: 20 });
  const updatedIds: string[] = [];

  for (const prod of products.data) {
    const planId = prod.metadata?.plan_id;
    if (!planId) continue;

    const prices = await client.prices.list({ product: prod.id, active: true, limit: 10 });
    const monthlyPrice = prices.data.find((p) => p.recurring?.interval === "month");
    const annualPrice = prices.data.find((p) => p.recurring?.interval === "year");
    const limits = parseMetadataToLimits(prod.metadata);

    await query(
      `UPDATE subscription_plans
       SET stripe_product_id = $1,
           stripe_monthly_price_id = COALESCE($2, stripe_monthly_price_id),
           stripe_annual_price_id = COALESCE($3, stripe_annual_price_id),
           monthly_price_cents = COALESCE($4, monthly_price_cents),
           annual_monthly_price_cents = COALESCE($5, annual_monthly_price_cents),
           limits = CASE WHEN $6::jsonb = '{}'::jsonb THEN limits ELSE $6::jsonb END,
           stripe_metadata = $7::jsonb
       WHERE id = $8`,
      [
        prod.id,
        monthlyPrice?.id || null,
        annualPrice?.id || null,
        monthlyPrice?.unit_amount ?? null,
        annualPrice?.unit_amount ? Math.round(annualPrice.unit_amount / 12) : null,
        JSON.stringify(limits),
        JSON.stringify(prod.metadata || {}),
        planId,
      ]
    );
    updatedIds.push(planId);
  }

  return updatedIds;
}

/**
 * Ensure the user has a Stripe Customer ID, creating one on Stripe if missing.
 */
export async function ensureStripeCustomer(userId: string): Promise<string> {
  const client = requireStripe();
  const userRes = await query(`SELECT id, email, name, stripe_customer_id FROM users WHERE id = $1`, [userId]);
  const user = userRes.rows[0];
  if (!user) throw new Error("User not found");

  if (user.stripe_customer_id) return user.stripe_customer_id;

  const customer = await client.customers.create({
    email: user.email,
    name: user.name,
    metadata: { astra_user_id: user.id },
  },{idempotencyKey:"academy-customer-"+userId});

  await query(`UPDATE users SET stripe_customer_id = $1 WHERE id = $2`, [customer.id, user.id]);
  return customer.id;
}

/**
 * Create a Stripe Checkout Session for a subscription plan.
 */
export async function createCheckoutSession(params: {
  userId: string;
  planId: string;
  interval: "monthly" | "annual";
  successUrl: string;
  cancelUrl: string;
}) {
  const client = requireStripe();
  const planRes = await query(`SELECT * FROM subscription_plans WHERE id = $1`, [params.planId]);
  const plan = planRes.rows[0];
  if (!plan || plan.id === "free") throw new Error("Invalid paid plan selected");

  let priceId =
    params.interval === "annual" ? plan.stripe_annual_price_id : plan.stripe_monthly_price_id;

  if (!priceId) {
    await syncPlansToStripe();
    const refreshed = await query(`SELECT * FROM subscription_plans WHERE id = $1`, [params.planId]);
    priceId =
      params.interval === "annual"
        ? refreshed.rows[0].stripe_annual_price_id
        : refreshed.rows[0].stripe_monthly_price_id;
  }

  if (!priceId) throw new Error("Stripe price ID could not be resolved for plan");

  const customerId = await ensureStripeCustomer(params.userId);
  const metadata = serializeMetadata(plan.limits, plan.id);

  const session = await client.checkout.sessions.create({
    customer: customerId,
    mode: "subscription",
    line_items: [{ price: priceId, quantity: 1 }],
    subscription_data: {
      trial_period_days: plan.id === "starter" ? 3 : undefined,
      metadata: { ...metadata, astra_user_id: params.userId },
    },
    metadata: { astra_user_id: params.userId, plan_id: plan.id, billing_interval: params.interval },
    success_url: params.successUrl,
    cancel_url: params.cancelUrl,
  });

  return { sessionId: session.id, url: session.url };
}

/**
 * Verify & process Stripe webhooks idempotently:
 * - checkout.session.completed
 * - customer.subscription.created / updated / deleted
 * - invoice.paid / invoice.payment_failed
 * - product.updated / price.updated
 */
export async function handleStripeWebhook(rawBody: Buffer, signature: string) {
  const client = requireStripe();
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET || "";
  if (!webhookSecret) throw new Error("STRIPE_WEBHOOK_SECRET is not configured");

  const event = client.webhooks.constructEvent(rawBody, signature, webhookSecret);

  // Idempotency check
  const existing = await query(`SELECT 1 FROM stripe_webhook_events WHERE event_id = $1`, [event.id]);
  if ((existing.rowCount ?? 0) > 0) {
    return { received: true, duplicate: true };
  }

  await query(
    `INSERT INTO stripe_webhook_events (event_id, event_type, payload) VALUES ($1, $2, $3::jsonb)`,
    [event.id, event.type, JSON.stringify(event)]
  );

  switch (event.type) {
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted": {
      const sub = event.data.object as Stripe.Subscription;
      const customerId = typeof sub.customer === "string" ? sub.customer : sub.customer.id;
      const priceItem = sub.items.data[0];
      const priceId = priceItem?.price?.id || null;
      const interval = priceItem?.price?.recurring?.interval === "year" ? "annual" : "monthly";

      // Resolve plan & limits from subscription/price metadata or DB
      const planIdFromMeta = sub.metadata?.plan_id || priceItem?.price?.metadata?.plan_id;
      let planId = planIdFromMeta;
      if (!planId && priceId) {
        const pRes = await query(
          `SELECT id FROM subscription_plans WHERE stripe_monthly_price_id = $1 OR stripe_annual_price_id = $1 LIMIT 1`,
          [priceId]
        );
        planId = pRes.rows[0]?.id || "pro";
      }
      planId = planId || "pro";

      const limitsFromMeta = parseMetadataToLimits(sub.metadata);
      const userRes = await query(`SELECT id FROM users WHERE stripe_customer_id = $1 LIMIT 1`, [customerId]);
      const userId = userRes.rows[0]?.id || sub.metadata?.astra_user_id;

      if (userId) {
        const periodStart = (sub as any).current_period_start
          ? new Date((sub as any).current_period_start * 1000).toISOString()
          : null;
        const periodEnd = (sub as any).current_period_end
          ? new Date((sub as any).current_period_end * 1000).toISOString()
          : null;

        await query(
          `INSERT INTO user_subscriptions
            (user_id, plan_id, stripe_customer_id, stripe_subscription_id, stripe_price_id, billing_interval, status, current_period_start, current_period_end, trial_end, cancel_at_period_end, synced_limits, stripe_metadata)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::jsonb)
           ON CONFLICT (stripe_subscription_id) DO UPDATE SET
             plan_id = EXCLUDED.plan_id,
             stripe_price_id = EXCLUDED.stripe_price_id,
             status = EXCLUDED.status,
             current_period_start = EXCLUDED.current_period_start,
             current_period_end = EXCLUDED.current_period_end,
             cancel_at_period_end = EXCLUDED.cancel_at_period_end,
             synced_limits = EXCLUDED.synced_limits,
             stripe_metadata = EXCLUDED.stripe_metadata`,
          [
            userId,
            planId,
            customerId,
            sub.id,
            priceId,
            interval,
            sub.status,
            periodStart,
            periodEnd,
            sub.trial_end ? new Date(sub.trial_end * 1000).toISOString() : null,
            sub.cancel_at_period_end,
            JSON.stringify(limitsFromMeta),
            JSON.stringify(sub.metadata || {}),
          ]
        );

        const activeTier =
          sub.status === "active" || sub.status === "trialing" ? planId : "free";
        await query(
          `UPDATE users SET subscription_tier = $1, is_trial_active = $2 WHERE id = $3`,
          [activeTier, sub.status === "trialing", userId]
        );
      }
      break;
    }

    case "invoice.paid":
    case "invoice.payment_succeeded":
    case "invoice.payment_failed": {
      const inv = event.data.object as Stripe.Invoice;
      const customerId = typeof inv.customer === "string" ? inv.customer : inv.customer?.id || "";
      const stripeSubId =
        typeof (inv as any).subscription === "string"
          ? (inv as any).subscription
          : (inv as any).subscription?.id || null;

      const userRes = await query(`SELECT id FROM users WHERE stripe_customer_id = $1 LIMIT 1`, [customerId]);
      const userId = userRes.rows[0]?.id || null;

      let localSubId: string | null = null;
      if (stripeSubId) {
        const sRes = await query(`SELECT id FROM user_subscriptions WHERE stripe_subscription_id = $1`, [stripeSubId]);
        localSubId = sRes.rows[0]?.id || null;
      }

      await query(
        `INSERT INTO subscription_invoices
          (user_id, subscription_id, stripe_invoice_id, stripe_customer_id, stripe_subscription_id, amount_due_cents, amount_paid_cents, currency, status, hosted_invoice_url, invoice_pdf_url, period_start, period_end, paid_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
         ON CONFLICT (stripe_invoice_id) DO UPDATE SET
           amount_paid_cents = EXCLUDED.amount_paid_cents,
           status = EXCLUDED.status,
           hosted_invoice_url = EXCLUDED.hosted_invoice_url,
           invoice_pdf_url = EXCLUDED.invoice_pdf_url,
           paid_at = EXCLUDED.paid_at`,
        [
          userId,
          localSubId,
          inv.id,
          customerId,
          stripeSubId,
          inv.amount_due || 0,
          inv.amount_paid || 0,
          inv.currency || "usd",
          inv.status || "open",
          inv.hosted_invoice_url || null,
          inv.invoice_pdf || null,
          inv.period_start ? new Date(inv.period_start * 1000).toISOString() : null,
          inv.period_end ? new Date(inv.period_end * 1000).toISOString() : null,
          inv.status === "paid" ? new Date().toISOString() : null,
        ]
      );
      break;
    }

    case "product.updated":
    case "price.updated": {
      await syncPlansFromStripe();
      break;
    }

    default:
      break;
  }

  return { received: true, eventType: event.type };
}

/**
 * Pull the latest subscription state directly from Stripe for a user (used by Student "Sync" & Superadmin "Sync").
 */
export async function syncUserSubscriptionFromStripe(userId: string): Promise<{
  synced: boolean;
  subscriptionTier: string;
  status: string;
  message: string;
}> {
  const client = requireStripe();
  const userRes = await query<{
    id: string;
    email: string;
    stripe_customer_id: string | null;
    subscription_tier: string;
    enterprise_owner_id: string | null;
  }>(
    `SELECT id, email, stripe_customer_id, subscription_tier, enterprise_owner_id FROM users WHERE id = $1 LIMIT 1`,
    [userId]
  );
  const user = userRes.rows[0];
  if (!user) throw new Error("User not found");

  if (user.enterprise_owner_id) {
    return {
      synced: false,
      subscriptionTier: user.subscription_tier,
      status: "enterprise_member",
      message: "Your seat is managed by your Enterprise holder. Contact your organization admin.",
    };
  }

  let customerId = user.stripe_customer_id;
  if (!customerId) {
    const found = await client.customers.list({ email: user.email, limit: 1 });
    if (found.data[0]) {
      customerId = found.data[0].id;
      await query(`UPDATE users SET stripe_customer_id = $1 WHERE id = $2`, [customerId, user.id]);
    }
  }

  if (!customerId) {
    return {
      synced: true,
      subscriptionTier: user.subscription_tier,
      status: "no_customer",
      message: "No Stripe payment record found yet. If you completed payment, please contact the Admin.",
    };
  }

  const subs = await client.subscriptions.list({ customer: customerId, status: "all", limit: 10 });
  const activeSub = subs.data.find((s) => s.status === "active" || s.status === "trialing");

  if (!activeSub) {
    await query(
      `UPDATE users SET subscription_tier = 'free', is_trial_active = FALSE, trial_ends_at = NULL WHERE id = $1`,
      [user.id]
    );
    return {
      synced: true,
      subscriptionTier: "free",
      status: "none",
      message:
        "No active Stripe subscription found. If you just paid and it is not showing, please contact the Admin.",
    };
  }

  let planId = activeSub.metadata?.plan_id;
  const priceId = activeSub.items.data[0]?.price?.id;
  if (!planId && priceId) {
    const pRes = await query<{ id: string }>(
      `SELECT id FROM subscription_plans WHERE stripe_monthly_price_id = $1 OR stripe_annual_price_id = $1 LIMIT 1`,
      [priceId]
    );
    planId = pRes.rows[0]?.id;
  }
  if (!planId || !["starter", "pro", "enterprise"].includes(planId)) {
    planId = "pro";
  }

  const isTrial = activeSub.status === "trialing";
  const trialEnd = activeSub.trial_end ? new Date(activeSub.trial_end * 1000).toISOString() : null;
  const periodStart = (activeSub as any).current_period_start
    ? new Date((activeSub as any).current_period_start * 1000).toISOString()
    : null;
  const periodEnd = (activeSub as any).current_period_end
    ? new Date((activeSub as any).current_period_end * 1000).toISOString()
    : null;

  await query(
    `INSERT INTO user_subscriptions
      (user_id, plan_id, stripe_subscription_id, stripe_customer_id, stripe_price_id, billing_interval, status, current_period_start, current_period_end, cancel_at_period_end)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     ON CONFLICT (stripe_subscription_id) DO UPDATE SET
       plan_id = EXCLUDED.plan_id,
       status = EXCLUDED.status,
       current_period_start = EXCLUDED.current_period_start,
       current_period_end = EXCLUDED.current_period_end,
       cancel_at_period_end = EXCLUDED.cancel_at_period_end`,
    [
      user.id,
      planId,
      activeSub.id,
      customerId,
      priceId || null,
      activeSub.items.data[0]?.price?.recurring?.interval === "year" ? "annual" : "monthly",
      activeSub.status,
      periodStart,
      periodEnd,
      Boolean(activeSub.cancel_at_period_end),
    ]
  );

  await query(
    `UPDATE users SET subscription_tier = $1, is_trial_active = $2, trial_ends_at = $3 WHERE id = $4`,
    [planId, isTrial, trialEnd, user.id]
  );

  return {
    synced: true,
    subscriptionTier: planId,
    status: activeSub.status,
    message: `Subscription synced! Active plan: ${planId.toUpperCase()}.`,
  };
}
