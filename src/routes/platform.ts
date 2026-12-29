import { Router, type RequestHandler } from "express"
import { z } from "zod"
import { query, pool } from "../db/pool.js"
import { stripe, ensureStripeCustomer } from "../services/stripeSync.js"
import { requireAuth, requireRole } from "../middleware/auth.js"
import bcrypt from "bcryptjs"
export const platform = Router()
export async function issue(uid: string, course: unknown) {
  return (
    await query(
      `insert into certificates(credential_id,user_id,course_id,course_title,student_name,instructor_name,skills)
 select gen_random_uuid()::text,u.id,c.id,c.title,u.name,coalesce(c.instructor->>'name',''),c.skills
 from courses c join enrollments e on e.course_id=c.id join users u on u.id=e.user_id
 where e.user_id=$1 and c.id=$2 and c.is_published
 and exists(select 1 from course_lessons where course_id=c.id)
 and not exists(select 1 from course_lessons l where l.course_id=c.id and not exists(select 1 from lesson_progress p where p.user_id=u.id and p.course_id=c.id and p.lesson_id=l.id))
 and not exists(select 1 from lms_quizzes q where q.course_id=c.id and q.is_final_assessment and q.is_published and not exists(select 1 from lms_quiz_attempts a where a.user_id=u.id and a.quiz_id=q.id and a.passed))
 on conflict(user_id,course_id) do update set course_title=excluded.course_title returning *`,
      [uid, course],
    )
  ).rows[0]
}
const run = (fn: RequestHandler): RequestHandler => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next)
}
const root = () =>
  new URL(process.env.FRONTEND_URL || "http://localhost:3001").origin
const active = "status='active' and until_at>now()"
const products =
  "select id,name,amount,description from platform_products order by amount"
