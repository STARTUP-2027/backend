import { Router, type Request, type Response } from "express";
import crypto from "crypto";
import { query } from "../db/pool.js";
import { requireAuth, optionalAuth, requireRole } from "../middleware/auth.js";

export const badgesRouter = Router();

export function buildBadgeSvg(opts: {
  color: string;
  shape: "shield" | "hexagon" | "circle" | "ribbon";
  symbol: string;
  label: string;
}) {
  const { color, shape, symbol, label } = opts;
  const shapeEl =
    shape === "hexagon"
      ? `<polygon points="60,8 106,34 106,86 60,112 14,86 14,34" fill="${color}" fill-opacity="0.16" stroke="${color}" stroke-width="3.5"/>`
      : shape === "circle"
      ? `<circle cx="60" cy="60" r="48" fill="${color}" fill-opacity="0.16" stroke="${color}" stroke-width="3.5"/>`
      : shape === "ribbon"
      ? `<circle cx="60" cy="52" r="40" fill="${color}" fill-opacity="0.16" stroke="${color}" stroke-width="3.5"/><path d="M40 86 L34 114 L52 104 L60 114 L68 104 L86 114 L80 86" fill="none" stroke="${color}" stroke-width="3"/>`
      : `<path d="M60 10 L102 26 V58 C102 85 82 103 60 112 C38 103 18 85 18 58 V26 Z" fill="${color}" fill-opacity="0.16" stroke="${color}" stroke-width="3.5"/>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" width="120" height="120">
  ${shapeEl}
  <text x="60" y="63" text-anchor="middle" font-size="30" font-family="Inter,system-ui,sans-serif">${symbol}</text>
  <text x="60" y="90" text-anchor="middle" font-size="9" font-weight="700" fill="${color}" font-family="Inter,system-ui,sans-serif">${label.slice(0, 14).toUpperCase()}</text>
</svg>`;
}

const DEFAULT_BADGES = [
  {
    id: "streak-7",
    name: "7-Day Streak",
    description: "Maintained a consistent 7-day learning streak on Astra Academy.",
    color: "#F59E0B",
    shape: "circle" as const,
    symbol: "🔥",
    criteria: "Practice or complete lessons for 7 consecutive days.",
    skillTags: ["Consistency", "Daily Practice"],
    level: "Foundation",
    validityDays: null,
    ruleType: "streak_days",
    ruleValue: "7",
  },
  {
    id: "streak-30",
    name: "30-Day Streak",
    description: "Sustained a 30-day unbroken engineering study habit.",
    color: "#EF4444",
    shape: "hexagon" as const,
    symbol: "⚡",
    criteria: "Log verified learning activity for 30 consecutive days.",
    skillTags: ["Discipline", "Engineering Habit"],
    level: "Advanced",
    validityDays: null,
    ruleType: "streak_days",
    ruleValue: "30",
  },
  {
    id: "dsa-starter",
    name: "DSA Starter",
    description: "Solved 10 pattern-wise data structures & algorithms problems.",
    color: "#22D3EE",
    shape: "shield" as const,
    symbol: "🧩",
    criteria: "Solve at least 10 problems in the Astra DSA Sheet.",
    skillTags: ["Arrays", "Two Pointers", "Algorithms"],
    level: "Foundation",
    validityDays: null,
    ruleType: "dsa_solved",
    ruleValue: "10",
  },
  {
    id: "dsa-architect",
    name: "DSA Architect",
    description: "Solved 50+ algorithmic challenges across graphs, DP, and trees.",
    color: "#6366F1",
    shape: "hexagon" as const,
    symbol: "🧠",
    criteria: "Solve 50 problems in the Astra DSA Sheet with passing test suites.",
    skillTags: ["Graphs", "Dynamic Programming", "Trees"],
    level: "Advanced",
    validityDays: null,
    ruleType: "dsa_solved",
    ruleValue: "50",
  },
  {
    id: "system-design-pro",
    name: "System Design Pro",
    description: "Mastered distributed caching, sharding, and high-availability patterns.",
    color: "#10B981",
    shape: "shield" as const,
    symbol: "🏗️",
    criteria: "Reach 1,500 XP across distributed systems & architecture modules.",
    skillTags: ["Distributed Systems", "Scalability", "Architecture"],
    level: "Intermediate",
    validityDays: 730,
    ruleType: "xp_milestone",
    ruleValue: "1500",
  },
  {
    id: "ai-engineer",
    name: "AI Engineer",
    description: "Built production-grade RAG pipelines and multi-agent LangGraph workflows.",
    color: "#8B5CF6",
    shape: "hexagon" as const,
    symbol: "🤖",
    criteria: "Complete the AI Agents & RAG Masterclass with all labs verified.",
    skillTags: ["LangGraph", "RAG", "Vector Search", "LLMs"],
    level: "Intermediate",
    validityDays: 730,
    ruleType: "course_completion",
    ruleValue: "ai-agents-masterclass",
  },
  {
    id: "path-completer",
    name: "Path Completer",
    description: "Completed an end-to-end Astra Career Learning Path.",
    color: "#3B82F6",
    shape: "ribbon" as const,
    symbol: "🗺️",
    criteria: "Complete all ordered courses in a Learning Path.",
    skillTags: ["Full-Stack", "Systems Engineering"],
    level: "Advanced",
    validityDays: null,
    ruleType: "path_completion",
    ruleValue: "1",
  },
  {
    id: "quiz-master",
    name: "Assessment Ace",
    description: "Scored 85%+ on a timed Astra Academy technical assessment.",
    color: "#34D399",
    shape: "ribbon" as const,
    symbol: "🏅",
    criteria: "Achieve a score >= 85% on any published assessment.",
    skillTags: ["Problem Solving", "Technical Verification"],
    level: "Intermediate",
    validityDays: 365,
    ruleType: "quiz_score",
    ruleValue: "85",
  },
];

