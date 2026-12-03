import bcrypt from "bcryptjs";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { pool, query } from "./pool.js";
import { INITIAL_COURSES } from "../data/coursesData.js";
import { buildFullCoursesCatalog } from "../data/extraCourses.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ROLES = [
  { id: "visitor", name: "Visitor", description: "Unauthenticated guest with public & free preview access" },
  { id: "student", name: "Student", description: "Authenticated learner with subscription-gated access" },
  { id: "instructor", name: "Instructor", description: "Course & quiz author with preview configuration rights" },
  { id: "admin", name: "Administrator", description: "Full platform administration, billing sync & RBAC control" },
];

const PERMISSIONS = [
  { id: "p_courses_read", code: "courses:read_public", resource: "courses", action: "read", description: "View public catalog & outlines" },
  { id: "p_courses_preview", code: "courses:preview_free", resource: "courses", action: "preview", description: "Access free preview lessons" },
  { id: "p_courses_enroll", code: "courses:enroll", resource: "courses", action: "enroll", description: "Enroll in courses" },
  { id: "p_lessons_complete", code: "lessons:complete", resource: "lessons", action: "complete", description: "Mark lessons complete & earn XP" },
  { id: "p_courses_create", code: "courses:create", resource: "courses", action: "create", description: "Create & edit courses in Studio" },
  { id: "p_courses_preview_cfg", code: "courses:configure_preview", resource: "courses", action: "configure", description: "Lock/unlock modules & lessons for preview" },
  { id: "p_dsa_solve", code: "dsa:solve", resource: "dsa", action: "solve", description: "Track DSA problem solutions & notes" },
  { id: "p_arena_submit", code: "arena:submit", resource: "arena", action: "submit", description: "Submit Arena quizzes & join battles" },
  { id: "p_notes_crud", code: "notes:crud", resource: "notes", action: "crud", description: "Manage personal notes & flashcards" },
  { id: "p_certs_claim", code: "certificates:claim", resource: "certificates", action: "claim", description: "Claim verified completion certificates" },
  { id: "p_admin_users", code: "admin:users", resource: "users", action: "manage", description: "Manage student accounts & tiers" },
  { id: "p_admin_stripe", code: "admin:stripe", resource: "billing", action: "sync", description: "Sync & update Stripe plans, prices & metadata" },
];

const ROLE_PERM_MAP: Record<string, string[]> = {
  visitor: ["p_courses_read", "p_courses_preview"],
  student: [
    "p_courses_read",
    "p_courses_preview",
    "p_courses_enroll",
    "p_lessons_complete",
    "p_dsa_solve",
    "p_arena_submit",
    "p_notes_crud",
    "p_certs_claim",
  ],
  instructor: [
    "p_courses_read",
    "p_courses_preview",
    "p_courses_enroll",
    "p_lessons_complete",
    "p_courses_create",
    "p_courses_preview_cfg",
    "p_dsa_solve",
    "p_arena_submit",
    "p_notes_crud",
    "p_certs_claim",
  ],
  admin: PERMISSIONS.map((p) => p.id),
};

