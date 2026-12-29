import { practice } from "./routes/practice.js"
import { platform, paid, lesson, webhook, issue } from "./routes/platform.js"
import express, { Request, Response } from "express"
import cors from "cors"
import helmet from "helmet"
import cookieParser from "cookie-parser"
import rateLimit from "express-rate-limit"
import bcrypt from "bcryptjs"
import crypto from "crypto"
import dotenv from "dotenv"
import { z } from "zod"
import { pool, query, checkDbHealth } from "./db/pool.js"
import { lmsRouter } from "./routes/lms.js"
import { badgesRouter } from "./routes/badges.js"
import {
  optionalAuth,
  requireAuth,
  requireRole,
  signAccessToken,
  signRefreshToken,
  hasTierAccess,
  TIER_RANK,
  SubscriptionTier,
} from "./middleware/auth.js"
import {
  syncPlansToStripe,
  syncPlansFromStripe,
  updatePlanAndSyncStripe,
  createCheckoutSession,
  handleStripeWebhook,
  syncUserSubscriptionFromStripe,
} from "./services/stripeSync.js"
import { runDsaTests } from "./services/codeRunner.js"

dotenv.config()

const app = express()
const PORT = Number(process.env.PORT) || 5000

// ================= 1. SECURITY & RATE LIMITING =================
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: "cross-origin" },
  }),
)
const allowedOrigins = new Set([
  process.env.FRONTEND_URL || "http://localhost:3000",
  "http://localhost:3000",
  "http://localhost:3001",
  "http://localhost:5173",
  "http://127.0.0.1:3000",
  "http://127.0.0.1:3001",
])
app.use(
  cors({
    origin: (origin, callback) => {
      if (
        !origin ||
        allowedOrigins.has(origin) ||
        /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)
      ) {
        callback(null, true)
      } else {
        callback(new Error(`CORS blocked for origin: ${origin}`))
      }
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  }),
)
app.options("*", cors())
app.use(cookieParser())

const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many requests, please slow down." },
})

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 25,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many auth attempts. Try again in 15 minutes.",
  },
})

app.use("/api", globalLimiter)

// Stripe Webhook MUST receive raw body BEFORE express.json()
app.post(
  "/api/stripe/webhook",
  express.raw({ type: "application/json" }),
  async (req: Request, res: Response) => {
    try {
      const sig = req.headers["stripe-signature"]
      if (!sig || typeof sig !== "string") {
        res
          .status(400)
          .json({ success: false, message: "Missing stripe-signature header" })
        return
      }
      const result = await webhook(req.body as Buffer, sig)
      res.json(result)
    } catch (err: any) {
      console.error("Stripe webhook error:", err.message)
      res.status(400).json({ success: false, message: err.message })
    }
  },
)

app.use(express.json({ limit: "2mb" }))
app.use("/api", (_, res, next) => {
  res.set("Cache-Control", "private, no-store")
  next()
})
app.use("/api/admin", requireAuth, requireRole("admin"))
app.get("/api/catalog/summary", async (_, res) => {
  res.json(
    (
      await query(
        "select (select count(*)::int from courses where is_published) courses,(select count(*)::int from users where role_id='student' and status='active') learners,(select count(*)::int from dsa_problems) problems,(select count(*)::int from course_lessons l join courses c on c.id=l.course_id where c.is_published) lessons",
      )
    ).rows[0],
  )
})
app.use("/api", platform)
app.use("/api", practice)
app.use(
  ["/api/credentials/:id", "/api/certificates/verify/:id"],
  requireAuth,
  async (req, res, next) => {
    if (req.user!.role === "admin") {
      next()
      return
    }
    const owner = await query(
      "select 1 from issued_credentials where upper(credential_id)=upper($1) and user_id=$2 union all select 1 from certificates where upper(credential_id)=upper($1) and user_id=$2",
      [req.params.id, req.user!.id],
    )
    if (!owner.rowCount) {
      res.status(404).json({ message: "Credential unavailable" })
      return
    }
    next()
  },
)

// ================= HELPERS =================
function parsePagination(req: Request, defaultLimit = 9, maxLimit = 50) {
  const page = Math.max(1, Number(req.query.page) || 1)
  const limit = Math.min(
    maxLimit,
    Math.max(1, Number(req.query.limit) || defaultLimit),
  )
  const offset = (page - 1) * limit
  return { page, limit, offset }
}

function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex")
}

// ================= 2. HEALTHCHECK =================
app.get("/api/health", async (_req: Request, res: Response) => {
  const dbOk = await checkDbHealth()
  res.status(dbOk ? 200 : 503).json({
    status: dbOk ? "ok" : "degraded",
    database: dbOk ? "connected" : "disconnected",
    service: "Astra Academy PostgreSQL + Stripe API",
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
  })
})

// ================= 3. AUTHENTICATION & SESSIONS =================
const registerSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8).max(72),
  name: z.string().trim().min(2).max(80),
  accountType: z.literal("student").optional(),
})

app.post(
  "/api/auth/register",
  authLimiter,
  async (req: Request, res: Response) => {
    const parsed = registerSchema.safeParse(req.body)
    if (!parsed.success) {
      res
        .status(400)
        .json({
          success: false,
          message: "Invalid registration input",
          errors: parsed.error.flatten(),
        })
      return
    }

    const email = parsed.data.email.trim().toLowerCase()
    const existing = await query(`SELECT id FROM users WHERE email = $1`, [
      email,
    ])
    if ((existing.rowCount ?? 0) > 0) {
      res
        .status(409)
        .json({
          success: false,
          message: "An account with this email already exists",
        })
      return
    }

    const passwordHash = await bcrypt.hash(parsed.data.password, 12)
    const avatar = parsed.data.name
      .split(" ")
      .map((p) => p[0])
      .join("")
      .toUpperCase()
      .slice(0, 2)

    const inserted = await query(
      `INSERT INTO users (email, password_hash, name, avatar, role_id, subscription_tier, is_trial_active, trial_ends_at)
     VALUES ($1,$2,$3,$4,'student','free',FALSE, NULL)
     RETURNING id, email, name, avatar, title, role_id, subscription_tier, xp, streak, is_trial_active, trial_ends_at`,
      [email, passwordHash, parsed.data.name.trim(), avatar || "AA"],
    )
    const user = inserted.rows[0]

    const accessToken = signAccessToken({ userId: user.id, role: user.role_id })
    const refreshToken = signRefreshToken({ userId: user.id })

    await query(
      `INSERT INTO refresh_tokens (user_id, token_hash, expires_at, ip_address, user_agent)
     VALUES ($1, $2, NOW() + INTERVAL '7 days', $3, $4)
     ON CONFLICT (token_hash) DO NOTHING`,
      [
        user.id,
        hashToken(refreshToken),
        req.ip || null,
        req.headers["user-agent"] || null,
      ],
    )

    res.cookie("astra_access_token", accessToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      maxAge: 15 * 60 * 1000,
    })
    res.cookie("astra_refresh_token", refreshToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      maxAge: 7 * 24 * 60 * 60 * 1000,
    })

    res.status(201).json({ success: true, user })
  },
)

const loginSchema = z.object({
  email: z.string().min(3),
  password: z.string().min(4),
})