let seededDefaults = false;
async function ensureDefaultBadges() {
  if (seededDefaults) return;
  for (const b of DEFAULT_BADGES) {
    const svg = buildBadgeSvg({
      color: b.color,
      shape: b.shape,
      symbol: b.symbol,
      label: b.name,
    });
    await query(
      `INSERT INTO badges (id, name, description, image_svg, color, shape, criteria, skill_tags, level, issuer, validity_days, rule_type, rule_value)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,'Astra Academy',$10,$11,$12)
       ON CONFLICT (id) DO NOTHING`,
      [
        b.id,
        b.name,
        b.description,
        svg,
        b.color,
        b.shape,
        b.criteria,
        JSON.stringify(b.skillTags),
        b.level,
        b.validityDays,
        b.ruleType,
        b.ruleValue,
      ]
    );
  }
  seededDefaults = true;
}

// 1. GET /api/badges (catalog + user's earned credentials & locked progress hints)
badgesRouter.get("/badges", optionalAuth, async (req: Request, res: Response) => {
  await ensureDefaultBadges();
  const badgesRes = await query(
    `SELECT id, name, description, image_svg AS "imageSvg", color, shape, criteria,
            skill_tags AS "skillTags", level, issuer, validity_days AS "validityDays",
            rule_type AS "ruleType", rule_value AS "ruleValue", created_at AS "createdAt"
     FROM badges ORDER BY created_at ASC`
  );

  let credentials: any[] = [];
  let publicBadgesEnabled = true;
  let userStats = { streak: 0, xp: 0, dsaSolved: 0, coursesCompleted: 0 };

  if (req.user) {
    const userRow = await query(
      `SELECT streak, xp, public_badges_enabled AS "publicBadgesEnabled" FROM users WHERE id = $1`,
      [req.user.id]
    );
    publicBadgesEnabled = Boolean(userRow.rows[0]?.publicBadgesEnabled ?? true);

    const dsaRes = await query(
      `SELECT COUNT(*)::int AS cnt FROM user_dsa_progress WHERE user_id = $1 AND is_solved = TRUE`,
      [req.user.id]
    );
    const certRes = await query(
      `SELECT COUNT(*)::int AS cnt FROM certificates WHERE user_id = $1`,
      [req.user.id]
    );

    userStats = {
      streak: Number(userRow.rows[0]?.streak || 0),
      xp: Number(userRow.rows[0]?.xp || 0),
      dsaSolved: Number(dsaRes.rows[0]?.cnt || 0),
      coursesCompleted: Number(certRes.rows[0]?.cnt || 0),
    };

    const credRes = await query(
      `SELECT ic.id, ic.credential_id AS "credentialId", ic.badge_id AS "badgeId",
              ic.recipient_name AS "recipientName", ic.issued_at AS "issuedAt",
              ic.expires_at AS "expiresAt", ic.evidence_url AS "evidenceUrl", ic.status
       FROM issued_credentials ic
       WHERE ic.user_id = $1
       ORDER BY ic.issued_at DESC`,
      [req.user.id]
    );
    credentials = credRes.rows;
  }

  const credByBadge = new Map(credentials.map((c) => [c.badgeId, c]));

  const items = badgesRes.rows.map((b) => {
    const earned = credByBadge.get(b.id) || null;
    const target = Number(b.ruleValue) || 1;
    let current = 0;
    let progressHint = b.criteria;

    if (b.ruleType === "streak_days") {
      current = userStats.streak;
      progressHint =
        current >= target ? "Goal reached" : `${Math.max(0, target - current)} of ${target} streak days left`;
    } else if (b.ruleType === "dsa_solved") {
      current = userStats.dsaSolved;
      progressHint =
        current >= target ? "Goal reached" : `${Math.max(0, target - current)} of ${target} DSA problems left`;
    } else if (b.ruleType === "xp_milestone") {
      current = userStats.xp;
      progressHint =
        current >= target
          ? "Goal reached"
          : `${Math.max(0, target - current).toLocaleString()} of ${target.toLocaleString()} XP left`;
    } else if (b.ruleType === "course_completion") {
      current = userStats.coursesCompleted;
      progressHint = current > 0 ? "Course completed" : "Complete the target course to unlock";
    }

    return {
      ...b,
      earned,
      progressPercent: earned ? 100 : Math.min(100, Math.round((current / Math.max(1, target)) * 100)),
      progressHint,
    };
  });

  res.json({ success: true, data: items, publicBadgesEnabled });
});