const PLANS = [
  {
    id: "free",
    name: "Free Explorer",
    badge: "Free",
    tagline: "Explore free preview modules and start practicing foundational DSA.",
    is_popular: false,
    monthly_price_cents: 0,
    annual_monthly_price_cents: 0,
    annual_discount_pct: 0,
    cta_text: "Current Free Plan",
    sort_order: 0,
    features: [
      "Free preview modules on all masterclasses",
      "Access to 2 starter courses",
      "Daily problem limit: 5 problems/day",
      "Public Arena catalog",
    ],
    limits: {
      maxCoursesAccess: 2,
      dailyDsaProblemLimit: 5,
      verifiedCertificates: false,
      arena1v1Mode: false,
      aiCodeSandbox: false,
      courseStudioAccess: false,
    },
  },
  {
    id: "starter",
    name: "Starter Pass",
    badge: "Starter Tier",
    tagline: "For self-paced developers starting their tech and algorithmic journey.",
    is_popular: false,
    monthly_price_cents: 1900,
    annual_monthly_price_cents: 1500,
    annual_discount_pct: 20,
    cta_text: "Start 3-Day Free Trial",
    sort_order: 1,
    features: [
      "Access to 10 foundational courses",
      "Curated Pattern-Wise DSA Sheets (380+ problems)",
      "Daily problem limit: 10 problems/day",
      "Community Discord access",
      "Standard certificate generation",
    ],
    limits: {
      maxCoursesAccess: 10,
      dailyDsaProblemLimit: 10,
      verifiedCertificates: false,
      arena1v1Mode: false,
      aiCodeSandbox: true,
      courseStudioAccess: false,
    },
  },
  {
    id: "pro",
    name: "Pro All-Access",
    badge: "Most Popular",
    tagline: "For ambitious engineers advancing to Senior, Staff, and AI Architect roles.",
    is_popular: true,
    monthly_price_cents: 4900,
    annual_monthly_price_cents: 3900,
    annual_discount_pct: 20,
    cta_text: "Get Pro All-Access",
    sort_order: 2,
    features: [
      "Unlimited access to all 50+ masterclasses",
      "Unrestricted 620+ Pattern DSA Sheets & video solutions",
      "Unlimited daily problem practice",
      "Verified cryptographic certificates (LinkedIn shareable)",
      "Live 1v1 Battle Arena & timed hackathon leagues",
      "Interactive dynamic course studio with flowchart diagrams",
      "AI Code Debugging sandbox with real-time feedback",
    ],
    limits: {
      maxCoursesAccess: "unlimited",
      dailyDsaProblemLimit: "unlimited",
      verifiedCertificates: true,
      arena1v1Mode: true,
      aiCodeSandbox: true,
      courseStudioAccess: true,
      maxTeamSeats: 50,
    },
  },
  {
    id: "enterprise",
    name: "Team & Enterprise",
    badge: "Enterprise",
    tagline: "For engineering teams and orgs scaling technical excellence.",
    is_popular: false,
    monthly_price_cents: 9900,
    annual_monthly_price_cents: 7900,
    annual_discount_pct: 20,
    cta_text: "Talk to Sales",
    sort_order: 3,
    features: [
      "Everything in Pro All-Access for up to 50 engineers",
      "Custom internal Course Authoring Studio & custom blueprints",
      "Team skill analytics & progress dashboards",
      "Single Sign-On (SSO) & corporate invoicing",
      "Dedicated curriculum advisor & custom track pipelines",
      "Private live architecture workshops & mock interviews",
    ],
    limits: {
      maxCoursesAccess: "unlimited",
      dailyDsaProblemLimit: "unlimited",
      verifiedCertificates: true,
      arena1v1Mode: true,
      aiCodeSandbox: true,
      courseStudioAccess: true,
      maxTeamSeats: 50,
    },
  },
];

