import { Router, type Request, type Response } from "express";
import bcrypt from "bcryptjs";
import crypto from "crypto";
import { query } from "../db/pool.js";
import { requireAuth, optionalAuth, requireRole } from "../middleware/auth.js";

export const lmsRouter = Router();

// Helper: Compute real course & per-module progress from PostgreSQL
async function computeCourseProgress(userId: string, courseId: string) {
  const modsRes = await query(
    `SELECT m.id AS "moduleId", m.title, m.sort_order,
            COUNT(l.id)::int AS "totalLessons",
            COUNT(lp.lesson_id)::int AS "completedLessons"
     FROM course_modules m
     LEFT JOIN course_lessons l ON l.module_id = m.id
     LEFT JOIN lesson_progress lp ON lp.lesson_id = l.id AND lp.user_id = $1
     WHERE m.course_id = $2
     GROUP BY m.id, m.title, m.sort_order
     ORDER BY m.sort_order ASC`,
    [userId, courseId]
  );

  const completedRes = await query(
    `SELECT lesson_id FROM lesson_progress WHERE user_id = $1 AND course_id = $2`,
    [userId, courseId]
  );
  const completedLessonIds = completedRes.rows.map((r) => r.lesson_id as string);

  const enrollRes = await query(
    `SELECT last_lesson_id AS "lastLessonId", last_accessed_at AS "lastAccessedAt"
     FROM enrollments WHERE user_id = $1 AND course_id = $2 LIMIT 1`,
    [userId, courseId]
  );

  let totalLessons = 0;
  let completedLessons = 0;
  const modules = modsRes.rows.map((m) => {
    const t = Number(m.totalLessons || 0);
    const c = Number(m.completedLessons || 0);
    totalLessons += t;
    completedLessons += c;
    return {
      moduleId: m.moduleId,
      title: m.title,
      completed: c,
      total: t,
      percent: t > 0 ? Math.round((c / t) * 100) : 0,
    };
  });

  const coursePercent = totalLessons > 0 ? Math.round((completedLessons / totalLessons) * 100) : 0;

  return {
    courseId,
    completedLessons,
    totalLessons,
    coursePercent,
    completedLessonIds,
    lastLessonId: enrollRes.rows[0]?.lastLessonId || null,
    lastAccessedAt: enrollRes.rows[0]?.lastAccessedAt || null,
    modules,
  };
}

// 1. REAL PROGRESS & RESUME TRACKING
lmsRouter.get("/lms/progress/:courseId", requireAuth, async (req: Request, res: Response) => {
  const progress = await computeCourseProgress(req.user!.id, String(req.params.courseId));
  res.json({ success: true, data: progress });
});

lmsRouter.post("/lms/progress/:courseId/resume", requireAuth, async (req: Request, res: Response) => {
  const { lessonId } = req.body;
  if (!lessonId) {
    res.status(400).json({ success: false, message: "lessonId is required" });
    return;
  }
  await query(
    `UPDATE enrollments
     SET last_lesson_id = $1, last_accessed_at = NOW()
     WHERE user_id = $2 AND course_id = $3`,
    [String(lessonId), req.user!.id, req.params.courseId]
  );
  res.json({ success: true });
});

lmsRouter.post("/lms/progress/:courseId/complete", requireAuth, async (req: Request, res: Response) => {
  const { lessonId } = req.body;
  if (!lessonId) {
    res.status(400).json({ success: false, message: "lessonId is required" });
    return;
  }

  await query(
    `INSERT INTO lesson_progress (user_id, course_id, lesson_id)
     VALUES ($1, $2, $3)
     ON CONFLICT (user_id, lesson_id) DO NOTHING`,
    [req.user!.id, req.params.courseId, String(lessonId)]
  );

  await query(
    `UPDATE enrollments
     SET last_lesson_id = $1, last_accessed_at = NOW()
     WHERE user_id = $2 AND course_id = $3`,
    [String(lessonId), req.user!.id, req.params.courseId]
  );

  const progress = await computeCourseProgress(req.user!.id, String(req.params.courseId));
  res.json({ success: true, data: progress });
});