// 2. ADMIN: Create custom badge
badgesRouter.post("/badges", requireAuth, requireRole("admin"), async (req: Request, res: Response) => {
  await ensureDefaultBadges();
  const {
    name,
    description = "",
    symbol = "🏆",
    color = "#6366F1",
    shape = "shield",
    criteria = "",
    skillTags = [],
    level = "Intermediate",
    validityDays = null,
    ruleType = "manual",
    ruleValue = "1",
    customSvg = "",
  } = req.body;

  if (!name || String(name).trim().length < 2) {
    res.status(400).json({ success: false, message: "Badge name is required" });
    return;
  }

  const id = `badge-${Date.now().toString(36)}`;
  const svg =
    String(customSvg).trim().startsWith("<svg")
      ? String(customSvg).trim()
      : buildBadgeSvg({ color, shape, symbol, label: String(name).trim() });

  const inserted = await query(
    `INSERT INTO badges (id, name, description, image_svg, color, shape, criteria, skill_tags, level, issuer, validity_days, rule_type, rule_value)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,'Astra Academy',$10,$11,$12)
     RETURNING id, name, description, image_svg AS "imageSvg", color, shape, criteria, skill_tags AS "skillTags", level, issuer, validity_days AS "validityDays", rule_type AS "ruleType", rule_value AS "ruleValue"`,
    [
      id,
      String(name).trim(),
      String(description),
      svg,
      color,
      shape,
      String(criteria || description),
      JSON.stringify(Array.isArray(skillTags) ? skillTags : []),
      level,
      validityDays ? Number(validityDays) : null,
      ruleType,
      String(ruleValue),
    ]
  );

  res.status(201).json({ success: true, data: inserted.rows[0] });
});