const ARENA_CHALLENGES = [
  {
    id: "quiz-langgraph-state",
    title: "LangGraph Cyclic State Memory Checkpoints",
    category: "ai",
    category_label: "AI & Multi-Agent",
    difficulty: "Architect",
    challenge_type: "quiz",
    points: 250,
    time_limit_sec: 300,
    solved_count: 1420,
    acceptance_rate: "64.2%",
    question: "How does LangGraph persist and resume cyclic multi-agent execution across human-in-the-loop pauses?",
    options: [
      "By storing full serialized graph snapshots in a Checkpointer keyed by thread_id",
      "By keeping all node closures in browser localStorage",
      "By restarting the DAG from the root node on every message",
      "By passing raw AST strings in HTTP headers",
    ],
    correct_index: 0,
    explanation: "LangGraph Checkpointers (PostgresSaver/MemorySaver) persist state snapshots keyed by thread_id after every superstep.",
    tags: ["LangGraph", "Agent Memory", "AI Agents", "Checkpointing"],
    icon_type: "ai",
    badge_config: { label: "Bestseller", icon: "🔥", gradient: "from-orange-500 to-rose-500" },
    action_style: "primary",
  },
  {
    id: "bench-react19-actions",
    title: "React 19 Server Action Optimistic State Mutation",
    category: "fullstack",
    category_label: "Full-Stack & React 19",
    difficulty: "Intermediate",
    challenge_type: "benchmark",
    points: 180,
    time_limit_sec: 360,
    solved_count: 2180,
    acceptance_rate: "74.5%",
    question: "Which hook pairs with React 19 Server Actions to immediately show pending UI state before server confirmation?",
    options: ["useOptimistic", "useLayoutEffect", "useImperativeHandle", "useDebugValue"],
    correct_index: 0,
    explanation: "useOptimistic lets you show an optimistic state update while an async Server Action is pending and automatically reverts on failure.",
    tags: ["React 19", "useOptimistic", "Server Actions", "RSC"],
    icon_type: "server",
    badge_config: { label: "Trending", icon: "⚡", gradient: "from-emerald-500 to-teal-500" },
    action_style: "primary",
  },
  {
    id: "quiz-rust-async",
    title: "High-Performance System Design & Rust Ownership",
    category: "rust",
    category_label: "Rust & Systems",
    difficulty: "Advanced",
    challenge_type: "quiz",
    points: 180,
    time_limit_sec: 480,
    solved_count: 3210,
    acceptance_rate: "82.1%",
    question: "Which Rust type allows thread-safe shared ownership across Tokio async tasks when paired with an async Mutex?",
    options: ["Arc<tokio::sync::Mutex<T>>", "Rc<RefCell<T>>", "Box<T>", "Cell<T>"],
    correct_index: 0,
    explanation: "Arc provides atomic reference counting across threads, and tokio::sync::Mutex can be held safely across .await points.",
    tags: ["Rust", "System Design", "Microservices", "Tokio"],
    icon_type: "code",
    badge_config: { label: "Popular", icon: "★", gradient: "from-blue-600 to-indigo-600" },
    action_style: "secondary",
  },
  {
    id: "sec-rust-mtls",
    title: "Zero-Trust Rust mTLS Token Signature Verifier",
    category: "security",
    category_label: "Cybersecurity",
    difficulty: "Architect",
    challenge_type: "coding",
    points: 220,
    time_limit_sec: 360,
    solved_count: 980,
    acceptance_rate: "52.8%",
    question: "Which cryptographic primitives ensure that a distributed trustless system maintains mutual identity verifiability?",
    options: [
      "X.509 Mutual TLS + Ed25519/RS256 short-lived signed JWTs",
      "Base64 encoded API keys in query params",
      "MD5 hashed session cookies without TLS",
      "Static shared passwords in client JS",
    ],
    correct_index: 0,
    explanation: "Mutual TLS authenticates both client and server transport certificates while Ed25519/RS256 JWTs provide verifiable service identity claims.",
    tags: ["Rust", "mTLS", "Zero-Trust", "JWT"],
    icon_type: "shield",
    badge_config: { label: "New", icon: "✦", gradient: "from-sky-500 to-blue-600" },
    action_style: "primary",
  },
  {
    id: "devops-argocd-drift",
    title: "Kubernetes ArgoCD GitOps Drift Resolution",
    category: "devops",
    category_label: "Cloud & DevOps",
    difficulty: "Intermediate",
    challenge_type: "benchmark",
    points: 160,
    time_limit_sec: 300,
    solved_count: 1690,
    acceptance_rate: "81.0%",
    question: "When a developer manually edits a live Kubernetes deployment in GitOps, how does ArgoCD self-heal?",
    options: [
      "The controller detects cluster-vs-Git diff and reconciles live state back to the Git manifest",
      "ArgoCD deletes the entire Kubernetes namespace",
      "ArgoCD commits the manual kubectl edit back to main automatically",
      "Nothing happens until a manual Helm upgrade runs",
    ],
    correct_index: 0,
    explanation: "With selfHeal enabled, ArgoCD continuously compares live Kubernetes state against the Git desired state and reverts unauthorized drift.",
    tags: ["Kubernetes", "ArgoCD", "GitOps", "DevOps"],
    icon_type: "cloud",
    badge_config: { label: "Popular", icon: "★", gradient: "from-indigo-500 to-purple-600" },
    action_style: "primary",
  },
  {
    id: "db-postgres-window",
    title: "PostgreSQL 18 Window Function Percentile Ranking",
    category: "database",
    category_label: "Database & SQL",
    difficulty: "Beginner",
    challenge_type: "quiz",
    points: 140,
    time_limit_sec: 240,
    solved_count: 2400,
    acceptance_rate: "88.2%",
    question: "Which PostgreSQL analytical window function assigns a continuous percentile rank from 0.0 to 1.0 without gaps?",
    options: ["PERCENT_RANK()", "ROW_NUMBER()", "LAG()", "COALESCE()"],
    correct_index: 0,
    explanation: "PERCENT_RANK() calculates the relative rank (rank - 1) / (total_rows - 1) as a continuous value between 0 and 1.",
    tags: ["PostgreSQL", "SQL", "Window", "Analytics"],
    icon_type: "database",
    badge_config: { label: "Database & SQL", icon: "🗄", gradient: "from-violet-600 to-purple-700" },
    action_style: "primary",
  },
];

