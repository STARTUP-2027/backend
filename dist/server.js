import express from "express";
import cors from "cors";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { INITIAL_COURSES } from "./data/coursesData.js";
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const app = express();
const PORT = process.env.PORT || 5000;
// Middleware
app.use(cors({
    origin: ["http://localhost:3000", "http://localhost:5173", "http://127.0.0.1:3000"],
    credentials: true,
}));
app.use(express.json({ limit: "15mb" }));
// ================= IN-MEMORY DATA STORE (DB READY) =================
let courses = [...INITIAL_COURSES];
// Load DSA Sheets data safely from disk
let sheetsData = null;
try {
    const sheetsPath = path.join(__dirname, "data", "sheetsData.json");
    if (fs.existsSync(sheetsPath)) {
        sheetsData = JSON.parse(fs.readFileSync(sheetsPath, "utf8"));
    }
}
catch (err) {
    console.error("Failed to load sheetsData.json:", err);
}
// User state
const DEFAULT_STUDENT = {
    id: "std_01",
    email: "student@astra.edu",
    name: "Alex Morgan",
    role: "student",
    avatar: "AM",
    title: "Aspiring AI & Full-Stack Engineer",
    xp: 1450,
    streak: 14,
    enrolledCourseIds: ["ai-agents-masterclass", "fullstack-react-nextjs", "rust-systems"],
    completedLessonIds: ["ai-1-1", "ai-1-2", "ai-1-3", "fs-1-1", "fs-1-2"],
    subscriptionTier: "pro",
    isTrialActive: true,
    trialDaysLeft: 3,
    dailyProblemsSolved: 4,
    lastSolvedDate: new Date().toISOString().split("T")[0],
};
const DEFAULT_ADMIN = {
    id: "adm_01",
    email: "admin@astra.edu",
    name: "Dr. Sarah Chen",
    role: "admin",
    avatar: "SC",
    title: "Head of Curriculum & Platform Admin",
    xp: 4900,
    streak: 42,
    enrolledCourseIds: ["ai-agents-masterclass", "fullstack-react-nextjs", "rust-systems", "cloud-devops-k8s"],
    completedLessonIds: [],
    subscriptionTier: "enterprise",
    isTrialActive: false,
    dailyProblemsSolved: 0,
};
let currentUser = { ...DEFAULT_STUDENT };
// Subscription Plans
const SUBSCRIPTION_PLANS = [
    {
        id: "starter",
        name: "Starter Pass",
        badge: "Free Tier",
        tagline: "For self-paced developers starting their tech and algorithmic journey.",
        monthlyPrice: 19,
        annualMonthlyPrice: 15,
        annualDiscountPct: 20,
        currency: "USD",
        ctaText: "Start 3-Day Free Trial",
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
        isPopular: true,
        tagline: "For ambitious engineers advancing to Senior, Staff, and AI Architect roles.",
        monthlyPrice: 49,
        annualMonthlyPrice: 39,
        annualDiscountPct: 20,
        currency: "USD",
        ctaText: "Get Pro All-Access",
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
        },
    },
    {
        id: "enterprise",
        name: "Team & Enterprise",
        badge: "Enterprise",
        tagline: "For engineering teams and orgs scaling technical excellence.",
        monthlyPrice: 99,
        annualMonthlyPrice: 79,
        annualDiscountPct: 20,
        currency: "USD",
        ctaText: "Talk to Sales",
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
        },
    },
];
// Dynamic Modal Configurations
const MODAL_CONFIG = {
    upgradeModal: {
        badge: "Subscription Required",
        title: "Unlock Astra Pro All-Access",
        subtitle: "To access this masterclass and unlimited algorithmic patterns, activate your 3-day free trial or upgrade to Pro.",
        priceDisplay: "$39/mo billed annually (Save 20%)",
        annualDiscountBadge: "SAVE 20%",
        ctaPrimary: "Start 3-Day Free Trial",
        ctaSecondary: "View Membership Plans",
        guaranteeNotice: "Cancel anytime with 1 click. Zero commitments.",
        perks: [
            { icon: "⚡", text: "Unlimited access to all 50+ engineering masterclasses" },
            { icon: "🧠", text: "620+ Pattern-Wise DSA Sheet with video solutions & editorials" },
            { icon: "🏆", text: "Verified cryptographic completion certificates (LinkedIn shareable)" },
            { icon: "🤖", text: "Interactive Code Sandbox, dynamic SVG diagrams & quiz assessments" },
            { icon: "⚔️", text: "Live 1v1 Contest Arena & weekly speed hackathons" },
        ],
    },
    limitReachedModal: {
        title: "Daily Practice Limit Reached",
        subtitle: "Free tier accounts are limited to 10 DSA problems per day. Upgrade to Pro for unlimited solutions, hints, and video breakdowns.",
        ctaText: "Unlock Unlimited Practice",
        perks: [
            { icon: "🚀", text: "Unlimited daily submissions across all 620+ problems" },
            { icon: "💡", text: "Instant editorial solutions & video code walkthroughs" },
            { icon: "📊", text: "Company-specific interview tags (Google, Amazon, Meta, Stripe)" },
        ],
    },
};
// ================= REST API ROUTES =================
// Healthcheck (AWS ALB target)
app.get("/api/health", (_req, res) => {
    res.json({
        status: "ok",
        service: "Astra Academy Node.js API",
        uptime: process.uptime(),
        timestamp: new Date().toISOString(),
    });
});
// ================= 1. SUBSCRIPTION & SECURITY APIS =================
// GET /api/subscription/plans
app.get("/api/subscription/plans", (_req, res) => {
    res.json({ success: true, data: SUBSCRIPTION_PLANS });
});
// GET /api/subscription/status
app.get("/api/subscription/status", (_req, res) => {
    const today = new Date().toISOString().split("T")[0];
    if (currentUser.lastSolvedDate !== today) {
        currentUser.dailyProblemsSolved = 0;
        currentUser.lastSolvedDate = today;
    }
    const currentPlan = SUBSCRIPTION_PLANS.find((p) => p.id === currentUser.subscriptionTier) || SUBSCRIPTION_PLANS[0];
    const isUnlimited = currentPlan.limits.dailyDsaProblemLimit === "unlimited";
    const dailyLimit = isUnlimited ? 999999 : currentPlan.limits.dailyDsaProblemLimit;
    const remainingProblems = Math.max(0, dailyLimit - currentUser.dailyProblemsSolved);
    res.json({
        success: true,
        tier: currentUser.subscriptionTier,
        plan: currentPlan,
        isTrialActive: Boolean(currentUser.isTrialActive),
        trialDaysLeft: currentUser.trialDaysLeft ?? 0,
        dailyLimit: isUnlimited ? "unlimited" : dailyLimit,
        dailyProblemsSolved: currentUser.dailyProblemsSolved,
        remainingProblems: isUnlimited ? "unlimited" : remainingProblems,
        canAccessStudio: currentPlan.limits.courseStudioAccess || currentUser.role === "admin",
        canAccessArena: currentPlan.limits.arena1v1Mode,
        canClaimCertificate: currentPlan.limits.verifiedCertificates,
    });
});
// GET /api/subscription/modal-config
app.get("/api/subscription/modal-config", (_req, res) => {
    res.json({ success: true, data: MODAL_CONFIG });
});
// POST /api/subscription/check-access (Security Gate)
app.post("/api/subscription/check-access", (req, res) => {
    const { resourceType, resourceId } = req.body;
    if (currentUser.role === "admin") {
        res.json({ allowed: true });
        return;
    }
    if (resourceType === "course") {
        const course = courses.find((c) => c.id === resourceId || c.slug === resourceId);
        if (!course) {
            res.status(404).json({ allowed: false, message: "Course not found" });
            return;
        }
        const isEnrolled = currentUser.enrolledCourseIds.includes(course.id);
        const hasActiveSubscription = currentUser.subscriptionTier === "pro" ||
            currentUser.subscriptionTier === "enterprise" ||
            currentUser.isTrialActive;
        if (course.price === 0 || isEnrolled || hasActiveSubscription) {
            res.json({ allowed: true });
            return;
        }
        res.json({
            allowed: false,
            reason: "subscription_required",
            modalConfig: MODAL_CONFIG.upgradeModal,
        });
        return;
    }
    if (resourceType === "dsa_problem") {
        const currentPlan = SUBSCRIPTION_PLANS.find((p) => p.id === currentUser.subscriptionTier) || SUBSCRIPTION_PLANS[0];
        const isUnlimited = currentPlan.limits.dailyDsaProblemLimit === "unlimited";
        if (!isUnlimited && currentUser.dailyProblemsSolved >= currentPlan.limits.dailyDsaProblemLimit) {
            res.json({
                allowed: false,
                reason: "limit_reached",
                modalConfig: MODAL_CONFIG.limitReachedModal,
            });
            return;
        }
        res.json({ allowed: true });
        return;
    }
    res.json({ allowed: true });
});
// POST /api/subscription/upgrade
app.post("/api/subscription/upgrade", (req, res) => {
    const { planId, startTrial } = req.body;
    if (startTrial) {
        currentUser.isTrialActive = true;
        currentUser.trialDaysLeft = 3;
        currentUser.subscriptionTier = "pro";
        res.json({
            success: true,
            message: "3-Day Pro Trial activated successfully!",
            user: currentUser,
        });
        return;
    }
    if (planId === "starter" || planId === "pro" || planId === "enterprise") {
        currentUser.subscriptionTier = planId;
        currentUser.isTrialActive = false;
        res.json({
            success: true,
            message: `Upgraded to ${planId.toUpperCase()} plan successfully!`,
            user: currentUser,
        });
        return;
    }
    res.status(400).json({ success: false, message: "Invalid planId provided" });
});
// ================= 2. COURSES API =================
// GET /api/courses
app.get("/api/courses", (req, res) => {
    const { category, level, q } = req.query;
    let filtered = [...courses];
    if (category && typeof category === "string" && category !== "all") {
        filtered = filtered.filter((c) => c.category === category || c.categoryLabel.toLowerCase().includes(category.toLowerCase()));
    }
    if (level && typeof level === "string" && level !== "all") {
        filtered = filtered.filter((c) => c.level.toLowerCase() === level.toLowerCase());
    }
    if (q && typeof q === "string") {
        const query = q.toLowerCase();
        filtered = filtered.filter((c) => c.title.toLowerCase().includes(query) ||
            c.description.toLowerCase().includes(query) ||
            c.skills.some((s) => s.toLowerCase().includes(query)));
    }
    res.json({ success: true, count: filtered.length, data: filtered });
});
// GET /api/courses/:id
app.get("/api/courses/:id", (req, res) => {
    const { id } = req.params;
    const course = courses.find((c) => c.id === id || c.slug === id);
    if (!course) {
        res.status(404).json({ success: false, message: `Course '${id}' not found` });
        return;
    }
    res.json({ success: true, data: course });
});
// GET /api/courses/:id/lessons/:lessonId (Secure Lesson Content Delivery)
app.get("/api/courses/:id/lessons/:lessonId", (req, res) => {
    const { id, lessonId } = req.params;
    const course = courses.find((c) => c.id === id || c.slug === id);
    if (!course) {
        res.status(404).json({ success: false, message: "Course not found" });
        return;
    }
    let foundLesson = null;
    for (const mod of course.modules) {
        const l = mod.lessons.find((item) => item.id === lessonId);
        if (l) {
            foundLesson = l;
            break;
        }
    }
    if (!foundLesson) {
        res.status(404).json({ success: false, message: "Lesson not found" });
        return;
    }
    res.json({ success: true, lesson: foundLesson });
});
// POST /api/courses (Create or Update with Dynamic Blocks)
app.post("/api/courses", (req, res) => {
    const newCourseData = req.body;
    if (!newCourseData.title) {
        res.status(400).json({ success: false, message: "Course title is required" });
        return;
    }
    const existingIndex = courses.findIndex((c) => c.id === newCourseData.id || c.slug === newCourseData.slug);
    if (existingIndex >= 0) {
        courses[existingIndex] = { ...courses[existingIndex], ...newCourseData };
        res.json({ success: true, message: "Course updated successfully", data: courses[existingIndex] });
    }
    else {
        const newCourse = {
            ...newCourseData,
            id: newCourseData.id || newCourseData.slug || `course-${Date.now()}`,
            studentsCount: newCourseData.studentsCount || 1,
            rating: newCourseData.rating || 5.0,
            reviewsCount: newCourseData.reviewsCount || 1,
        };
        courses.unshift(newCourse);
        res.status(201).json({ success: true, message: "Course created successfully", data: newCourse });
    }
});
// DELETE /api/courses/:id
app.delete("/api/courses/:id", (req, res) => {
    const { id } = req.params;
    const initialLen = courses.length;
    courses = courses.filter((c) => c.id !== id && c.slug !== id);
    if (courses.length === initialLen) {
        res.status(404).json({ success: false, message: "Course not found" });
        return;
    }
    res.json({ success: true, message: "Course deleted successfully" });
});
// ================= 3. DSA SHEETS API (Lightweight On-Demand Data Delivery) =================
// GET /api/dsa-sheets (Metadata index only)
app.get("/api/dsa-sheets", (_req, res) => {
    if (!sheetsData || !sheetsData.sheets) {
        res.status(500).json({ success: false, message: "DSA sheets data not loaded" });
        return;
    }
    const sheetsSummary = sheetsData.sheets.map((s) => {
        let totalProblems = 0;
        (s.topics || []).forEach((t) => {
            (t.patterns || []).forEach((p) => {
                totalProblems += (p.problems || []).length;
            });
        });
        return {
            id: s.id,
            slug: s.slug,
            name: s.name,
            description: s.description,
            topicsCount: (s.topics || []).length,
            problemsCount: totalProblems || s.problemCount || 385,
        };
    });
    res.json({
        success: true,
        sheets: sheetsSummary,
    });
});
// GET /api/dsa-sheets/:slug (Detailed Sheet with Topics, Patterns & Gated Problems)
app.get("/api/dsa-sheets/:slug", (req, res) => {
    if (!sheetsData || !sheetsData.sheets) {
        res.status(500).json({ success: false, message: "DSA sheets data not loaded" });
        return;
    }
    const { slug } = req.params;
    const sheet = sheetsData.sheets.find((s) => s.slug === slug);
    if (!sheet) {
        res.status(404).json({ success: false, message: `Sheet '${slug}' not found` });
        return;
    }
    const isPro = currentUser.subscriptionTier === "pro" || currentUser.subscriptionTier === "enterprise" || currentUser.role === "admin";
    // Sanitize and gate solutions/hints based on subscription
    const sanitizedTopics = (sheet.topics || []).map((t) => ({
        ...t,
        patterns: (t.patterns || []).map((p) => ({
            ...p,
            problems: (p.problems || []).map((prob) => {
                const isHard = prob.difficulty === "HARD";
                const isLocked = isHard && !isPro;
                return {
                    ...prob,
                    isLocked,
                    hint: isLocked ? "🔒 Upgrade to Astra Pro to reveal editorial hints & solution" : prob.hint,
                    youtubeUrl: isLocked ? undefined : prob.youtubeUrl,
                };
            }),
        })),
    }));
    res.json({
        success: true,
        sheet: {
            ...sheet,
            topics: sanitizedTopics,
        },
    });
});
// POST /api/dsa-sheets/solve (Track Solved Problems & Check Daily Limit)
app.post("/api/dsa-sheets/solve", (req, res) => {
    const { problemId } = req.body;
    if (!problemId) {
        res.status(400).json({ success: false, message: "problemId is required" });
        return;
    }
    const today = new Date().toISOString().split("T")[0];
    if (currentUser.lastSolvedDate !== today) {
        currentUser.dailyProblemsSolved = 0;
        currentUser.lastSolvedDate = today;
    }
    const currentPlan = SUBSCRIPTION_PLANS.find((p) => p.id === currentUser.subscriptionTier) || SUBSCRIPTION_PLANS[0];
    const isUnlimited = currentPlan.limits.dailyDsaProblemLimit === "unlimited";
    const dailyLimit = isUnlimited ? 999999 : currentPlan.limits.dailyDsaProblemLimit;
    if (!isUnlimited && currentUser.dailyProblemsSolved >= dailyLimit) {
        res.status(403).json({
            success: false,
            message: "Daily problem limit reached for Free Tier",
            modalConfig: MODAL_CONFIG.limitReachedModal,
        });
        return;
    }
    currentUser.dailyProblemsSolved += 1;
    currentUser.xp += 25; // +25 XP per problem
    res.json({
        success: true,
        dailyProblemsSolved: currentUser.dailyProblemsSolved,
        remainingToday: isUnlimited ? "unlimited" : Math.max(0, dailyLimit - currentUser.dailyProblemsSolved),
        xp: currentUser.xp,
    });
});
// ================= 4. AUTHENTICATION & PROFILE API =================
// POST /api/auth/login
app.post("/api/auth/login", (req, res) => {
    const { email, password } = req.body;
    const cleanEmail = (email || "").trim().toLowerCase();
    const cleanPass = (password || "").trim();
    if ((cleanEmail === "student@astra.edu" || cleanEmail === "student") && cleanPass === "student123") {
        currentUser = { ...DEFAULT_STUDENT };
        res.json({ success: true, user: currentUser });
        return;
    }
    if ((cleanEmail === "admin@astra.edu" || cleanEmail === "admin") && cleanPass === "admin123") {
        currentUser = { ...DEFAULT_ADMIN };
        res.json({ success: true, user: currentUser });
        return;
    }
    if (cleanEmail && cleanPass) {
        const role = cleanEmail.includes("admin") ? "admin" : "student";
        currentUser = {
            id: `usr-${Date.now()}`,
            email: cleanEmail,
            name: cleanEmail.split("@")[0].charAt(0).toUpperCase() + cleanEmail.split("@")[0].slice(1),
            role,
            avatar: cleanEmail.substring(0, 2).toUpperCase(),
            title: role === "admin" ? "Platform Administrator" : "Astra Academy Student",
            xp: 100,
            streak: 1,
            enrolledCourseIds: [],
            completedLessonIds: [],
            subscriptionTier: role === "admin" ? "enterprise" : "free",
            isTrialActive: false,
            dailyProblemsSolved: 0,
        };
        res.json({ success: true, user: currentUser });
        return;
    }
    res.status(401).json({ success: false, message: "Invalid credentials" });
});
// GET /api/user/profile
app.get("/api/user/profile", (_req, res) => {
    res.json({ success: true, user: currentUser });
});
// POST /api/enroll
app.post("/api/enroll", (req, res) => {
    const { courseId } = req.body;
    if (!courseId) {
        res.status(400).json({ success: false, message: "courseId is required" });
        return;
    }
    if (!currentUser.enrolledCourseIds.includes(courseId)) {
        currentUser.enrolledCourseIds.push(courseId);
        currentUser.xp += 50;
    }
    res.json({
        success: true,
        message: "Enrolled successfully",
        enrolledCourseIds: currentUser.enrolledCourseIds,
        xp: currentUser.xp,
    });
});
// ================= 5. CONTESTS & ARENA API =================
app.get("/api/contests", (_req, res) => {
    res.json({
        success: true,
        data: [
            {
                id: "quiz-langgraph-state",
                title: "LangGraph Cyclic State Memory Checkpoints",
                category: "AI & MULTI-AGENT",
                difficulty: "ARCHITECT",
                xp: 250,
                timer: "3 min",
                solvedCount: 1420,
                acceptanceRate: "64.2%",
            },
            {
                id: "bench-react19-actions",
                title: "React 19 Server Action Optimistic State Mutation",
                category: "FULL-STACK & REACT 19",
                difficulty: "INTERMEDIATE",
                xp: 180,
                timer: "4 min",
                solvedCount: 2180,
                acceptanceRate: "78.5%",
            },
            {
                id: "quiz-rust-async",
                title: "Zero-Cost Rust Tokio Concurrency & Memory Safety",
                category: "RUST & SYSTEMS",
                difficulty: "ARCHITECT",
                xp: 220,
                timer: "5 min",
                solvedCount: 940,
                acceptanceRate: "52.8%",
            },
            {
                id: "bench-k8s-operator",
                title: "Cloud-Native Kubernetes Operator Custom Resource Loop",
                category: "CLOUD & DEVOPS",
                difficulty: "ARCHITECT",
                xp: 160,
                timer: "3 min",
                solvedCount: 1850,
                acceptanceRate: "71.4%",
            },
        ],
    });
});
// Start Express Server
app.listen(PORT, () => {
    console.log(`🚀 Astra Academy Node.js API running at http://localhost:${PORT}`);
    console.log(`📡 Ready for AWS ALB / App Runner / ECS deployment`);
});