// 3. ADMIN: Manual Award
badgesRouter.post("/badges/award", requireAuth, requireRole("admin"), async (req: Request, res: Response) => {
  await ensureDefaultBadges();
  const { badgeId, userId, evidenceUrl = null } = req.body;
  if (!badgeId || !userId) {
    res.status(400).json({ success: false, message: "badgeId and userId are required" });
    return;
  }

  const badgeRes = await query(`SELECT id, validity_days FROM badges WHERE id = $1 LIMIT 1`, [badgeId]);
  const badge = badgeRes.rows[0];
  if (!badge) {
    res.status(404).json({ success: false, message: "Badge not found" });
    return;
  }

  const userRes = await query(`SELECT id, name, email FROM users WHERE id = $1 LIMIT 1`, [userId]);
  const recipient = userRes.rows[0];
  if (!recipient) {
    res.status(404).json({ success: false, message: "Recipient user not found" });
    return;
  }

  const credentialId = `ASTRA-CRED-${crypto.randomBytes(3).toString("hex").toUpperCase()}-2026`;
  const expiresAt = badge.validity_days
    ? new Date(Date.now() + Number(badge.validity_days) * 86400000).toISOString()
    : null;

  const inserted = await query(
    `INSERT INTO issued_credentials (credential_id, badge_id, user_id, recipient_name, recipient_email, expires_at, evidence_url, status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'active')
     ON CONFLICT (badge_id, user_id) DO UPDATE SET status = 'active', issued_at = NOW(), expires_at = EXCLUDED.expires_at
     RETURNING credential_id AS "credentialId", badge_id AS "badgeId", recipient_name AS "recipientName", issued_at AS "issuedAt", status`,
    [credentialId, badge.id, recipient.id, recipient.name, recipient.email, expiresAt, evidenceUrl]
  );

  res.status(201).json({ success: true, data: inserted.rows[0] });
});

// 4. ADMIN: Issuance Log & Revoke / Reinstate
badgesRouter.get("/admin/credentials", requireAuth, requireRole("admin"), async (_req: Request, res: Response) => {
  const { rows } = await query(
    `SELECT ic.id, ic.credential_id AS "credentialId", ic.badge_id AS "badgeId", b.name AS "badgeName",
            ic.recipient_name AS "recipientName", ic.recipient_email AS "recipientEmail",
            ic.issued_at AS "issuedAt", ic.expires_at AS "expiresAt", ic.status
     FROM issued_credentials ic
     JOIN badges b ON b.id = ic.badge_id
     ORDER BY ic.issued_at DESC`
  );
  res.json({ success: true, data: rows });
});

badgesRouter.patch("/credentials/:credentialId/status", requireAuth, requireRole("admin"), async (req: Request, res: Response) => {
  const status = req.body?.status === "revoked" ? "revoked" : "active";
  const upd = await query(
    `UPDATE issued_credentials SET status = $1 WHERE credential_id = $2
     RETURNING credential_id AS "credentialId", status`,
    [status, String(req.params.credentialId)]
  );
  res.json({ success: true, data: upd.rows[0] });
});

// 5. STUDENT: Toggle public profile shareability
badgesRouter.patch("/user/public-badges", requireAuth, async (req: Request, res: Response) => {
  const enabled = Boolean(req.body?.enabled);
  await query(`UPDATE users SET public_badges_enabled = $1 WHERE id = $2`, [enabled, req.user!.id]);
  res.json({ success: true, publicBadgesEnabled: enabled });
});