// 2. LEARNING PATHS & PREREQUISITES
lmsRouter.get("/lms/learning-paths", optionalAuth, async (req: Request, res: Response) => {
  const userId = req.user?.id || null;
  const pathsRes = await query(
    `SELECT id, slug, title, description, level
     FROM learning_paths WHERE is_published = TRUE ORDER BY created_at ASC`
  );

  const itemsRes = await query(
    `SELECT lpc.path_id AS "pathId", lpc.course_id AS "courseId", lpc.order_index AS "orderIndex",
            lpc.prerequisite_course_id AS "prerequisiteCourseId", lpc.unlock_rule AS "unlockRule",
            c.title AS "courseTitle", c.duration, c.level
     FROM learning_path_courses lpc
     JOIN courses c ON c.id = lpc.course_id
     ORDER BY lpc.order_index ASC`
  );

  const progressMap = new Map<string, number>();
  if (userId) {
    for (const item of itemsRes.rows) {
      if (!progressMap.has(item.courseId)) {
        const p = await computeCourseProgress(userId, item.courseId);
        progressMap.set(item.courseId, p.coursePercent);
      }
    }
  }

  const data = pathsRes.rows.map((p) => {
    const pathCourses = itemsRes.rows
      .filter((i) => i.pathId === p.id)
      .map((i) => {
        const prereqDone =
          i.unlockRule === "always" ||
          !i.prerequisiteCourseId ||
          (progressMap.get(i.prerequisiteCourseId) ?? 0) >= 100;
        return {
          ...i,
          progressPercent: progressMap.get(i.courseId) ?? 0,
          unlocked: prereqDone,
        };
      });
    return { ...p, courses: pathCourses };
  });

  res.json({ success: true, data });
});

// 3. QUIZZES & FINAL ASSESSMENT (with 0-question publish guard & auto-certificate)
lmsRouter.get("/lms/quizzes", optionalAuth, async (_req: Request, res: Response) => {
  const { rows } = await query(
    `SELECT q.id, q.course_id AS "courseId", q.lesson_id AS "lessonId", q.title, q.description,
            q.time_limit_minutes AS "timeLimitMinutes", q.pass_mark_percent AS "passMarkPercent",
            q.max_attempts AS "maxAttempts", q.is_published AS "isPublished",
            q.is_final_assessment AS "isFinalAssessment",
            COUNT(qq.id)::int AS "questionCount"
     FROM lms_quizzes q
     LEFT JOIN lms_quiz_questions qq ON qq.quiz_id = q.id
     GROUP BY q.id
     ORDER BY q.created_at DESC`
  );
  res.json({ success: true, data: rows });
});

lmsRouter.post("/lms/quizzes", requireAuth, requireRole("admin"), async (req: Request, res: Response) => {
  const {
    id,
    courseId,
    lessonId,
    title,
    description = "",
    timeLimitMinutes = 20,
    passMarkPercent = 70,
    maxAttempts = 3,
    isFinalAssessment = false,
  } = req.body;

  if (!title || String(title).trim().length < 2) {
    res.status(400).json({ success: false, message: "Quiz title is required" });
    return;
  }

  const quizId = id || `quiz-${Date.now().toString(36)}`;
  const inserted = await query(
    `INSERT INTO lms_quizzes (id, course_id, lesson_id, title, description, time_limit_minutes, pass_mark_percent, max_attempts, is_published, is_final_assessment)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,FALSE,$9)
     RETURNING id, title, is_published AS "isPublished"`,
    [
      quizId,
      courseId || null,
      lessonId || null,
      String(title).trim(),
      String(description),
      Number(timeLimitMinutes) || 20,
      Number(passMarkPercent) || 70,
      Number(maxAttempts) || 3,
      Boolean(isFinalAssessment),
    ]
  );
  res.status(201).json({ success: true, data: inserted.rows[0] });
});

lmsRouter.post("/lms/quizzes/:id/questions", requireAuth, requireRole("admin"), async (req: Request, res: Response) => {
  const { questionType = "mcq", prompt, options = [], correctAnswers = [], starterCode = null, explanation = "", points = 10, orderIndex = 0 } = req.body;
  if (!prompt || String(prompt).trim().length < 3) {
    res.status(400).json({ success: false, message: "Question prompt is required" });
    return;
  }

  const inserted = await query(
    `INSERT INTO lms_quiz_questions (quiz_id, question_type, prompt, options, correct_answers, starter_code, explanation, points, order_index)
     VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7,$8,$9)
     RETURNING id, question_type AS "questionType", prompt, options, points, order_index AS "orderIndex"`,
    [
      req.params.id,
      questionType,
      String(prompt).trim(),
      JSON.stringify(options),
      JSON.stringify(correctAnswers),
      starterCode,
      String(explanation),
      Number(points) || 10,
      Number(orderIndex) || 0,
    ]
  );
  res.status(201).json({ success: true, data: inserted.rows[0] });
});