const admin = requireRole("admin")
const student = requireRole("student")
export async function reconcile(id: string, owner?: string) {
  if (!stripe) throw Error("Billing unavailable")
  const client = await pool.connect()
  try {
    await client.query("BEGIN")
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [id])
    const sub = await stripe.subscriptions.retrieve(id)
    const { academyUser, product } = sub.metadata
    if (academyUser && product && (!owner || owner === academyUser)) {
      const item: any = sub.items.data[0]
      const customer =
        typeof sub.customer === "string" ? sub.customer : sub.customer.id
      const period = item.current_period_end ?? (sub as any).current_period_end
      const valid =
        item.price.currency === "inr" &&
        item.price.recurring?.interval === "month" &&
        item.price.recurring?.interval_count === 1 &&
        sub.items.data.length === 1 &&
        item.quantity === 1
      const update = await client.query(
        `insert into platform_memberships(user_id,product,subscription_id,status,until_at,cancel_pending)
 select u.id,p.id,$3,case when $8 and p.amount=$9 then $4 else 'invalid' end,to_timestamp($5),$6
 from users u cross join platform_products p where u.id=$1 and u.stripe_customer_id=$7 and p.id=$2
 on conflict(user_id,product) do update set subscription_id=excluded.subscription_id,status=excluded.status,until_at=excluded.until_at,cancel_pending=excluded.cancel_pending,updated_at=now()
 where platform_memberships.subscription_id=excluded.subscription_id or
 (excluded.status='active' and platform_memberships.status in ('canceled','incomplete_expired','pending')) returning user_id`,
        [
          academyUser,
          product,
          id,
          sub.status,
          period,
          sub.cancel_at_period_end,
          customer,
          valid,
          item.price.unit_amount,
        ],
      )
      if (update.rowCount && product === "learn")
        await client.query(
          `update users set subscription_tier=case when exists(select 1 from platform_memberships where user_id=$1 and product='learn' and ${active}) then 'pro' else 'free' end,is_trial_active=false where id=$1`,
          [academyUser],
        )
    }
    await client.query("COMMIT")
  } catch (e) {
    await client.query("ROLLBACK")
    throw e
  } finally {
    client.release()
  }
}
export async function webhook(body: Buffer, sig: string) {
  if (!stripe || !process.env.STRIPE_WEBHOOK_SECRET)
    throw Error("Webhook unavailable")
  const event = stripe.webhooks.constructEvent(
    body,
    sig,
    process.env.STRIPE_WEBHOOK_SECRET,
  )
  const obj: any = event.data.object
  if (
    event.type.startsWith("customer.subscription.") &&
    obj.metadata?.academyUser
  )
    await reconcile(obj.id)
  if (
    event.type === "checkout.session.completed" &&
    obj.subscription &&
    obj.metadata?.academyUser
  )
    await reconcile(obj.subscription)
  return { received: true }
}
platform.get(
  "/subscription/plans",
  run(async (_, res) => {
    res.json({ success: true, data: (await query(products)).rows })
  }),
)
platform.get(
  "/me/billing",
  requireAuth,
  run(async (req, res) => {
    const id = req.user!.id
    const memberships = (
      await query(
        `select product,status,until_at,cancel_pending,(${active}) as active from platform_memberships where user_id=$1`,
        [id],
      )
    ).rows
    const ad = (
      await query(
        "select headline,copy,target,state from platform_ads where user_id=$1",
        [id],
      )
    ).rows[0]
    res.json({ memberships, ad, plans: (await query(products)).rows })
  }),
)
platform.post(
  "/subscription/checkout",
  requireAuth,
  student,
  run(async (req, res) => {
    const id = req.user!.id
    const product = req.body.planId
    const p = (await query(products)).rows.find((p) => p.id === product)
    if (!p || !stripe || (req.body.interval && req.body.interval !== "monthly"))
      return res.status(400).json({ message: "Monthly checkout unavailable" })
    const existing = (
      await query(
        "select status from platform_memberships where user_id=$1 and product=$2",
        [id, product],
      )
    ).rows[0]
    if (
      existing &&
      !["canceled", "incomplete_expired"].includes(existing.status)
    )
      return res
        .status(409)
        .json({ message: "Manage your existing subscription in Billing." })
    const customer = await ensureStripeCustomer(id)
    const open = await stripe.checkout.sessions.list({
      customer,
      status: "open",
      limit: 100,
    })
    const previous = open.data.find(
      (s) => s.metadata?.product === product && s.metadata?.academyUser === id,
    )
    const metadata = { academyUser: id, product }
    const session =
      previous ||
      (await stripe.checkout.sessions.create(
        {
          customer,
          mode: "subscription",
          metadata,
          subscription_data: { metadata },
          line_items: [
            {
              quantity: 1,
              price_data: {
                currency: "inr",
                unit_amount: p.amount,
                product_data: { name: p.name },
                recurring: { interval: "month" },
              },
            },
          ],
          success_url:
            root() + "/subscription/?session_id={CHECKOUT_SESSION_ID}",
          cancel_url: root() + "/subscription/?canceled=1",
        },
        {
          idempotencyKey:
            id + ":" + product + ":" + Math.floor(Date.now() / 60000),
        },
      ))
    res.json({ success: true, url: session.url, sessionId: session.id })
  }),
)
platform.post(
  "/me/confirm",
  requireAuth,
  run(async (req, res) => {
    if (!stripe || !/^cs_[\w]+$/.test(req.body.session || ""))
      return res.sendStatus(400)
    const s = await stripe.checkout.sessions.retrieve(req.body.session)
    if (
      s.metadata?.academyUser !== req.user!.id ||
      s.customer !== req.user!.stripeCustomerId
    )
      return res.sendStatus(404)
    if (s.payment_status !== "paid" || typeof s.subscription !== "string")
      return res
        .status(409)
        .json({ message: "Payment is still pending. Refresh to check again." })
    await reconcile(s.subscription, req.user!.id)
    res.json({ success: true })
  }),
)
platform.post(
  "/me/renewal",
  requireAuth,
  run(async (req, res) => {
    const row = (
      await query(
        "select subscription_id from platform_memberships where user_id=$1 and product=$2 and status='active'",
        [req.user!.id, req.body.product],
      )
    ).rows[0]
    if (!row || !stripe || typeof req.body.cancel !== "boolean")
      return res.sendStatus(400)
    await stripe.subscriptions.update(row.subscription_id, {
      cancel_at_period_end: req.body.cancel,
    })
    await reconcile(row.subscription_id, req.user!.id)
    res.json({ success: true })
  }),
)
platform.post(
  "/me/ad",
  requireAuth,
  student,
  run(async (req, res) => {
    const result = z
      .object({
        headline: z.string().trim().min(3).max(70),
        copy: z.string().trim().min(5).max(180),
        target: z.string().url().max(500).startsWith("https://"),
      })
      .safeParse(req.body)
    if (!result.success)
      return res
        .status(400)
        .json({ message: "Enter a title, description and valid HTTPS link." })
    const { headline, copy, target } = result.data
    const saved = await query(
      `insert into platform_ads(user_id,headline,copy,target) select user_id,$2,$3,$4 from platform_memberships where user_id=$1 and product='ad' and ${active}
 on conflict(user_id) do update set headline=$2,copy=$3,target=$4,state='pending',updated_at=now()`,
      [req.user!.id, headline, copy, target],
    )
    if (!saved.rowCount)
      return res
        .status(403)
        .json({ message: "An active ad subscription is required." })
    res.json({ success: true })
  }),
)
platform.get(
  "/sponsor",
  run(async (_, res) => {
    res.json(
      (
        await query(
          `select headline,copy,target from platform_ads join platform_memberships using(user_id) join users on users.id=user_id where state='approved' and product='ad' and users.status='active' and platform_memberships.status='active' and until_at>now() order by random() limit 1`,
        )
      ).rows[0] || null,
    )
  }),
)
platform.get(
  "/admin/platform",
  requireAuth,
  admin,
  run(async (_, res) => {
    const ads = (
      await query(
        "select a.*,u.email from platform_ads a join users u on u.id=a.user_id order by a.updated_at desc",
      )
    ).rows
    const orders = (
      await query(
        "select m.*,p.name,p.amount,u.email from platform_memberships m join platform_products p on p.id=m.product join users u on u.id=m.user_id order by m.updated_at desc",
      )
    ).rows
    const counts = (
      await query(
        "select (select count(*) from users where role_id='student') students,(select count(*) from courses where is_published) courses,(select count(*) from lesson_progress) lessons,(select count(*) from certificates) certificates",
      )
    ).rows[0]
    res.json({ ads, orders, counts })
  }),
)
platform.patch(
  "/admin/ad",
  requireAuth,
  admin,
  run(async (req, res) => {
    const { state, id, updated } = req.body
    if (!["approved", "rejected"].includes(state)) return res.sendStatus(400)
    const result = await query(
      "update platform_ads set state=$2 where user_id=$1 and date_trunc('milliseconds',updated_at)=$3::timestamptz",
      [id, state, updated],
    )
    if (!result.rowCount)
      return res
        .status(409)
        .json({ message: "This ad changed. Reload before reviewing." })
    res.json({ success: true })
  }),
)
platform.patch(
  "/me/profile",
  requireAuth,
  run(async (req, res) => {
    const result = z
      .object({
        name: z.string().trim().min(2).max(80),
        title: z.string().trim().max(100),
        current: z.string().optional(),
        password: z.string().min(8).max(72).optional(),
      })
      .safeParse(req.body)
    if (!result.success)
      return res
        .status(400)
        .json({ message: "Check your name, title and password length." })
    const { name, title, current, password } = result.data
    const uid = req.user!.id
    if (
      password &&
      !(await bcrypt.compare(
        current || "",
        (
          await query("select password_hash from users where id=$1", [uid])
        ).rows[0].password_hash,
      ))
    )
      return res.status(400).json({ message: "Current password is incorrect." })
    await query(
      "update users set name=$2,title=$3,avatar=$4,password_hash=coalesce($5,password_hash) where id=$1",
      [
        uid,
        name,
        title,
        name.slice(0, 2).toUpperCase(),
        password ? await bcrypt.hash(password, 12) : null,
      ],
    )
    res.json({ success: true })
  }),
)
platform.get(
  "/me/learning",
  requireAuth,
  run(async (req, res) => {
    const args = [req.user!.id]
    const courses = (
      await query(
        `select c.id,c.title,c.category_label category,e.last_accessed_at, count(l.id)::int total,count(lp.id)::int done,
 coalesce(max(l.id) filter(where l.id=e.last_lesson_id and lp.id is null),(array_agg(l.id order by m.sort_order,l.sort_order) filter(where lp.id is null))[1]) next
 from enrollments e join courses c on c.id=e.course_id left join course_modules m on m.course_id=c.id left join course_lessons l on l.module_id=m.id
 left join lesson_progress lp on lp.lesson_id=l.id and lp.user_id=e.user_id where e.user_id=$1 and c.is_published group by c.id,e.id order by e.last_accessed_at desc nulls last,e.enrolled_at desc`,
        args,
      )
    ).rows
    const rewards = (
      await query(
        "select a.*,ua.unlocked_at from achievements a left join user_achievements ua on ua.achievement_id=a.id and ua.user_id=$1 order by ua.unlocked_at desc nulls last,a.sort_order",
        args,
      )
    ).rows
    const certificates = (
      await query(
        "select course_id,course_title,credential_id,issued_at from certificates where user_id=$1 order by issued_at desc",
        args,
      )
    ).rows
    const points = (
      await query(
        "select kind,points,created_at from platform_points where user_id=$1 and points>0 order by created_at desc limit 8",
        args,
      )
    ).rows
    const stats = (
      await query(
        "select xp,case when exists(select 1 from platform_activity where user_id=$1 and day>=current_date-1) then streak else 0 end streak,(select count(*) from lesson_progress where user_id=$1) lessons,(select count(*) from user_dsa_progress where user_id=$1 and is_solved) solved from users where id=$1",
        args,
      )
    ).rows[0]
    res.json({ courses, rewards, certificates, points, stats })
  }),
)
export const paid: RequestHandler = (req, res, next) => {
  if (req.user?.role === "admin" || req.user?.subscriptionTier === "pro") next()
  else
    res
      .status(402)
      .json({
        message: "Join All-access to continue.",
        reason: "subscription_required",
      })
}
export const lesson: RequestHandler = run(async (req, res, next) => {
  const result = await query(
    `select 1 from enrollments e join course_lessons l on l.course_id=e.course_id join courses c on c.id=e.course_id where e.user_id=$1 and e.course_id=$2 and l.id=$3 and c.is_published`,
    [
      req.user!.id,
      req.params.courseId,
      req.params.lessonId || req.body.lessonId,
    ],
  )
  if (!result.rowCount)
    return res.status(403).json({ message: "Enroll in this course first." })
  next()
})