// 6. PUBLIC VERIFY ENDPOINT (no login needed)
badgesRouter.get("/credentials/:credentialId", async (req: Request, res: Response) => {
  await ensureDefaultBadges();
  const credId = String(req.params.credentialId).trim();

  const icRes = await query(
    `SELECT ic.credential_id AS "credentialId", ic.recipient_name AS "recipientName",
            ic.issued_at AS "issuedAt", ic.expires_at AS "expiresAt", ic.evidence_url AS "evidenceUrl",
            ic.status, b.id AS "badgeId", b.name AS "badgeName", b.description, b.image_svg AS "imageSvg",
            b.color, b.criteria, b.skill_tags AS "skillTags", b.level, b.issuer
     FROM issued_credentials ic
     JOIN badges b ON b.id = ic.badge_id
     WHERE UPPER(ic.credential_id) = UPPER($1)
     LIMIT 1`,
    [credId]
  );

  if (icRes.rows[0]) {
    res.json({ success: true, data: icRes.rows[0] });
    return;
  }

  // Fallback to course completion certificates table
  const certRes = await query(
    `SELECT c.credential_id AS "credentialId", c.student_name AS "recipientName",
            c.issued_at AS "issuedAt", c.course_id AS "courseId", c.course_title AS "badgeName",
            c.instructor_name AS "instructorName", c.skills AS "skillTags"
     FROM certificates c
     WHERE UPPER(c.credential_id) = UPPER($1)
     LIMIT 1`,
    [credId]
  );

  if (certRes.rows[0]) {
    const row = certRes.rows[0];
    res.json({
      success: true,
      data: {
        ...row,
        status: "active",
        issuer: "Astra Academy",
        level: "Verified Course Credential",
        description: `Awarded for completing ${row.badgeName} on Astra Academy.`,
        criteria: `Completed 100% of lessons and assessments in ${row.badgeName}.`,
        imageSvg: buildBadgeSvg({
          color: "#6366F1",
          shape: "shield",
          symbol: "🎓",
          label: row.badgeName,
        }),
      },
    });
    return;
  }

  res.status(404).json({ success: false, message: "Credential not found" });
});

// 7. OPEN BADGES 3.0 COMPATIBLE JSON-LD ENDPOINT
badgesRouter.get("/credentials/:credentialId/openbadge.json", async (req: Request, res: Response) => {
  await ensureDefaultBadges();
  const credId = String(req.params.credentialId).trim();

  const icRes = await query(
    `SELECT ic.credential_id, ic.recipient_name, ic.recipient_email, ic.issued_at, ic.expires_at, ic.status,
            b.id AS badge_id, b.name, b.description, b.criteria, b.issuer, b.level, b.skill_tags
     FROM issued_credentials ic
     JOIN badges b ON b.id = ic.badge_id
     WHERE UPPER(ic.credential_id) = UPPER($1)
     LIMIT 1`,
    [credId]
  );

  const row = icRes.rows[0];
  if (!row) {
    res.status(404).json({ error: "Credential not found" });
    return;
  }

  const origin = process.env.FRONTEND_URL || "http://localhost:3001";
  const verifyUrl = `${origin}/verify/${row.credential_id}`;

  res.setHeader("Content-Type", "application/ld+json");
  res.json({
    "@context": [
      "https://www.w3.org/ns/credentials/v2",
      "https://purl.imsglobal.org/spec/ob/v3p0/context-3.0.3.json",
    ],
    id: verifyUrl,
    type: ["VerifiableCredential", "OpenBadgeCredential"],
    name: row.name,
    issuer: {
      id: origin,
      type: ["Profile"],
      name: row.issuer || "Astra Academy",
    },
    validFrom: new Date(row.issued_at).toISOString(),
    ...(row.expires_at ? { validUntil: new Date(row.expires_at).toISOString() } : {}),
    credentialSubject: {
      type: ["AchievementSubject"],
      name: row.recipient_name,
      achievement: {
        id: `${origin}/badges#${row.badge_id}`,
        type: ["Achievement"],
        name: row.name,
        description: row.description,
        criteria: { narrative: row.criteria },
        tag: Array.isArray(row.skill_tags) ? row.skill_tags : [],
      },
    },
    credentialStatus: {
      id: `${origin}/api/credentials/${row.credential_id}`,
      type: "AstraCredentialStatus",
      status: row.status === "revoked" ? "Revoked" : "Active",
    },
  });
});