app.post(
  "/api/auth/login",
  authLimiter,
  async (req: Request, res: Response) => {
    const parsed = loginSchema.safeParse(req.body)
    if (!parsed.success) {
      res
        .status(400)
        .json({ success: false, message: "Email and password are required" })
      return
    }

    let cleanEmail = parsed.data.email.trim().toLowerCase()

    const userRes = await query(
      `SELECT id, email, password_hash, name, avatar, title, role_id, subscription_tier, enterprise_owner_id, xp, streak, is_trial_active, trial_ends_at, status
     FROM users WHERE email = $1 LIMIT 1`,
      [cleanEmail],
    )
    const user = userRes.rows[0]
    if (
      !user ||
      !(await bcrypt.compare(parsed.data.password, user.password_hash))
    ) {
      res
        .status(401)
        .json({ success: false, message: "Invalid email or password" })
      return
    }
    if (
      user.status !== "active" ||
      !["student", "admin"].includes(user.role_id)
    ) {
      res
        .status(403)
        .json({ success: false, message: "Account is suspended or inactive" })
      return
    }

    const accessToken = signAccessToken({ userId: user.id, role: user.role_id })
    const refreshToken = signRefreshToken({ userId: user.id })

    await query(
      `INSERT INTO refresh_tokens (user_id, token_hash, expires_at, ip_address, user_agent)
     VALUES ($1, $2, NOW() + INTERVAL '7 days', $3, $4)
     ON CONFLICT (token_hash) DO NOTHING`,
      [
        user.id,
        hashToken(refreshToken),
        req.ip || null,
        req.headers["user-agent"] || null,
      ],
    )

    res.cookie("astra_access_token", accessToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      maxAge: 15 * 60 * 1000,
    })
    res.cookie("astra_refresh_token", refreshToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      maxAge: 7 * 24 * 60 * 60 * 1000,
    })

    const { password_hash: _pw, ...safeUser } = user
    delete safeUser.enterprise_owner_id
    res.json({ success: true, user: safeUser })
  },
)

app.post("/api/auth/refresh", async (req, res) => {
  const token = req.cookies?.astra_refresh_token
  if (!token) {
    res.sendStatus(401)
    return
  }
  const user = (
    await query(
      "select u.id,u.role_id from refresh_tokens t join users u on u.id=t.user_id where t.token_hash=$1 and t.revoked_at is null and t.expires_at>now() and u.status='active' and u.role_id in ('student','admin')",
      [hashToken(token)],
    )
  ).rows[0]
  if (!user) {
    res.sendStatus(401)
    return
  }
  const jwt = signAccessToken({ userId: user.id, role: user.role_id })
  res.cookie("astra_access_token", jwt, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 900000,
  })
  res.json({ success: true })
})
app.post("/api/auth/logout", async (req: Request, res: Response) => {
  const rt = req.cookies?.astra_refresh_token
  if (rt) {
    await query(
      `UPDATE refresh_tokens SET revoked_at = NOW() WHERE token_hash = $1`,
      [hashToken(rt)],
    )
  }
  res.clearCookie("astra_access_token")
  res.clearCookie("astra_refresh_token")
  res.json({ success: true })
})

// In-memory password reset tokens (15-min TTL)
const passwordResetTokens = new Map<string, {
  userId: string
  expiresAt: number
}>()

app.post(
  "/api/auth/forgot-password",
  authLimiter,
  async (req: Request, res: Response) => {
    const email = String(req.body?.email || "")
      .trim()
      .toLowerCase()
    if (!email || !email.includes("@")) {
      res
        .status(400)
        .json({
          success: false,
          message: "Please provide a valid email address",
        })
      return
    }

    const userRes = await query(
      `SELECT id FROM users WHERE email = $1 LIMIT 1`,
      [email],
    )

    if ((userRes.rowCount ?? 0) > 0) {
      const token = crypto.randomBytes(24).toString("hex")
      passwordResetTokens.set(hashToken(token), {
        userId: userRes.rows[0].id,
        expiresAt: Date.now() + 15 * 60 * 1000,
      })
    }

    res.json({
      success: true,
      message: "Contact platform support for password recovery.",
    })
  },
)

app.post(
  "/api/auth/reset-password",
  authLimiter,
  async (req: Request, res: Response) => {
    const token = String(req.body?.token || "").trim()
    const password = String(req.body?.password || "")
    if (!token || password.length < 8) {
      res
        .status(400)
        .json({
          success: false,
          message: "Valid reset token and 8+ character password are required",
        })
      return
    }

    const record = passwordResetTokens.get(hashToken(token))
    if (!record || record.expiresAt < Date.now()) {
      passwordResetTokens.delete(hashToken(token))
      res
        .status(400)
        .json({
          success: false,
          message: "Reset link is invalid or has expired",
        })
      return
    }

    const passwordHash = await bcrypt.hash(password, 12)
    await query(`UPDATE users SET password_hash = $1 WHERE id = $2`, [
      passwordHash,
      record.userId,
    ])
    passwordResetTokens.delete(hashToken(token))

    res.json({
      success: true,
      message: "Password updated successfully. You can now sign in.",
    })
  },
)

app.get(
  "/api/user/profile",
  requireAuth,
  async (req: Request, res: Response) => {
    const userRes = await query(
      `SELECT id, email, name, avatar, title, role_id AS role, subscription_tier AS "subscriptionTier",
            xp, streak, daily_problems_solved AS "dailyProblemsSolved", is_trial_active AS "isTrialActive",
            trial_ends_at AS "trialEndsAt", stripe_customer_id AS "stripeCustomerId",
            enterprise_owner_id AS "enterpriseOwnerId"
     FROM users WHERE id = $1`,
      [req.user!.id],
    )

    const enrolled = await query(
      "select course_id from enrollments where user_id=$1",
      [req.user!.id],
    )
    const enrolledCourseIds = enrolled.rows.map((r) => r.course_id)
    const completed = await query(
      `SELECT lesson_id FROM lesson_progress WHERE user_id = $1`,
      [req.user!.id],
    )

    res.json({
      success: true,
      user: {
        ...userRes.rows[0],
        subscriptionTier: req.user!.subscriptionTier,
        enterpriseOwnerId: req.user!.enterpriseOwnerId,
        enterpriseOwnerName: req.user!.enterpriseOwnerName || null,
        enterpriseAccessActive: Boolean(req.user!.enterpriseAccessActive),
        enrolledCourseIds,
        completedLessonIds: completed.rows.map((r) => r.lesson_id),
      },
    })
  },
)

app.get(
  "/api/user/dashboard",
  requireAuth,
  async (req: Request, res: Response) => {
    const userId = req.user!.id
    const [userRes, enrollCount, certCount, dsaSolvedCount] = await Promise.all(
      [
        query(
          `SELECT xp, streak, subscription_tier, is_trial_active FROM users WHERE id = $1`,
          [userId],
        ),
        query(
          `SELECT COUNT(*)::int AS count FROM enrollments WHERE user_id = $1`,
          [userId],
        ),
        query(
          `SELECT COUNT(*)::int AS count FROM certificates WHERE user_id = $1`,
          [userId],
        ),
        query(
          `SELECT COUNT(*)::int AS count FROM user_dsa_progress WHERE user_id = $1 AND is_solved = TRUE`,
          [userId],
        ),
      ],
    )

    res.json({
      success: true,
      stats: {
        ...userRes.rows[0],
        enrolledCoursesCount: enrollCount.rows[0].count,
        certificatesCount: certCount.rows[0].count,
        dsaSolvedCount: dsaSolvedCount.rows[0].count,
      },
    })
  },
)

// ================= 4. SUBSCRIPTIONS, PLANS & STRIPE =================
app.get("/api/subscription/status", optionalAuth, (req, res) => {
  res.json({
    success: true,
    subscriptionTier: req.user?.subscriptionTier || "free",
    isTrialActive: false,
    limits: {},
  })
})