lmsRouter.patch("/lms/quizzes/:id/publish", requireAuth, requireRole("admin"), async (req: Request, res: Response) => {
  const publish = req.body?.publish !== false;
  if (publish) {
    const qCount = await query(`SELECT COUNT(*)::int AS cnt FROM lms_quiz_questions WHERE quiz_id = $1`, [req.params.id]);
    if (Number(qCount.rows[0]?.cnt || 0) === 0) {
      res.status(400).json({ success: false, message: "Cannot publish a quiz with 0 questions" });
      return;
    }
  }
  const upd = await query(
    `UPDATE lms_quizzes SET is_published = $1 WHERE id = $2 RETURNING id, is_published AS "isPublished"`,
    [publish, req.params.id]
  );
  res.json({ success: true, data: upd.rows[0] });
});

lmsRouter.get("/lms/quizzes/:id", requireAuth, async (req: Request, res: Response) => {
  const quizRes = await query(
    `SELECT id, course_id AS "courseId", lesson_id AS "lessonId", title, description,
            time_limit_minutes AS "timeLimitMinutes", pass_mark_percent AS "passMarkPercent",
            max_attempts AS "maxAttempts", is_published AS "isPublished", is_final_assessment AS "isFinalAssessment"
     FROM lms_quizzes WHERE id = $1 LIMIT 1`,
    [req.params.id]
  );
  const quiz = quizRes.rows[0];
  if (!quiz) {
    res.status(404).json({ success: false, message: "Quiz not found" });
    return;
  }

  const questionsRes = await query(
    `SELECT id, question_type AS "questionType", prompt, options, starter_code AS "starterCode", points, order_index AS "orderIndex"
     FROM lms_quiz_questions WHERE quiz_id = $1 ORDER BY order_index ASC`,
    [req.params.id]
  );

  const attemptsRes = await query(
    `SELECT id, score_percent AS "scorePercent", passed, submitted_at AS "submittedAt"
     FROM lms_quiz_attempts WHERE quiz_id = $1 AND user_id = $2 ORDER BY submitted_at DESC`,
    [req.params.id, req.user!.id]
  );

  res.json({
    success: true,
    data: {
      ...quiz,
      questions: questionsRes.rows,
      attemptsUsed: attemptsRes.rows.length,
      attempts: attemptsRes.rows,
    },
  });
});