const COURSE_TEMPLATES = [
  {
    id: "tpl-programming",
    title: "Programming & DSA Mastery",
    category: "Programming",
    difficulty: "Beginner",
    duration: "12h",
    lessons_count: 12,
    description: "Structured programming curriculum with interactive code labs, quizzes, and flowcharts.",
    modules: [],
  },
  {
    id: "tpl-ai-agents",
    title: "Agentic AI Systems Blueprint",
    category: "Technology",
    difficulty: "Advanced",
    duration: "18h",
    lessons_count: 16,
    description: "Build autonomous LangGraph agents, RAG pipelines, and tool-use sandboxes.",
    modules: [],
  },
  {
    id: "tpl-analytics",
    title: "Business & SQL Analytics",
    category: "Business",
    difficulty: "Intermediate",
    duration: "10h",
    lessons_count: 15,
    description: "Ready-made structure for PostgreSQL window functions, KPIs, and data storytelling.",
    modules: [],
  },
];

export async function runSeed() {
  console.log("🌱 Starting Astra Academy PostgreSQL seed...");

  // 1. Seed Roles & Permissions
  for (const r of ROLES) {
    await query(
      `INSERT INTO roles (id, name, description) VALUES ($1, $2, $3)
       ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description`,
      [r.id, r.name, r.description]
    );
  }
  for (const p of PERMISSIONS) {
    await query(
      `INSERT INTO permissions (id, code, resource, action, description) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (id) DO UPDATE SET code = EXCLUDED.code, description = EXCLUDED.description`,
      [p.id, p.code, p.resource, p.action, p.description]
    );
  }
  for (const [roleId, permIds] of Object.entries(ROLE_PERM_MAP)) {
    for (const permId of permIds) {
      await query(
        `INSERT INTO role_permissions (role_id, permission_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
        [roleId, permId]
      );
    }
  }

  // 2. Seed Subscription Plans
  for (const plan of PLANS) {
    await query(
      `INSERT INTO subscription_plans
        (id, name, badge, tagline, is_popular, monthly_price_cents, annual_monthly_price_cents, annual_discount_pct, cta_text, features, limits, stripe_metadata, sort_order)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$11::jsonb,$12)
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name,
         badge = EXCLUDED.badge,
         tagline = EXCLUDED.tagline,
         is_popular = EXCLUDED.is_popular,
         monthly_price_cents = EXCLUDED.monthly_price_cents,
         annual_monthly_price_cents = EXCLUDED.annual_monthly_price_cents,
         annual_discount_pct = EXCLUDED.annual_discount_pct,
         cta_text = EXCLUDED.cta_text,
         features = EXCLUDED.features,
         limits = EXCLUDED.limits,
         sort_order = EXCLUDED.sort_order`,
      [
        plan.id,
        plan.name,
        plan.badge,
        plan.tagline,
        plan.is_popular,
        plan.monthly_price_cents,
        plan.annual_monthly_price_cents,
        plan.annual_discount_pct,
        plan.cta_text,
        JSON.stringify(plan.features),
        JSON.stringify(plan.limits),
        plan.sort_order,
      ]
    );
  }

  // 3. Seed Default Student & Admin Users
  const studentHash = await bcrypt.hash("student123", 10);
  const adminHash = await bcrypt.hash("admin123", 10);

  const studentRes = await query<{ id: string }>(
    `INSERT INTO users (email, password_hash, name, avatar, title, role_id, subscription_tier, xp, streak, daily_problems_solved, is_trial_active, trial_ends_at)
     VALUES ($1,$2,$3,$4,$5,'student','pro',1450,14,4,TRUE, NOW() + INTERVAL '3 days')
     ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name
     RETURNING id`,
    ["student@astra.edu", studentHash, "Alex Morgan", "AM", "Aspiring AI & Full-Stack Engineer"]
  );
  const studentId = studentRes.rows[0].id;

  const adminRes = await query<{ id: string }>(
    `INSERT INTO users (email, password_hash, name, avatar, title, role_id, subscription_tier, xp, streak, daily_problems_solved, is_trial_active)
     VALUES ($1,$2,$3,$4,$5,'admin','enterprise',4900,42,0,FALSE)
     ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name
     RETURNING id`,
    ["admin@astra.edu", adminHash, "Dr. Sarah Chen", "SC", "Head of Curriculum & Platform Admin"]
  );
  const adminId = adminRes.rows[0].id;

  // 4. Seed 6 Full-Fledged Real Courses (DSA, System Design, AI, Java, English, React)
  const fullCourses = buildFullCoursesCatalog(INITIAL_COURSES);
  const keepCourseIds = fullCourses.map((c) => c.id);
  await query(`DELETE FROM courses WHERE NOT (id = ANY($1::text[]))`, [keepCourseIds]);

  for (const c of fullCourses) {
    const requiredTier = c.price === 0 ? "free" : "pro";
    await query(
      `INSERT INTO courses
        (id, slug, title, tagline, description, category, category_label, level, duration, lessons_count, students_count, rating, reviews_count, price_cents, required_tier, featured, bestseller, is_published, banner_gradient, thumbnail_url, instructor, skills, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,TRUE,$18,$19,$20::jsonb,$21::jsonb,$22)
       ON CONFLICT (id) DO UPDATE SET
         title = EXCLUDED.title,
         tagline = EXCLUDED.tagline,
         description = EXCLUDED.description,
         category = EXCLUDED.category,
         category_label = EXCLUDED.category_label,
         duration = EXCLUDED.duration,
         lessons_count = EXCLUDED.lessons_count,
         price_cents = EXCLUDED.price_cents,
         required_tier = EXCLUDED.required_tier,
         banner_gradient = EXCLUDED.banner_gradient,
         thumbnail_url = EXCLUDED.thumbnail_url,
         skills = EXCLUDED.skills`,
      [
        c.id,
        c.slug,
        c.title,
        c.tagline,
        c.description,
        c.category,
        c.categoryLabel,
        c.level,
        c.duration,
        c.lessonsCount,
        c.studentsCount,
        c.rating,
        c.reviewsCount,
        Math.round((c.price || 0) * 100),
        requiredTier,
        Boolean(c.featured),
        Boolean(c.bestseller),
        c.bannerGradient,
        c.thumbnailUrl || null,
        JSON.stringify(c.instructor || {}),
        JSON.stringify(c.skills || []),
        adminId,
      ]
    );

    for (let mIdx = 0; mIdx < (c.modules || []).length; mIdx++) {
      const mod = c.modules[mIdx];
      const modPreview = mIdx === 0;
      await query(
        `INSERT INTO course_modules (id, course_id, title, duration, sort_order, is_free_preview, required_tier)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, duration = EXCLUDED.duration, sort_order = EXCLUDED.sort_order`,
        [mod.id, c.id, mod.title, mod.duration, mIdx, modPreview, modPreview ? "free" : "pro"]
      );

      for (let lIdx = 0; lIdx < (mod.lessons || []).length; lIdx++) {
        const l = mod.lessons[lIdx];
        const lessonPreview = mIdx === 0 && lIdx === 0;
        await query(
          `INSERT INTO course_lessons (id, module_id, course_id, title, duration, lesson_type, sort_order, is_free_preview, required_tier)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
           ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, duration = EXCLUDED.duration, sort_order = EXCLUDED.sort_order`,
          [l.id, mod.id, c.id, l.title, l.duration, l.type, lIdx, lessonPreview, lessonPreview ? "free" : "pro"]
        );

        await query(
          `INSERT INTO lesson_contents
            (lesson_id, summary, notes, video_url, transcript, timestamps, code_snippet, lab_objective, expected_output, content_blocks, quizzes, resources, flashcards)
           VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10::jsonb,$11::jsonb,$12::jsonb,$13::jsonb)
           ON CONFLICT (lesson_id) DO UPDATE SET
             summary = EXCLUDED.summary,
             notes = EXCLUDED.notes,
             video_url = EXCLUDED.video_url,
             code_snippet = EXCLUDED.code_snippet,
             lab_objective = EXCLUDED.lab_objective,
             expected_output = EXCLUDED.expected_output,
             content_blocks = EXCLUDED.content_blocks,
             quizzes = EXCLUDED.quizzes,
             resources = EXCLUDED.resources,
             flashcards = EXCLUDED.flashcards`,
          [
            l.id,
            l.summary || "",
            l.notes || "",
            l.videoUrl || null,
            l.transcript || null,
            JSON.stringify(l.timestamps || []),
            l.codeSnippet || null,
            l.labObjective || null,
            l.expectedOutput || null,
            JSON.stringify(l.blocks || []),
            JSON.stringify(l.quizzes || (l.quiz ? [l.quiz] : [])),
            JSON.stringify(l.resources || []),
            JSON.stringify(l.flashcards || []),
          ]
        );
      }
    }
  }

  // Enroll student in initial courses
  for (const cid of ["dsa-mastery", "react-19-modern-architecture", "java-core-spring-boot"]) {
    await query(
      `INSERT INTO enrollments (user_id, course_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [studentId, cid]
    );
  }

  // 5. Seed DSA Sheets from sheetsData.json
  const sheetsPath = path.join(__dirname, "..", "data", "sheetsData.json");
  if (fs.existsSync(sheetsPath)) {
    const raw = JSON.parse(fs.readFileSync(sheetsPath, "utf8"));
    const sheets = raw.sheets || [];
    for (let sIdx = 0; sIdx < sheets.length; sIdx++) {
      const s = sheets[sIdx];
      await query(
        `INSERT INTO dsa_sheets (id, slug, name, description, sort_order)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description`,
        [s.id || s.slug, s.slug, s.name, s.description || "", sIdx]
      );

      for (let tIdx = 0; tIdx < (s.topics || []).length; tIdx++) {
        const t = s.topics[tIdx];
        const topicId = t.id || `${s.slug}-topic-${tIdx}`;
        await query(
          `INSERT INTO dsa_topics (id, sheet_id, name, description, sort_order)
           VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name`,
          [topicId, s.id || s.slug, t.name, t.description || "", tIdx]
        );

        for (let pIdx = 0; pIdx < (t.patterns || []).length; pIdx++) {
          const pat = t.patterns[pIdx];
          const patId = pat.id || `${topicId}-pat-${pIdx}`;
          await query(
            `INSERT INTO dsa_patterns (id, topic_id, name, identification, strategy, sort_order)
             VALUES ($1,$2,$3,$4,$5,$6)
             ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name`,
            [patId, topicId, pat.name, pat.identification || "", pat.strategy || "", pIdx]
          );

          for (let prIdx = 0; prIdx < (pat.problems || []).length; prIdx++) {
            const prob = pat.problems[prIdx];
            const probId = prob.id || `${patId}-prob-${prIdx}`;
            const diff = ["EASY", "MEDIUM", "HARD"].includes((prob.difficulty || "").toUpperCase())
              ? prob.difficulty.toUpperCase()
              : "MEDIUM";
            await query(
              `INSERT INTO dsa_problems
                (id, pattern_id, title, difficulty, reference, leetcode_url, gfg_url, video_url, hints, notes, companies, is_pro_only, sort_order)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11::jsonb,$12,$13)
               ON CONFLICT (id) DO NOTHING`,
              [
                probId,
                patId,
                prob.title,
                diff,
                prob.reference || null,
                prob.leetcodeUrl || null,
                prob.gfgUrl || null,
                prob.videoUrl || prob.youtubeUrl || null,
                JSON.stringify(prob.hints || []),
                prob.notes || null,
                JSON.stringify(prob.companies || []),
                diff === "HARD",
                prIdx,
              ]
            );
          }
        }
      }
    }
  }

  // 6. Seed Arena Challenges, Hackathons, Templates & Certificate
  for (const ch of ARENA_CHALLENGES) {
    await query(
      `INSERT INTO arena_challenges
        (id, title, category, category_label, difficulty, challenge_type, points, time_limit_sec, solved_count, acceptance_rate, question, options, correct_index, explanation, tags, icon_type, badge_config, action_style, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15::jsonb,$16,$17::jsonb,$18,$19)
       ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, points = EXCLUDED.points`,
      [
        ch.id,
        ch.title,
        ch.category,
        ch.category_label,
        ch.difficulty,
        ch.challenge_type,
        ch.points,
        ch.time_limit_sec,
        ch.solved_count,
        ch.acceptance_rate,
        ch.question,
        JSON.stringify(ch.options),
        ch.correct_index,
        ch.explanation,
        JSON.stringify(ch.tags),
        ch.icon_type,
        JSON.stringify(ch.badge_config),
        ch.action_style,
        adminId,
      ]
    );
  }

  await query(
    `INSERT INTO hackathons (id, title, description, starts_at, ends_at, prize_pool, difficulty, status, created_by)
     VALUES ('hack-astra-2026', 'Astra AI Systems Speed Hackathon 2026', 'Build a production multi-agent workflow with deterministic evals in 48 hours.', NOW() + INTERVAL '7 days', NOW() + INTERVAL '9 days', '$5,000 + Enterprise Licenses', 'Advanced', 'upcoming', $1)
     ON CONFLICT (id) DO NOTHING`,
    [adminId]
  );

  for (const tpl of COURSE_TEMPLATES) {
    await query(
      `INSERT INTO course_templates (id, title, category, difficulty, duration, lessons_count, description, modules)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)
       ON CONFLICT (id) DO NOTHING`,
      [tpl.id, tpl.title, tpl.category, tpl.difficulty, tpl.duration, tpl.lessons_count, tpl.description, JSON.stringify(tpl.modules)]
    );
  }

  await query(
    `INSERT INTO certificates (credential_id, user_id, course_id, course_title, student_name, instructor_name, skills)
     VALUES ('ASTRA-CERT-8849-2026', $1, 'react-19-modern-architecture', 'React 19 & Modern Frontend Architecture', 'Alex Morgan', 'Maya Lin', '["React 19","Custom Hooks","Server Components","TypeScript"]'::jsonb)
     ON CONFLICT (credential_id) DO NOTHING`,
    [studentId]
  );

  // 7. Seed sample notes & flashcards for demo student if none exist
  const noteCount = await query(`SELECT COUNT(*)::int AS c FROM user_notes WHERE user_id = $1`, [studentId]);
  if (noteCount.rows[0].c === 0) {
    await query(
      `INSERT INTO user_notes (user_id, course_id, course_title, lesson_id, lesson_title, note_text, snippet, language, folder, tags)
       VALUES
       ($1, 'ai-agents-llm-systems', 'AI Engineering, RAG & Autonomous LLM Systems', 'ai-1-1', 'How Transformers Predict Tokens: Self-Attention & KV Cache', 'Key concept: KV caching stores past Key and Value tensors so autoregressive decoding avoids O(N^2) recomputation.', 'function attention(Q, K, V) { /* scaled dot product */ }', 'TypeScript', 'Architecture', '["Transformers","LLM","AI"]'::jsonb),
       ($1, 'react-19-modern-architecture', 'React 19 & Modern Frontend Architecture', 'react-1-1', 'How React Renders: Virtual DOM, Keys & Fiber Reconciliation', 'Keep render functions pure and use stable IDs as keys for dynamic lists.', 'const [optimistic, addOptimistic] = useOptimistic(state, updateFn);', 'TypeScript', 'React', '["React 19","Fiber","Hooks"]'::jsonb)`,
      [studentId]
    );
  }

  const fcCount = await query(`SELECT COUNT(*)::int AS c FROM user_flashcards WHERE user_id = $1`, [studentId]);
  if (fcCount.rows[0].c === 0) {
    await query(
      `INSERT INTO user_flashcards (user_id, course_id, category, front, back, mastered)
       VALUES
       ($1, 'ai-agents-llm-systems', 'AI & Hybrid RAG', 'Why combine dense embeddings with BM25 lexical search?', 'BM25 catches exact keywords, IDs, and acronyms while dense vectors capture semantic meaning.', FALSE),
       ($1, 'react-19-modern-architecture', 'React 19', 'What is the role of useOptimistic in React 19?', 'It renders an immediate optimistic UI state while an async action is pending and reconciles on completion.', TRUE)`,
      [studentId]
    );
  }

  // 8. Seed Achievements & Milestones
  const ACHIEVEMENTS = [
    { id: "ach-first-enroll", title: "Journey Begins", description: "Enrolled in your first Astra Academy masterclass", icon: "🚀", category: "learning", xp_reward: 50, milestone_target: 1, badge_tier: "bronze", sort_order: 1 },
    { id: "ach-first-lesson", title: "First Step Mastered", description: "Completed your first interactive lesson", icon: "✅", category: "learning", xp_reward: 100, milestone_target: 1, badge_tier: "bronze", sort_order: 2 },
    { id: "ach-module-5", title: "Momentum Builder", description: "Completed 5 lessons across masterclasses", icon: "⚡", category: "learning", xp_reward: 200, milestone_target: 5, badge_tier: "silver", sort_order: 3 },
    { id: "ach-dsa-hunter", title: "Pattern Hunter", description: "Solved 3+ DSA pattern problems", icon: "🧠", category: "dsa", xp_reward: 150, milestone_target: 3, badge_tier: "silver", sort_order: 4 },
    { id: "ach-arena-victor", title: "Arena Challenger", description: "Solved your first Arena architecture challenge", icon: "⚔️", category: "arena", xp_reward: 150, milestone_target: 1, badge_tier: "silver", sort_order: 5 },
    { id: "ach-note-architect", title: "Knowledge Architect", description: "Saved 2+ code snippets or revision notes", icon: "📝", category: "notes", xp_reward: 75, milestone_target: 2, badge_tier: "bronze", sort_order: 6 },
    { id: "ach-streak-14", title: "14-Day Unstoppable", description: "Maintained a 14-day engineering learning streak", icon: "🔥", category: "streak", xp_reward: 300, milestone_target: 14, badge_tier: "gold", sort_order: 7 },
    { id: "ach-course-grad", title: "Certified Architect", description: "Earned a verified course completion certificate", icon: "🏆", category: "learning", xp_reward: 500, milestone_target: 1, badge_tier: "platinum", sort_order: 8 },
  ];

  for (const a of ACHIEVEMENTS) {
    await query(
      `INSERT INTO achievements (id, title, description, icon, category, xp_reward, milestone_target, badge_tier, sort_order)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, description = EXCLUDED.description, xp_reward = EXCLUDED.xp_reward`,
      [a.id, a.title, a.description, a.icon, a.category, a.xp_reward, a.milestone_target, a.badge_tier, a.sort_order]
    );
  }

  for (const achId of ["ach-first-enroll", "ach-first-lesson", "ach-note-architect", "ach-streak-14", "ach-course-grad"]) {
    await query(
      `INSERT INTO user_achievements (user_id, achievement_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [studentId, achId]
    );
  }

  console.log("✅ Astra Academy PostgreSQL seed completed successfully.");
}

// Allow running directly via `node --loader ts-node/esm src/db/seed.ts`
if (process.argv[1] && process.argv[1].includes("seed")) {
  runSeed()
    .then(async () => {
      await pool.end();
      process.exit(0);
    })
    .catch(async (err) => {
      console.error("❌ Seed failed:", err);
      await pool.end();
      process.exit(1);
    });
}