app.get(
  "/api/subscription/invoices",
  requireAuth,
  async (req: Request, res: Response) => {
    const { page, limit, offset } = parsePagination(req, 10)
    const { rows } = await query(
      `SELECT id, stripe_invoice_id AS "stripeInvoiceId", amount_paid_cents AS "amountPaidCents",
            currency, status, hosted_invoice_url AS "hostedInvoiceUrl", invoice_pdf_url AS "invoicePdfUrl",
            paid_at AS "paidAt", created_at AS "createdAt", COUNT(*) OVER()::int AS total_count
     FROM subscription_invoices
     WHERE user_id = $1
     ORDER BY created_at DESC
     LIMIT $2 OFFSET $3`,
      [req.user!.id, limit, offset],
    )
    const total = rows[0]?.total_count || 0
    res.json({
      success: true,
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit) || 1,
      data: rows,
    })
  },
)

app.get("/api/courses", async (req: Request, res: Response) => {
  const { page, limit, offset } = parsePagination(req, 9)
  const { category, level, q, sort } = req.query

  const conditions: string[] = ["is_published = TRUE"]
  const params: any[] = []

  if (category && typeof category === "string" && category !== "all") {
    params.push(category)
    conditions.push(`category = $${params.length}`)
  }
  if (level && typeof level === "string" && level !== "all") {
    params.push(level)
    conditions.push(`LOWER(level) = LOWER($${params.length})`)
  }
  if (q && typeof q === "string" && q.trim()) {
    params.push(`%${q.trim()}%`)
    conditions.push(
      `(title ILIKE $${params.length} OR tagline ILIKE $${params.length} OR description ILIKE $${params.length})`,
    )
  }

  let orderBy = "students_count DESC, rating DESC"
  if (sort === "rating") orderBy = "rating DESC, reviews_count DESC"
  if (sort === "newest") orderBy = "created_at DESC"

  const whereSql = conditions.join(" AND ")
  params.push(limit, offset)

  const { rows } = await query(
    `SELECT id, slug, title, tagline, description, category, category_label AS "categoryLabel",
            level, duration, lessons_count AS "lessonsCount", students_count AS "studentsCount",
            rating::float, reviews_count AS "reviewsCount", (price_cents / 100.0)::float AS price,
            required_tier AS "requiredTier", featured, bestseller, banner_gradient AS "bannerGradient",
            thumbnail_url AS "thumbnailUrl", instructor, skills,
            COUNT(*) OVER()::int AS total_count
     FROM courses
     WHERE ${whereSql}
     ORDER BY ${orderBy}
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  )

  const total = rows[0]?.total_count || 0
  res.json({
    success: true,
    page,
    limit,
    total,
    totalPages: Math.ceil(total / limit) || 1,
    data: rows,
  })
})

// Course Outline ONLY — NEVER joins lesson_contents so locked data is never fetched from DB
app.get(
  "/api/courses/:id",
  optionalAuth,
  async (req: Request, res: Response) => {
    const { id } = req.params
    const courseRes = await query(
      `SELECT id, slug, title, tagline, description, category, category_label AS "categoryLabel",
            level, duration, lessons_count AS "lessonsCount", students_count AS "studentsCount",
            rating::float, reviews_count AS "reviewsCount", (price_cents / 100.0)::float AS price,
            required_tier AS "requiredTier", featured, bestseller, banner_gradient AS "bannerGradient",
            thumbnail_url AS "thumbnailUrl", instructor, skills
     FROM courses WHERE (id = $1 OR slug = $1) AND is_published = TRUE LIMIT 1`,
      [id],
    )

    const course = courseRes.rows[0]
    if (!course) {
      res.status(404).json({ success: false, message: "Course not found" })
      return
    }

    const modulesRes = await query(
      `SELECT id, title, duration, sort_order AS "sortOrder",
            is_free_preview AS "isFreePreview", required_tier AS "requiredTier"
     FROM course_modules WHERE course_id = $1 ORDER BY sort_order ASC`,
      [course.id],
    )

    const lessonsRes = await query(
      `SELECT id, module_id AS "moduleId", title, duration, lesson_type AS type,
            sort_order AS "sortOrder", is_free_preview AS "isFreePreview", required_tier AS "requiredTier"
     FROM course_lessons WHERE course_id = $1 ORDER BY sort_order ASC`,
      [course.id],
    )

    const modules = modulesRes.rows.map((m) => {
      const modLessons = lessonsRes.rows
        .filter((l) => l.moduleId === m.id)
        .map((l) => {
          const isFree = Boolean(l.isFreePreview || m.isFreePreview)
          const unlocked = isFree || hasTierAccess(req.user, "pro")
          return {
            ...l,
            isLocked: !unlocked,
          }
        })
      return {
        ...m,
        isLocked: !(Boolean(m.isFreePreview) || hasTierAccess(req.user, "pro")),
        lessons: modLessons,
      }
    })

    res.json({ success: true, data: { ...course, modules } })
  },
)

// Strict Lesson Content Gate — queries lesson_contents ONLY if preview or subscribed
app.get(
  "/api/courses/:id/lessons/:lessonId",
  optionalAuth,
  async (req: Request, res: Response) => {
    const { id, lessonId } = req.params
    const metaRes = await query(
      `SELECT l.id, l.title, l.duration, l.lesson_type AS type, l.is_free_preview AS "lessonPreview",
            l.required_tier AS "lessonTier", m.is_free_preview AS "modulePreview",
            m.required_tier AS "moduleTier", c.id AS "courseId", c.price_cents AS "priceCents"
     FROM course_lessons l
     JOIN course_modules m ON m.id = l.module_id
     JOIN courses c ON c.id = l.course_id
     WHERE (c.id = $1 OR c.slug = $1) AND c.is_published AND l.id = $2
     LIMIT 1`,
      [id, lessonId],
    )

    const meta = metaRes.rows[0]
    if (!meta) {
      res.status(404).json({ success: false, message: "Lesson not found" })
      return
    }

    const isFreePreview = Boolean(meta.lessonPreview || meta.modulePreview)
    const requiredTier: SubscriptionTier =
      meta.lessonTier || meta.moduleTier || "pro"
    const authorized = isFreePreview || hasTierAccess(req.user, "pro")

    if (!authorized) {
      res.status(403).json({
        success: false,
        locked: true,
        reason: req.user ? "subscription_required" : "authentication_required",
        requiredTier,
        message: `This lesson requires an active learning membership.`,
      })
      return
    }

    const contentRes = await query(
      `SELECT summary, notes, video_url AS "videoUrl", transcript, timestamps,
            code_snippet AS "codeSnippet", lab_objective AS "labObjective",
            expected_output AS "expectedOutput", content_blocks AS blocks,
            quizzes, resources, flashcards
     FROM lesson_contents WHERE lesson_id = $1 LIMIT 1`,
      [meta.id],
    )

    res.json({
      success: true,
      locked: false,
      lesson: {
        id: meta.id,
        title: meta.title,
        duration: meta.duration,
        type: meta.type,
        isFreePreview,
        ...(contentRes.rows[0] || {}),
      },
    })
  },
)

// Admin/Instructor configure which modules/lessons are free preview vs locked
app.patch(
  "/api/admin/courses/:courseId/preview-config",
  requireAuth,
  requireRole("admin"),
  async (req: Request, res: Response) => {
    const schema = z.object({
      modules: z
        .array(
          z.object({
            id: z.string(),
            isFreePreview: z.boolean(),
            requiredTier: z
              .enum(["free", "starter", "pro", "enterprise"])
              .optional(),
          }),
        )
        .optional(),
      lessons: z
        .array(
          z.object({
            id: z.string(),
            isFreePreview: z.boolean(),
            requiredTier: z
              .enum(["free", "starter", "pro", "enterprise"])
              .optional(),
          }),
        )
        .optional(),
    })
    const parsed = schema.safeParse(req.body)
    if (!parsed.success) {
      res
        .status(400)
        .json({
          success: false,
          message: "Invalid preview configuration payload",
        })
      return
    }

    for (const m of parsed.data.modules || []) {
      await query(
        `UPDATE course_modules SET is_free_preview = $1, required_tier = COALESCE($2, required_tier)
         WHERE id = $3 AND course_id = $4`,
        [m.isFreePreview, m.requiredTier || null, m.id, req.params.courseId],
      )
    }

    for (const l of parsed.data.lessons || []) {
      await query(
        `UPDATE course_lessons SET is_free_preview = $1, required_tier = COALESCE($2, required_tier)
         WHERE id = $3 AND course_id = $4`,
        [l.isFreePreview, l.requiredTier || null, l.id, req.params.courseId],
      )
    }

    res.json({
      success: true,
      message: "Course preview & lock settings updated",
    })
  },
)

app.post("/api/enroll", requireAuth, paid, async (req, res) => {
  const result = await query(
    "insert into enrollments(user_id,course_id) select $1,id from courses where id=$2 and is_published on conflict(user_id,course_id) do update set last_accessed_at=now() returning course_id",
    [req.user!.id, req.body.courseId],
  )
  if (!result.rowCount) {
    res.status(404).json({ message: "Course unavailable" })
    return
  }
  res.json({ success: true })
})

app.post(
  "/api/courses/:courseId/lessons/:lessonId/complete",
  requireAuth,
  paid,
  lesson,
  async (req: Request, res: Response) => {
    const { courseId, lessonId } = req.params
    const ins = await query(
      `INSERT INTO lesson_progress (user_id, course_id, lesson_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING id`,
      [req.user!.id, courseId, lessonId],
    )
    await issue(req.user!.id, courseId)

    res.json({ success: true, completed: true })
  },
)

// ================= 6. DSA SHEETS (PAGINATED + SUBSCRIPTION GATED) =================
app.get("/api/dsa-sheets", async (_req: Request, res: Response) => {
  const { rows } = await query(
    `SELECT s.id, s.slug, s.name, s.description,
            COUNT(DISTINCT t.id)::int AS "topicsCount",
            COUNT(p.id)::int AS "problemsCount"
     FROM dsa_sheets s
     LEFT JOIN dsa_topics t ON t.sheet_id = s.id
     LEFT JOIN dsa_patterns pat ON pat.topic_id = t.id
     LEFT JOIN dsa_problems p ON p.pattern_id = pat.id
     GROUP BY s.id
     ORDER BY s.sort_order ASC`,
  )
  res.json({ success: true, sheets: rows })
})

app.get(
  "/api/dsa-sheets/:slug",
  optionalAuth,
  async (req: Request, res: Response) => {
    const { page, limit, offset } = parsePagination(req, 6, 50)
    const sheetRes = await query(
      `SELECT * FROM dsa_sheets WHERE slug = $1 LIMIT 1`,
      [req.params.slug],
    )
    const sheet = sheetRes.rows[0]
    if (!sheet) {
      res.status(404).json({ success: false, message: "DSA sheet not found" })
      return
    }

    const isPro = hasTierAccess(req.user, "pro")

    const topicsRes = await query(
      `SELECT *, COUNT(*) OVER()::int AS total_count FROM dsa_topics
     WHERE sheet_id = $1 ORDER BY sort_order ASC LIMIT $2 OFFSET $3`,
      [sheet.id, limit, offset],
    )

    const topicIds = topicsRes.rows.map((t) => t.id)
    const patternsRes = topicIds.length
      ? await query(
          `SELECT * FROM dsa_patterns WHERE topic_id = ANY($1) ORDER BY sort_order ASC`,
          [topicIds],
        )
      : { rows: [] }
    const patternIds = patternsRes.rows.map((p) => p.id)
    const problemsRes = patternIds.length
      ? await query(
          `SELECT * FROM dsa_problems WHERE pattern_id = ANY($1) ORDER BY sort_order ASC`,
          [patternIds],
        )
      : { rows: [] }

    const topics = topicsRes.rows.map((t) => ({
      ...t,
      patterns: patternsRes.rows
        .filter((p) => p.topic_id === t.id)
        .map((p) => ({
          ...p,
          problems: problemsRes.rows
            .filter((pr) => pr.pattern_id === p.id)
            .map((pr) => {
              const locked = Boolean(pr.is_pro_only && !isPro)
              return {
                id: pr.id,
                title: pr.title,
                difficulty: pr.difficulty,
                reference: pr.reference,
                leetcodeUrl: pr.leetcode_url,
                gfgUrl: pr.gfg_url,
                companies: pr.companies,
                isLocked: locked,
                // Never send protected hints/videoUrl if locked
                hints: locked
                  ? ["Upgrade to Astra Pro to reveal hints & editorial"]
                  : pr.hints,
                videoUrl: locked ? null : pr.video_url,
              }
            }),
        })),
    }))

    const total = topicsRes.rows[0]?.total_count || 0
    res.json({
      success: true,
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit) || 1,
      sheet: { ...sheet, topics },
    })
  },
)

app.post(
  "/api/dsa-sheets/run",
  optionalAuth,
  async (req: Request, res: Response) => {
    const schema = z.object({
      problemId: z.string().min(1),
      language: z.enum(["javascript", "python", "java", "cpp"]),
      code: z.string().min(1),
      mode: z.enum(["run", "submit"]).default("run"),
      testCases: z.array(
        z.object({
          id: z.string(),
          input: z.any(),
          expected: z.any(),
          displayInput: z.string(),
          displayExpected: z.string(),
        }),
      ),
    })
    const parsed = schema.safeParse(req.body)
    if (!parsed.success) {
      res
        .status(400)
        .json({ success: false, message: "Invalid code execution payload" })
      return
    }

    const { problemId, language, code, mode, testCases } = parsed.data
    const execResult = runDsaTests(language, code, testCases)

    let autoSolved = false
    let newXp: number | undefined

    if (mode === "submit" && execResult.allPassed && req.user) {
      const existing = await query(
        `SELECT is_solved FROM user_dsa_progress WHERE user_id = $1 AND problem_id = $2 LIMIT 1`,
        [req.user.id, problemId],
      )
      const alreadySolved = Boolean(existing.rows[0]?.is_solved)

      if (!alreadySolved) {
        await query(
          `INSERT INTO user_dsa_progress (user_id, problem_id, is_solved, solved_at)
         VALUES ($1, $2, TRUE, NOW())
         ON CONFLICT (user_id, problem_id) DO UPDATE SET is_solved = TRUE, solved_at = NOW() WHERE NOT user_dsa_progress.is_solved RETURNING problem_id`,
          [req.user.id, problemId],
        )
        const upd = await query(
          `UPDATE users
         SET daily_problems_solved = CASE WHEN last_solved_date = CURRENT_DATE THEN daily_problems_solved + 1 ELSE 1 END,
             last_solved_date = CURRENT_DATE,
             xp = xp
         WHERE id = $1
         RETURNING xp`,
          [req.user.id],
        )
        newXp = upd.rows[0]?.xp
      }
      autoSolved = true
    }

    res.json({
      success: true,
      ...execResult,
      autoSolved,
      xp: newXp,
    })
  },
)

app.post(
  "/api/dsa-sheets/solve",
  requireAuth,
  async (req: Request, res: Response) => {
    const { problemId } = req.body
    if (!problemId) {
      res.status(400).json({ success: false, message: "problemId is required" })
      return
    }

    const planRes = await query(
      `SELECT limits FROM subscription_plans WHERE id = $1`,
      [req.user!.subscriptionTier],
    )
    const limits = planRes.rows[0]?.limits || { dailyDsaProblemLimit: 5 }
    const isUnlimited =
      req.user!.subscriptionTier === "pro" ||
      limits.dailyDsaProblemLimit === "unlimited" ||
      req.user!.role === "admin"

    const uRes = await query(
      `SELECT daily_problems_solved, last_solved_date, xp FROM users WHERE id = $1`,
      [req.user!.id],
    )
    const today = new Date().toISOString().split("T")[0]
    let solvedToday = uRes.rows[0]?.last_solved_date
      ?.toISOString?.()
      .startsWith(today)
      ? uRes.rows[0].daily_problems_solved
      : 0

    if (
      !isUnlimited &&
      solvedToday >= Number(limits.dailyDsaProblemLimit || 5)
    ) {
      res
        .status(403)
        .json({
          success: false,
          reason: "limit_reached",
          message: "Daily DSA problem limit reached",
        })
      return
    }

    const solved = await query(
      `INSERT INTO user_dsa_progress (user_id, problem_id, is_solved, solved_at)
     VALUES ($1, $2, TRUE, NOW())
     ON CONFLICT (user_id, problem_id) DO UPDATE SET is_solved = TRUE, solved_at = NOW() WHERE NOT user_dsa_progress.is_solved RETURNING problem_id`,
      [req.user!.id, problemId],
    )

    if (!solved.rowCount) {
      res.json({
        success: true,
        xp: uRes.rows[0].xp,
        dailyProblemsSolved: solvedToday,
      })
      return
    }
    solvedToday += 1
    const upd = await query(
      `UPDATE users SET daily_problems_solved = $1, last_solved_date = CURRENT_DATE WHERE id = $2 RETURNING xp`,
      [solvedToday, req.user!.id],
    )

    res.json({
      success: true,
      dailyProblemsSolved: solvedToday,
      remainingToday: isUnlimited
        ? "unlimited"
        : Math.max(0, Number(limits.dailyDsaProblemLimit) - solvedToday),
      xp: upd.rows[0].xp,
    })
  },
)

// ================= 7. CONTESTS, ARENA, NOTES, CERTIFICATES & ADMIN =================
app.get("/api/contests", async (req: Request, res: Response) => {
  const { page, limit, offset } = parsePagination(req, 6)
  const { category, difficulty, q } = req.query

  const conds = ["is_published = TRUE"]
  const params: any[] = []
  if (category && typeof category === "string" && category !== "all") {
    params.push(category)
    conds.push(`category = $${params.length}`)
  }
  if (difficulty && typeof difficulty === "string" && difficulty !== "all") {
    params.push(difficulty)
    conds.push(`difficulty = $${params.length}`)
  }
  if (q && typeof q === "string" && q.trim()) {
    params.push(`%${q.trim()}%`)
    conds.push(
      `(title ILIKE $${params.length} OR question ILIKE $${params.length})`,
    )
  }

  params.push(limit, offset)
  const { rows } = await query(
    `SELECT id, title, category, category_label AS "categoryLabel", difficulty,
            challenge_type AS type, points, time_limit_sec AS "timeLimitSec",
            solved_count AS "solvedCount", acceptance_rate AS "acceptanceRate",
            question, options, tags, icon_type AS "iconType", badge_config AS "badgeConfig",
            action_style AS "actionStyle", COUNT(*) OVER()::int AS total_count
     FROM arena_challenges
     WHERE ${conds.join(" AND ")}
     ORDER BY solved_count DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  )

  const total = rows[0]?.total_count || 0
  res.json({
    success: true,
    page,
    limit,
    total,
    totalPages: Math.ceil(total / limit) || 1,
    data: rows,
  })
})

app.get("/api/contests/leaderboard", optionalAuth, async (req, res) => {
  const data = req.user
    ? (
        await query(
          "select id,name,avatar,title,xp,streak from users where id=$1",
          [req.user.id],
        )
      ).rows
    : []
  res.json({ success: true, data })
})

app.get("/api/notes", requireAuth, async (req: Request, res: Response) => {
  const { page, limit, offset } = parsePagination(req, 12)
  const { rows } = await query(
    `SELECT *, COUNT(*) OVER()::int AS total_count FROM user_notes
     WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
    [req.user!.id, limit, offset],
  )
  const total = rows[0]?.total_count || 0
  res.json({
    success: true,
    page,
    limit,
    total,
    totalPages: Math.ceil(total / limit) || 1,
    data: rows,
  })
})

app.post("/api/notes", requireAuth, async (req: Request, res: Response) => {
  const {
    courseId,
    courseTitle,
    lessonId,
    lessonTitle,
    noteText,
    snippet,
    language,
    folder,
    tags,
  } = req.body
  if (!lessonTitle || !noteText) {
    res
      .status(400)
      .json({
        success: false,
        message: "lessonTitle and noteText are required",
      })
    return
  }
  const inserted = await query(
    `INSERT INTO user_notes (user_id, course_id, course_title, lesson_id, lesson_title, note_text, snippet, language, folder, tags)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb) RETURNING *`,
    [
      req.user!.id,
      courseId || null,
      courseTitle || "General",
      lessonId || null,
      lessonTitle,
      noteText,
      snippet || null,
      language || "TypeScript",
      folder || "Architecture",
      JSON.stringify(tags || []),
    ],
  )
  res.status(201).json({ success: true, data: inserted.rows[0] })
})

app.get(
  "/api/certificates/verify/:credentialId",
  async (req: Request, res: Response) => {
    const { rows } = await query(
      `SELECT credential_id AS "credentialId", course_id AS "courseId", course_title AS "courseTitle",
            student_name AS "studentName", instructor_name AS "instructorName", skills, issued_at AS "issueDate"
     FROM certificates WHERE LOWER(credential_id) = LOWER($1) LIMIT 1`,
      [req.params.credentialId],
    )
    if (rows.length === 0) {
      res
        .status(404)
        .json({ success: false, message: "Certificate credential not found" })
      return
    }
    res.json({ success: true, data: rows[0] })
  },
)

app.get(
  "/api/admin/students",
  requireAuth,
  requireRole("admin"),
  async (req: Request, res: Response) => {
    const { page, limit, offset } = parsePagination(req, 50)
    const { rows } = await query(
      `SELECT u.id, u.email, u.name, u.avatar, u.title, u.role_id AS role, u.subscription_tier AS tier,
            u.xp, u.streak, u.status, u.stripe_customer_id AS "stripeCustomerId",
            u.enterprise_owner_id AS "enterpriseOwnerId",
            u.last_active_at AS "lastActiveAt", u.created_at AS "createdAt",
            COALESCE((SELECT array_agg(e.course_id) FROM enrollments e WHERE e.user_id = u.id), '{}') AS "enrolledCourseIds",
            (SELECT COUNT(*)::int FROM certificates c WHERE c.user_id = u.id) AS "certificatesCount",
            COUNT(*) OVER()::int AS total_count
     FROM users u ORDER BY u.created_at DESC LIMIT $1 OFFSET $2`,
      [limit, offset],
    )
    const total = rows[0]?.total_count || 0
    res.json({
      success: true,
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit) || 1,
      data: rows,
    })
  },
)

app.get(
  "/api/admin/analytics",
  requireAuth,
  requireRole("admin"),
  async (_req: Request, res: Response) => {
    const [
      usersRes,
      tierRes,
      coursesRes,
      enrollRes,
      progressRes,
      certRes,
      dsaRes,
      courseStatsRes,
    ] = await Promise.all([
      query(`SELECT COUNT(*)::int AS count FROM users`),
      query(
        `SELECT subscription_tier AS tier, COUNT(*)::int AS count FROM users GROUP BY subscription_tier`,
      ),
      query(
        `SELECT COUNT(*)::int AS count FROM courses WHERE is_published = TRUE`,
      ),
      query(`SELECT COUNT(*)::int AS count FROM enrollments`),
      query(`SELECT COUNT(*)::int AS count FROM lesson_progress`),
      query(`SELECT COUNT(*)::int AS count FROM certificates`),
      query(
        `SELECT COUNT(*)::int AS count FROM user_dsa_progress WHERE is_solved = TRUE`,
      ),
      query(
        `SELECT c.id, c.title, c.category_label AS "categoryLabel",
              COUNT(DISTINCT e.user_id)::int AS "enrolledCount",
              COUNT(DISTINCT lp.id)::int AS "completedLessonsCount"
       FROM courses c
       LEFT JOIN enrollments e ON e.course_id = c.id
       LEFT JOIN lesson_progress lp ON lp.course_id = c.id
       GROUP BY c.id, c.title, c.category_label
       ORDER BY "enrolledCount" DESC, c.title ASC`,
      ),
    ])

    res.json({
      success: true,
      data: {
        totalUsers: usersRes.rows[0]?.count || 0,
        tierBreakdown: tierRes.rows,
        totalCourses: coursesRes.rows[0]?.count || 0,
        totalEnrollments: enrollRes.rows[0]?.count || 0,
        totalLessonsCompleted: progressRes.rows[0]?.count || 0,
        totalCertificates: certRes.rows[0]?.count || 0,
        totalDsaSolved: dsaRes.rows[0]?.count || 0,
        courseAnalytics: courseStatsRes.rows,
      },
    })
  },
)

app.post("/api/newsletter/subscribe", async (req: Request, res: Response) => {
  const parsed = z.object({ email: z.string().email() }).safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ success: false, message: "Valid email required" })
    return
  }
  await query(
    `INSERT INTO newsletter_subscribers (email) VALUES ($1) ON CONFLICT DO NOTHING`,
    [parsed.data.email.trim().toLowerCase()],
  )
  res.json({ success: true, message: "Subscribed to Astra Academy updates" })
})

app.post("/api/widget/lead", async (req: Request, res: Response) => {
  const parsed = z
    .object({
      name: z.string().min(1),
      email: z.string().email(),
      sourcePage: z.string().optional(),
    })
    .safeParse(req.body)
  if (!parsed.success) {
    res
      .status(400)
      .json({ success: false, message: "Valid name and email required" })
    return
  }
  await query(
    `INSERT INTO widget_leads (name, email, source_page) VALUES ($1,$2,$3)`,
    [
      parsed.data.name.trim(),
      parsed.data.email.trim().toLowerCase(),
      parsed.data.sourcePage || "/",
    ],
  )
  res.status(201).json({ success: true })
})

// ================= 8. ADDITIONAL DB-BACKED ENDPOINTS =================
app.get("/api/subscription/modal-config", async (_, res) => {
  const p = (await query("select * from platform_products where id='learn'"))
    .rows[0]
  res.json({
    success: true,
    data: {
      upgradeModal: {
        title: p.name,
        subtitle: p.description,
        priceDisplay: "₹" + p.amount / 100 + "/month",
        ctaPrimary: "Subscribe",
        perks: [],
      },
    },
  })
})

app.post(
  "/api/subscription/check-access",
  optionalAuth,
  async (req: Request, res: Response) => {
    const { resourceType, resourceId } = req.body
    if (req.user?.role === "admin") {
      res.json({ allowed: true })
      return
    }
    if (resourceType === "course" && resourceId) {
      const cRes = await query(
        `SELECT id, price_cents, required_tier FROM courses WHERE id = $1 OR slug = $1 LIMIT 1`,
        [resourceId],
      )
      const course = cRes.rows[0]
      if (!course) {
        res.status(404).json({ allowed: false, message: "Course not found" })
        return
      }
      if (hasTierAccess(req.user, "pro")) {
        res.json({ allowed: true })
        return
      }
      res.json({ allowed: false, reason: "subscription_required" })
      return
    }
    res.json({ allowed: true })
  },
)

app.post(
  "/api/courses",
  requireAuth,
  requireRole("admin"),
  async (req: Request, res: Response, next) => {
    const db = await pool.connect()
    try {
      const c = req.body
      if (!c?.title) {
        res
          .status(400)
          .json({ success: false, message: "Course title is required" })
        return
      }
      await db.query("BEGIN")
      const requestedSlug = (c.slug || c.id || `course-${Date.now()}`)
        .toString()
        .trim()
      const requestedId = (c.id || requestedSlug).toString().trim()
      const existingRes = await db.query(
        `SELECT id FROM courses WHERE id = $1 OR slug = $2 LIMIT 1`,
        [requestedId, requestedSlug],
      )
      const id = existingRes.rows[0]?.id || requestedId
      const slug = requestedSlug

      await db.query(
        `INSERT INTO courses (id, slug, title, tagline, description, category, category_label, level, duration, lessons_count, price_cents, required_tier, banner_gradient, thumbnail_url, instructor, skills, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16::jsonb,$17)
       ON CONFLICT (id) DO UPDATE SET
         title = EXCLUDED.title, tagline = EXCLUDED.tagline, description = EXCLUDED.description,
         category = EXCLUDED.category, category_label = EXCLUDED.category_label, level = EXCLUDED.level,
         duration = EXCLUDED.duration, lessons_count = EXCLUDED.lessons_count, thumbnail_url = EXCLUDED.thumbnail_url,
         skills = EXCLUDED.skills`,
        [
          id,
          slug,
          c.title,
          c.tagline || "",
          c.description || "",
          c.category || "ai",
          c.categoryLabel || "AI & Machine Learning",
          c.level || "Intermediate",
          c.duration || "10 Hours",
          c.lessonsCount || 0,
          0,
          "pro",
          c.bannerGradient ||
            "linear-gradient(135deg, #2563eb 0%, #4f46e5 100%)",
          c.thumbnailUrl || null,
          JSON.stringify({
            name: c.instructor?.name || "",
            role: c.instructor?.role || "",
            avatar: c.instructor?.avatar || "",
          }),
          JSON.stringify(c.skills || []),
          req.user!.id,
        ],
      )

      for (let mIdx = 0; mIdx < (c.modules || []).length; mIdx++) {
        const m = c.modules[mIdx]
        await db.query(
          `INSERT INTO course_modules (id, course_id, title, duration, sort_order, is_free_preview, required_tier)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, duration = EXCLUDED.duration, sort_order = EXCLUDED.sort_order, is_free_preview = EXCLUDED.is_free_preview, required_tier = EXCLUDED.required_tier`,
          [
            m.id,
            id,
            m.title,
            m.duration || "1 Hour",
            mIdx,
            Boolean(m.isFreePreview ?? mIdx === 0),
            m.requiredTier || "pro",
          ],
        )
        for (let lIdx = 0; lIdx < (m.lessons || []).length; lIdx++) {
          const l = m.lessons[lIdx]
          await db.query(
            `INSERT INTO course_lessons (id, module_id, course_id, title, duration, lesson_type, sort_order, is_free_preview, required_tier)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
           ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, duration = EXCLUDED.duration, sort_order = EXCLUDED.sort_order, is_free_preview = EXCLUDED.is_free_preview, required_tier = EXCLUDED.required_tier`,
            [
              l.id,
              m.id,
              id,
              l.title,
              l.duration || "15 min",
              l.type || "video",
              lIdx,
              Boolean(l.isFreePreview ?? (mIdx === 0 && lIdx === 0)),
              l.requiredTier || "pro",
            ],
          )
          await db.query(
            `INSERT INTO lesson_contents (lesson_id, summary, notes, video_url, code_snippet, content_blocks, quizzes, resources, flashcards)
           VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8::jsonb,$9::jsonb)
           ON CONFLICT (lesson_id) DO UPDATE SET summary = EXCLUDED.summary, notes = EXCLUDED.notes, video_url = EXCLUDED.video_url, code_snippet = EXCLUDED.code_snippet, content_blocks = EXCLUDED.content_blocks, quizzes = EXCLUDED.quizzes`,
            [
              l.id,
              l.summary || "",
              l.notes || "",
              l.videoUrl || null,
              l.codeSnippet || null,
              JSON.stringify(l.blocks || []),
              JSON.stringify(l.quizzes || []),
              JSON.stringify(l.resources || []),
              JSON.stringify(l.flashcards || []),
            ],
          )
        }
      }
      await db.query("COMMIT")
      res
        .status(201)
        .json({
          success: true,
          message: "Course saved to PostgreSQL",
          data: { ...c, id, slug },
        })
    } catch (err) {
      await db.query("ROLLBACK")
      next(err)
    } finally {
      db.release()
    }
  },
)

app.delete(
  "/api/courses/:id",
  requireAuth,
  requireRole("admin"),
  async (req: Request, res: Response) => {
    const del = await query(
      `DELETE FROM courses WHERE id = $1 OR slug = $1 RETURNING id`,
      [req.params.id],
    )
    if ((del.rowCount ?? 0) === 0) {
      res.status(404).json({ success: false, message: "Course not found" })
      return
    }
    res.json({ success: true, message: "Course deleted" })
  },
)

app.delete(
  "/api/enroll/:courseId",
  requireAuth,
  async (req: Request, res: Response) => {
    await query(
      `DELETE FROM enrollments WHERE user_id = $1 AND course_id = $2`,
      [req.user!.id, req.params.courseId],
    )
    res.json({ success: true })
  },
)

app.get(
  "/api/courses/:courseId/lessons/:lessonId/discussions",
  requireAuth,
  paid,
  lesson,
  async (req: Request, res: Response) => {
    const { rows } = await query(
      `SELECT d.id, d.body, d.upvotes, d.parent_id AS "parentId", d.created_at AS "createdAt",
            u.name AS "authorName", u.avatar AS "authorAvatar", u.role_id AS "authorRole"
     FROM lesson_discussions d
     JOIN users u ON u.id = d.user_id
     WHERE d.course_id = $1 AND d.lesson_id = $2 AND d.user_id=$3
     ORDER BY d.created_at DESC LIMIT 50`,
      [req.params.courseId, req.params.lessonId, req.user!.id],
    )
    res.json({ success: true, data: rows })
  },
)

app.post(
  "/api/courses/:courseId/lessons/:lessonId/discussions",
  requireAuth,
  paid,
  lesson,
  async (req: Request, res: Response) => {
    const { body, parentId } = req.body
    if (
      parentId &&
      !(
        await query(
          "select 1 from lesson_discussions where id=$1 and user_id=$2 and course_id=$3 and lesson_id=$4",
          [parentId, req.user!.id, req.params.courseId, req.params.lessonId],
        )
      ).rowCount
    ) {
      res.status(404).json({ message: "Comment unavailable" })
      return
    }
    if (!body?.trim()) {
      res
        .status(400)
        .json({ success: false, message: "Comment body is required" })
      return
    }
    const ins = await query(
      `INSERT INTO lesson_discussions (course_id, lesson_id, user_id, parent_id, body)
     VALUES ($1,$2,$3,$4,$5) RETURNING id, body, upvotes, parent_id AS "parentId", created_at AS "createdAt"`,
      [
        req.params.courseId,
        req.params.lessonId,
        req.user!.id,
        parentId || null,
        body.trim(),
      ],
    )
    res
      .status(201)
      .json({
        success: true,
        data: { ...ins.rows[0], authorName: req.user!.name },
      })
  },
)

app.get(
  "/api/dsa-sheets/:slug/progress",
  requireAuth,
  async (req: Request, res: Response) => {
    const { rows } = await query(
      `SELECT problem_id AS "problemId", is_solved AS "isSolved", is_bookmarked AS "isBookmarked", personal_note AS "personalNote"
     FROM user_dsa_progress WHERE user_id = $1`,
      [req.user!.id],
    )
    res.json({ success: true, data: rows })
  },
)

app.post(
  "/api/dsa-sheets/bookmark",
  requireAuth,
  async (req: Request, res: Response) => {
    const { problemId, isBookmarked } = req.body
    if (!problemId) {
      res.status(400).json({ success: false, message: "problemId required" })
      return
    }
    await query(
      `INSERT INTO user_dsa_progress (user_id, problem_id, is_bookmarked)
     VALUES ($1,$2,$3)
     ON CONFLICT (user_id, problem_id) DO UPDATE SET is_bookmarked = EXCLUDED.is_bookmarked`,
      [req.user!.id, problemId, Boolean(isBookmarked)],
    )
    res.json({ success: true })
  },
)

app.put(
  "/api/dsa-sheets/notes/:problemId",
  requireAuth,
  async (req: Request, res: Response) => {
    const { note } = req.body
    await query(
      `INSERT INTO user_dsa_progress (user_id, problem_id, personal_note)
     VALUES ($1,$2,$3)
     ON CONFLICT (user_id, problem_id) DO UPDATE SET personal_note = EXCLUDED.personal_note`,
      [req.user!.id, req.params.problemId, String(note || "")],
    )
    res.json({ success: true })
  },
)

app.post(
  "/api/contests/:id/submit",
  requireAuth,
  paid,
  async (req: Request, res: Response) => {
    const { selectedIndex } = req.body
    const chRes = await query(
      `SELECT points, correct_index, explanation FROM arena_challenges WHERE is_published AND id = $1`,
      [req.params.id],
    )
    const ch = chRes.rows[0]
    if (!ch) {
      res.status(404).json({ success: false, message: "Challenge not found" })
      return
    }
    const isCorrect = Number(selectedIndex) === ch.correct_index
    const submission = await query(
      `insert into arena_submissions(user_id,challenge_id,selected_index,is_correct,xp_awarded)
 values($1,$2,$3,$4,case when $4 and not exists(select 1 from arena_submissions where user_id=$1 and challenge_id=$2 and is_correct) then $5::integer else 0 end) returning xp_awarded`,
      [
        req.user!.id,
        req.params.id,
        Number(selectedIndex),
        isCorrect,
        ch.points,
      ],
    )
    const xpAwarded = submission.rows[0].xp_awarded
    if (xpAwarded > 0)
      await query(
        "update arena_challenges set solved_count=solved_count+1 where id=$1",
        [req.params.id],
      )
    res.json({
      success: true,
      isCorrect,
      correctIndex: ch.correct_index,
      explanation: ch.explanation,
      xpAwarded,
    })
  },
)

app.post(
  "/api/contests/:id/bookmark",
  requireAuth,
  async (req: Request, res: Response) => {
    const exists = await query(
      `SELECT 1 FROM arena_bookmarks WHERE user_id = $1 AND challenge_id = $2`,
      [req.user!.id, req.params.id],
    )
    if ((exists.rowCount ?? 0) > 0) {
      await query(
        `DELETE FROM arena_bookmarks WHERE user_id = $1 AND challenge_id = $2`,
        [req.user!.id, req.params.id],
      )
      res.json({ success: true, bookmarked: false })
    } else {
      await query(
        `INSERT INTO arena_bookmarks (user_id, challenge_id) VALUES ($1,$2)`,
        [req.user!.id, req.params.id],
      )
      res.json({ success: true, bookmarked: true })
    }
  },
)

app.get(
  "/api/contests/user-state",
  requireAuth,
  async (req: Request, res: Response) => {
    const [solved, bookmarked] = await Promise.all([
      query(
        `SELECT DISTINCT challenge_id FROM arena_submissions WHERE user_id = $1 AND is_correct = TRUE`,
        [req.user!.id],
      ),
      query(`SELECT challenge_id FROM arena_bookmarks WHERE user_id = $1`, [
        req.user!.id,
      ]),
    ])
    res.json({
      success: true,
      solvedChallengeIds: solved.rows.map((r) => r.challenge_id),
      bookmarkedIds: bookmarked.rows.map((r) => r.challenge_id),
    })
  },
)

app.get("/api/hackathons", async (_req: Request, res: Response) => {
  const { rows } = await query(
    `SELECT id,title,description,starts_at,ends_at,prize_pool,difficulty,max_participants,status FROM hackathons ORDER BY starts_at ASC`,
  )
  res.json({ success: true, data: rows })
})

app.patch(
  "/api/notes/:id",
  requireAuth,
  async (req: Request, res: Response) => {
    const { noteText, snippet, language, folder, tags } = req.body
    const upd = await query(
      `UPDATE user_notes
     SET note_text = COALESCE($1, note_text),
         snippet = COALESCE($2, snippet),
         language = COALESCE($3, language),
         folder = COALESCE($4, folder),
         tags = COALESCE($5::jsonb, tags)
     WHERE id = $6 AND user_id = $7 RETURNING *`,
      [
        noteText ?? null,
        snippet ?? null,
        language ?? null,
        folder ?? null,
        tags ? JSON.stringify(tags) : null,
        req.params.id,
        req.user!.id,
      ],
    )
    res.json({ success: true, data: upd.rows[0] })
  },
)

app.delete(
  "/api/notes/:id",
  requireAuth,
  async (req: Request, res: Response) => {
    await query(`DELETE FROM user_notes WHERE id = $1 AND user_id = $2`, [
      req.params.id,
      req.user!.id,
    ])
    res.json({ success: true })
  },
)

app.get("/api/flashcards", requireAuth, async (req: Request, res: Response) => {
  const { rows } = await query(
    `SELECT id, course_id AS "courseId", category, front, back, mastered, created_at AS "createdAt"
     FROM user_flashcards WHERE user_id = $1 ORDER BY created_at DESC`,
    [req.user!.id],
  )
  res.json({ success: true, data: rows })
})

app.post(
  "/api/flashcards",
  requireAuth,
  async (req: Request, res: Response) => {
    const { courseId, category, front, back } = req.body
    if (!front || !back) {
      res
        .status(400)
        .json({ success: false, message: "front and back are required" })
      return
    }
    const ins = await query(
      `INSERT INTO user_flashcards (user_id, course_id, category, front, back)
     VALUES ($1,$2,$3,$4,$5) RETURNING id, course_id AS "courseId", category, front, back, mastered`,
      [req.user!.id, courseId || null, category || "General", front, back],
    )
    res.status(201).json({ success: true, data: ins.rows[0] })
  },
)

app.patch(
  "/api/flashcards/:id",
  requireAuth,
  async (req: Request, res: Response) => {
    const upd = await query(
      `UPDATE user_flashcards SET mastered = NOT mastered WHERE id = $1 AND user_id = $2 RETURNING id, mastered`,
      [req.params.id, req.user!.id],
    )
    res.json({ success: true, data: upd.rows[0] })
  },
)

app.get(
  "/api/certificates",
  requireAuth,
  async (req: Request, res: Response) => {
    const { rows } = await query(
      `SELECT id, credential_id AS "credentialId", course_id AS "courseId", course_title AS "courseTitle",
            student_name AS "studentName", instructor_name AS "instructorName", skills, issued_at AS "issueDate"
     FROM certificates WHERE user_id = $1 ORDER BY issued_at DESC`,
      [req.user!.id],
    )
    res.json({ success: true, data: rows })
  },
)

app.post("/api/certificates/claim", requireAuth, paid, async (req, res) => {
  const row = await issue(req.user!.id, req.body.courseId)
  if (!row) {
    res
      .status(403)
      .json({
        message:
          "Complete the lessons and any required final assessments first.",
      })
    return
  }
  res.json({ success: true, data: row })
})

app.get(
  "/api/admin/templates",
  requireAuth,
  requireRole("admin"),
  async (req: Request, res: Response) => {
    const { rows } = await query(
      `SELECT t.*, (f.template_id IS NOT NULL) AS "isFavorite"
     FROM course_templates t
     LEFT JOIN user_favorite_templates f ON f.template_id = t.id AND f.user_id = $1
     WHERE t.is_active = TRUE ORDER BY t.created_at DESC`,
      [req.user!.id],
    )
    res.json({ success: true, data: rows })
  },
)

app.post(
  "/api/admin/templates/:id/favorite",
  requireAuth,
  requireRole("admin"),
  async (req: Request, res: Response) => {
    const exists = await query(
      `SELECT 1 FROM user_favorite_templates WHERE user_id = $1 AND template_id = $2`,
      [req.user!.id, req.params.id],
    )
    if ((exists.rowCount ?? 0) > 0) {
      await query(
        `DELETE FROM user_favorite_templates WHERE user_id = $1 AND template_id = $2`,
        [req.user!.id, req.params.id],
      )
      res.json({ success: true, isFavorite: false })
    } else {
      await query(
        `INSERT INTO user_favorite_templates (user_id, template_id) VALUES ($1,$2)`,
        [req.user!.id, req.params.id],
      )
      res.json({ success: true, isFavorite: true })
    }
  },
)

app.patch(
  "/api/admin/students/:id",
  requireAuth,
  requireRole("admin"),
  async (req: Request, res: Response) => {
    const { status } = req.body
    const subscriptionTier = null,
      roleId = null
    if (
      !["active", "suspended"].includes(status) ||
      req.params.id === req.user!.id
    ) {
      res.status(400).json({ message: "Invalid account update" })
      return
    }
    const upd = await query(
      `UPDATE users
     SET subscription_tier = COALESCE($1, subscription_tier),
         status = COALESCE($2, status),
         role_id = COALESCE($3, role_id)
     WHERE id = $4
     RETURNING id, email, name, role_id AS role, subscription_tier AS tier, status`,
      [subscriptionTier || null, status || null, roleId || null, req.params.id],
    )
    res.json({ success: true, data: upd.rows[0] })
  },
)

app.get(
  "/api/achievements",
  optionalAuth,
  async (req: Request, res: Response) => {
    const userId = req.user?.id || null
    const { rows } = await query(
      `SELECT a.id, a.title, a.description, a.icon, a.category, a.xp_reward AS "xpReward",
            a.milestone_target AS "milestoneTarget", a.badge_tier AS "badgeTier",
            ua.unlocked_at AS "unlockedAt", (ua.achievement_id IS NOT NULL) AS unlocked
     FROM achievements a
     LEFT JOIN user_achievements ua ON ua.achievement_id = a.id AND ua.user_id = $1
     ORDER BY a.sort_order ASC`,
      [userId],
    )
    res.json({ success: true, data: rows })
  },
)

app.use("/api", lmsRouter)
app.use("/api", badgesRouter)

app.use((err: any, _req: Request, res: Response, _next: any) => {
  console.error("Unhandled API Error:", err?.message || err)
  res.status(err?.status || 500).json({
    success: false,
    message: "The operation could not be completed.",
  })
})

app.listen(PORT, () => {
  console.log(`🚀 Astra Academy API running at http://localhost:${PORT}`)
})