lmsRouter.post("/lms/quizzes/:id/submit", requireAuth, async (req: Request, res: Response) => {
  const quizRes = await query(`SELECT * FROM lms_quizzes WHERE id = $1 LIMIT 1`, [req.params.id]);
  const quiz = quizRes.rows[0];
  if (!quiz) {
    res.status(404).json({ success: false, message: "Quiz not found" });
    return;
  }

  const attemptsCountRes = await query(
    `SELECT COUNT(*)::int AS cnt FROM lms_quiz_attempts WHERE quiz_id = $1 AND user_id = $2`,
    [quiz.id, req.user!.id]
  );
  const attemptsUsed = Number(attemptsCountRes.rows[0]?.cnt || 0);
  if (attemptsUsed >= Number(quiz.max_attempts || 3)) {
    res.status(403).json({ success: false, message: "Maximum quiz attempts reached" });
    return;
  }

  const questionsRes = await query(
    `SELECT id, question_type, prompt, correct_answers, explanation, points
     FROM lms_quiz_questions WHERE quiz_id = $1 ORDER BY order_index ASC`,
    [quiz.id]
  );

  const userAnswers = (req.body?.answers || {}) as Record<string, any>;
  let earnedPoints = 0;
  let totalPoints = 0;

  const review = questionsRes.rows.map((q) => {
    totalPoints += Number(q.points || 10);
    const expected = Array.isArray(q.correct_answers) ? q.correct_answers : [];
    const given = userAnswers[q.id];
    let isCorrect = false;

    if (q.question_type === "multi_select") {
      const a = Array.isArray(given) ? [...given].sort() : [];
      const b = [...expected].sort();
      isCorrect = a.length === b.length && a.every((v, idx) => String(v) === String(b[idx]));
    } else {
      isCorrect = expected.some((v) => String(v).trim() === String(given ?? "").trim());
    }

    if (isCorrect) earnedPoints += Number(q.points || 10);
    return {
      questionId: q.id,
      prompt: q.prompt,
      isCorrect,
      expected,
      given,
      explanation: q.explanation,
    };
  });

  const scorePercent = totalPoints > 0 ? Math.round((earnedPoints / totalPoints) * 100) : 0;
  const passed = scorePercent >= Number(quiz.pass_mark_percent || 70);

  await query(
    `INSERT INTO lms_quiz_attempts (quiz_id, user_id, score_percent, passed, answers)
     VALUES ($1, $2, $3, $4, $5::jsonb)`,
    [quiz.id, req.user!.id, scorePercent, passed, JSON.stringify(userAnswers)]
  );

  let issuedCertificateId: string | null = null;
  let unlockedBadgeId: string | null = null;

  // Auto-issue certificate + badge when Final Assessment is passed
  if (passed && quiz.is_final_assessment && quiz.course_id) {
    const courseRes = await query(
      `SELECT title, instructor_name, skills FROM courses WHERE id = $1 LIMIT 1`,
      [quiz.course_id]
    );
    const course = courseRes.rows[0];
    if (course) {
      const credId = `ASTRA-CERT-${crypto.randomBytes(3).toString("hex").toUpperCase()}-2026`;
      const certInsert = await query(
        `INSERT INTO certificates (credential_id, user_id, course_id, course_title, student_name, instructor_name, skills)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
         ON CONFLICT (user_id, course_id) DO UPDATE SET issued_at = NOW()
         RETURNING credential_id`,
        [
          credId,
          req.user!.id,
          quiz.course_id,
          course.title,
          req.user!.name,
          course.instructor_name || "Astra Faculty",
          JSON.stringify(course.skills || []),
        ]
      );
      issuedCertificateId = certInsert.rows[0]?.credential_id || null;

      // Unlock first learning achievement badge if present
      const achRes = await query(
        `SELECT id FROM achievements WHERE category = 'learning' ORDER BY sort_order ASC LIMIT 1`
      );
      if (achRes.rows[0]?.id) {
        await query(
          `INSERT INTO user_achievements (user_id, achievement_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
          [req.user!.id, achRes.rows[0].id]
        );
        unlockedBadgeId = achRes.rows[0].id;
      }
    }
  }

  res.json({
    success: true,
    data: {
      scorePercent,
      passed,
      attemptsUsed: attemptsUsed + 1,
      maxAttempts: quiz.max_attempts,
      review,
      issuedCertificateId,
      unlockedBadgeId,
    },
  });
});

// 4. ADMIN/INSTRUCTOR: MODULE & LESSON REORDER + DRAFT/PUBLISH
lmsRouter.put("/lms/courses/:courseId/reorder", requireAuth, requireRole("admin"), async (req: Request, res: Response) => {
  const modules = Array.isArray(req.body?.modules) ? req.body.modules : [];
  for (let mIdx = 0; mIdx < modules.length; mIdx++) {
    const mod = modules[mIdx];
    await query(`UPDATE course_modules SET sort_order = $1 WHERE id = $2 AND course_id = $3`, [
      mIdx,
      mod.id,
      req.params.courseId,
    ]);
    if (Array.isArray(mod.lessonIds)) {
      for (let lIdx = 0; lIdx < mod.lessonIds.length; lIdx++) {
        await query(`UPDATE course_lessons SET sort_order = $1, module_id = $2 WHERE id = $3`, [
          lIdx,
          mod.id,
          mod.lessonIds[lIdx],
        ]);
      }
    }
  }
  res.json({ success: true });
});

lmsRouter.patch("/lms/courses/:courseId/status", requireAuth, requireRole("admin"), async (req: Request, res: Response) => {
  const isPublished = Boolean(req.body?.isPublished);
  const upd = await query(
    `UPDATE courses SET is_published = $1 WHERE id = $2 RETURNING id, is_published AS "isPublished"`,
    [isPublished, req.params.courseId]
  );
  res.json({ success: true, data: upd.rows[0] });
});

// 5. ENTERPRISE: BULK CSV INVITE & TEAM PROGRESS CSV EXPORT
lmsRouter.post("/enterprise/team/import-csv", requireAuth, async (req: Request, res: Response) => {
  if (req.user!.subscriptionTier !== "enterprise" || req.user!.enterpriseOwnerId) {
    res.status(403).json({ success: false, message: "Only an Enterprise subscription holder can import members." });
    return;
  }
  const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
  if (rows.length === 0) {
    res.status(400).json({ success: false, message: "No CSV rows provided" });
    return;
  }

  const planRes = await query(`SELECT max_team_seats FROM subscription_plans WHERE id = 'enterprise' LIMIT 1`);
  const maxSeats = Number(planRes.rows[0]?.max_team_seats || 50);

  const countRes = await query(`SELECT COUNT(*)::int AS cnt FROM users WHERE enterprise_owner_id = $1`, [req.user!.id]);
  let usedSeats = Number(countRes.rows[0]?.cnt || 0);

  const created: string[] = [];
  const skipped: Array<{ email: string; reason: string }> = [];

  for (const r of rows) {
    const email = String(r.email || "").trim().toLowerCase();
    const name = String(r.name || "").trim();
    const password = String(r.password || "Welcome@123").trim();
    if (!email || !name) {
      skipped.push({ email: email || "(empty)", reason: "Missing name or email" });
      continue;
    }
    if (usedSeats >= maxSeats) {
      skipped.push({ email, reason: "Seat limit reached" });
      continue;
    }
    const exists = await query(`SELECT id FROM users WHERE email = $1`, [email]);
    if ((exists.rowCount ?? 0) > 0) {
      skipped.push({ email, reason: "Email already exists" });
      continue;
    }
    const pwHash = await bcrypt.hash(password.length >= 6 ? password : "Welcome@123", 12);
    const avatar = name.slice(0, 2).toUpperCase();
    await query(
      `INSERT INTO users (email, password_hash, name, avatar, role_id, subscription_tier, enterprise_owner_id)
       VALUES ($1,$2,$3,$4,'student','enterprise',$5)`,
      [email, pwHash, name, avatar, req.user!.id]
    );
    usedSeats++;
    created.push(email);
  }

  res.status(201).json({ success: true, createdCount: created.length, skipped });
});

lmsRouter.get("/enterprise/analytics/export.csv", requireAuth, async (req: Request, res: Response) => {
  if (req.user!.subscriptionTier !== "enterprise" || req.user!.enterpriseOwnerId) {
    res.status(403).json({ success: false, message: "Only an Enterprise subscription holder can export team analytics." });
    return;
  }

  const membersRes = await query(
    `SELECT u.name, u.email, u.xp,
            COUNT(DISTINCT lp.lesson_id)::int AS "lessonsCompleted",
            COUNT(DISTINCT CASE WHEN dp.solved THEN dp.problem_id END)::int AS "dsaSolved",
            COUNT(DISTINCT cert.id)::int AS "certificatesCount",
            COUNT(DISTINCT eca.course_id)::int AS "assignedCourses"
     FROM users u
     LEFT JOIN lesson_progress lp ON lp.user_id = u.id
     LEFT JOIN user_dsa_progress dp ON dp.user_id = u.id
     LEFT JOIN certificates cert ON cert.user_id = u.id
     LEFT JOIN enterprise_course_assignments eca ON eca.member_id = u.id AND eca.owner_id = $1
     WHERE u.enterprise_owner_id = $1
     GROUP BY u.id
     ORDER BY u.xp DESC`,
    [req.user!.id]
  );

  const header = "Name,Email,XP,LessonsCompleted,DSASolved,Certificates,AssignedCourses";
  const lines = membersRes.rows.map(
    (m) =>
      `"${String(m.name).replace(/"/g, '""')}","${m.email}",${m.xp},${m.lessonsCompleted},${m.dsaSolved},${m.certificatesCount},${m.assignedCourses}`
  );
  const csv = [header, ...lines].join("\n");

  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", 'attachment; filename="astra-team-progress.csv"');
  res.send(csv);
});
