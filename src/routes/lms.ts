import {paid,lesson,issue} from "./platform.js";
import { Router, type Request, type Response } from "express";
import bcrypt from "bcryptjs";
import crypto from "crypto";
import { pool, query } from "../db/pool.js";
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

lmsRouter.post("/lms/progress/:courseId/resume", requireAuth,paid,lesson, async (req: Request, res: Response) => {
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

lmsRouter.post("/lms/progress/:courseId/complete", requireAuth,paid,lesson, async (req: Request, res: Response) => {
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
  if(progress.coursePercent===100)await issue(req.user!.id,req.params.courseId);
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
lmsRouter.get("/lms/quizzes", optionalAuth, async (req: Request, res: Response) => {
  const { rows } = await query(
    `SELECT q.id, q.course_id AS "courseId", q.lesson_id AS "lessonId", q.title, q.description,
            q.time_limit_minutes AS "timeLimitMinutes", q.pass_mark_percent AS "passMarkPercent",
            q.max_attempts AS "maxAttempts", q.is_published AS "isPublished",
            q.is_final_assessment AS "isFinalAssessment",
            COUNT(qq.id)::int AS "questionCount",
            (SELECT count(*)::int FROM lms_quiz_attempts a WHERE a.quiz_id=q.id AND a.user_id=$2) AS "attemptsUsed",
            (SELECT max(score_percent) FROM lms_quiz_attempts a WHERE a.quiz_id=q.id AND a.user_id=$2) AS "bestScore",
            EXISTS(SELECT 1 FROM lms_quiz_attempts a WHERE a.quiz_id=q.id AND a.user_id=$2 AND passed) AS passed
     FROM lms_quizzes q
     LEFT JOIN lms_quiz_questions qq ON qq.quiz_id = q.id
     WHERE q.is_published OR $1
     GROUP BY q.id
     ORDER BY q.created_at DESC`,[req.user?.role==="admin", req.user?.id ?? null]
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

  if (![maxAttempts, timeLimitMinutes, passMarkPercent].every(v => Number.isInteger(v) && v > 0 && v <= 2147483647)
      || passMarkPercent > 100 || typeof isFinalAssessment !== "boolean" || (isFinalAssessment && !courseId)) {
    res.status(400).json({ success: false, message: "Check minutes, attempts, pass mark and final assessment course." });
    return;
  }
  const quizId = id || "quiz-" + crypto.randomUUID();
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

function validQuestion(type: string, options: unknown, keys: unknown) {
  const uniqueStrings = (values: unknown): values is string[] =>
    Array.isArray(values) && values.length > 0 &&
    values.every(v => typeof v === "string" && v.trim()) &&
    new Set(values.map(v => v.trim())).size === values.length;
  if (!uniqueStrings(keys)) return false;
  if (type === "code") return true;
  return (type === "multi_select" || (type === "mcq" && keys.length === 1)) &&
    uniqueStrings(options) && options.length >= 2 && keys.every(k => options.includes(k));
}

lmsRouter.patch("/lms/quizzes/:id/settings", requireAuth, requireRole("admin"), async (req,res) => {
 const {title,description,minutes,pass,attempts}=req.body??{}
 if(typeof title!=="string"||title.trim().length<2||title.length>180||typeof description!=="string"||description.length>4000||
    ![minutes,pass,attempts].every(v=>Number.isInteger(v)&&v>0)||minutes>1440||pass>100||attempts>1000){
    res.status(400).json({message:"Check the title, timing, attempts and pass mark."});return
 }
 const updated=await query("update lms_quizzes q set title=$2,description=$3,time_limit_minutes=$4,pass_mark_percent=$5,max_attempts=$6 where id=$1 and not is_published and not exists(select 1 from lms_quiz_attempts a where a.quiz_id=q.id)",[req.params.id,title.trim(),description,minutes,pass,attempts])
 if(!updated.rowCount){res.status(409).json({message:"Only drafts without submissions can change scoring rules."});return}
 res.json({success:true})
})

lmsRouter.get("/lms/quizzes/:id/results", requireAuth, requireRole("admin"), async (req, res) => {
  const questions = await query(
    `SELECT id, prompt, points, options, correct_answers AS "correctAnswers", explanation
     FROM lms_quiz_questions WHERE quiz_id=$1 ORDER BY order_index,id`, [req.params.id]);
  const attempts = await query(
    `SELECT a.id,u.name,u.email,a.score_percent AS "scorePercent",a.passed,a.submitted_at AS "submittedAt"
     FROM lms_quiz_attempts a JOIN users u ON u.id=a.user_id
     WHERE a.quiz_id=$1 ORDER BY a.submitted_at DESC`, [req.params.id]);
  res.json({success:true, data:{questions:questions.rows, attempts:attempts.rows}});
});

lmsRouter.post("/lms/quizzes/:id/questions", requireAuth, requireRole("admin"), async (req: Request, res: Response) => {
  const { questionType = "mcq", prompt, options = [], correctAnswers = [], starterCode = null, explanation = "", points = 10, orderIndex = 0 } = req.body;
  if (typeof prompt !== "string" || prompt.trim().length < 3) {
    res.status(400).json({ success: false, message: "Question prompt is required" });
    return;
  }

  if (!validQuestion(questionType, options, correctAnswers) || !Number.isInteger(points) || points < 1 ||
      points > 2147483647 || !Number.isInteger(orderIndex)) {
    res.status(400).json({success:false, message:"Provide unique choices, matching correct answers and positive integer points."});
    return;
  }
  const inserted = await query(
    `INSERT INTO lms_quiz_questions (quiz_id, question_type, prompt, options, correct_answers, starter_code, explanation, points, order_index)
     SELECT id,$2,$3,$4::jsonb,$5::jsonb,$6,$7,$8,$9 FROM lms_quizzes
     WHERE id=$1 AND NOT is_published AND NOT EXISTS
       (SELECT 1 FROM lms_quiz_attempts WHERE quiz_id=$1) FOR UPDATE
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
  if (!inserted.rowCount) {
    res.status(409).json({success:false,message:"Only unpublished quizzes without attempts can accept questions."});
    return;
  }
  res.status(201).json({ success: true, data: inserted.rows[0] });
});

lmsRouter.patch("/lms/quizzes/:id/publish", requireAuth, requireRole("admin"), async (req: Request, res: Response) => {
  const publish = req.body?.publish !== false;
  if (publish) {
    const qCount = await query(`SELECT question_type, options, correct_answers FROM lms_quiz_questions WHERE quiz_id = $1`, [req.params.id]);
    if (!qCount.rowCount || qCount.rows.some(q => !validQuestion(q.question_type,q.options,q.correct_answers))) {
      res.status(400).json({ success: false, message: "Add at least one question and check all answer keys before publishing." });
      return;
    }
  }
  const upd = await query(
    `UPDATE lms_quizzes SET is_published = $1 WHERE id = $2 RETURNING id, is_published AS "isPublished"`,
    [publish, req.params.id]
  );
  if (!upd.rowCount) {
    res.status(404).json({success:false,message:"Quiz not found"});
    return;
  }
  res.json({ success: true, data: upd.rows[0] });
});

lmsRouter.get("/lms/quizzes/:id", requireAuth,paid, async (req: Request, res: Response) => {
  const quizRes = await query(
    `SELECT id, course_id AS "courseId", lesson_id AS "lessonId", title, description,
            time_limit_minutes AS "timeLimitMinutes", pass_mark_percent AS "passMarkPercent",
            max_attempts AS "maxAttempts", is_published AS "isPublished", is_final_assessment AS "isFinalAssessment"
     FROM lms_quizzes WHERE id = $1 AND is_published LIMIT 1`,
    [req.params.id]
  );
  const quiz = quizRes.rows[0];
  if (!quiz) {
    res.status(404).json({ success: false, message: "Quiz not found" });
    return;
  }

  const questionsRes = await query(
    `SELECT id, question_type AS "questionType", prompt, options, starter_code AS "starterCode", points, order_index AS "orderIndex"
     FROM lms_quiz_questions WHERE quiz_id = $1 ORDER BY order_index ASC, id`,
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

lmsRouter.post("/lms/quizzes/:id/submit", requireAuth,paid, async (req: Request, res: Response) => {
  const submission = await saveQuizAttempt(req,res);
  if (!submission) return;
  const {quiz,passed,scorePercent,earnedPoints,totalPoints,attemptsUsed,review,attempt} = submission;
  let issuedCertificateId: string | null = null;
  let certificateError = false;
  if (passed && quiz.course_id && quiz.is_final_assessment) {
    try {
      issuedCertificateId = (await issue(req.user!.id,quiz.course_id))?.credential_id ?? null;
    } catch (error) {
      // The attempt is already committed. Never prompt a second submission for this failure.
      certificateError = true;
      console.error("Certificate issuance failed for quiz attempt", attempt.id, error);
    }
  }
  res.json({
    success: true,
    data: {
      scorePercent,
      passed,
      attemptsUsed: attemptsUsed + 1,
      maxAttempts: quiz.max_attempts,
      ...attempt,
      earnedPoints,
      totalPoints,
      review: passed || attemptsUsed + 1 >= quiz.max_attempts
        ? review : review.map(({questionId,prompt,points,given}) => ({questionId,prompt,points,given})),
      issuedCertificateId,
      certificateError,
      unlockedBadgeId:null,
    },
  });
});

async function saveQuizAttempt(req: Request,res: Response) {
  const client = await pool.connect();
  let committed = false;
  try {
    await client.query("BEGIN");
    const quizRes = await client.query(`SELECT * FROM lms_quizzes WHERE id = $1 AND is_published FOR SHARE`, [req.params.id]);
    const quiz = quizRes.rows[0];
    if (!quiz) {
      res.status(404).json({ success: false, message: "Quiz not found" });
      return;
    }

    await client.query("SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))", [quiz.id,req.user!.id]);
    const attemptsCountRes = await client.query(
      `SELECT COUNT(*)::int AS cnt FROM lms_quiz_attempts WHERE quiz_id = $1 AND user_id = $2`,
      [quiz.id, req.user!.id]
    );
    const attemptsUsed = Number(attemptsCountRes.rows[0]?.cnt || 0);
    if (attemptsUsed >= Number(quiz.max_attempts || 3)) {
      res.status(403).json({ success: false, message: "Maximum quiz attempts reached" });
      return;
    }

    const questionsRes = await client.query(
      `SELECT id, question_type, prompt, options, correct_answers, explanation, points
       FROM lms_quiz_questions WHERE quiz_id = $1 ORDER BY order_index ASC, id`,
      [quiz.id]
    );

    const userAnswers = req.body?.answers;
    const questions = questionsRes.rows;
    if (!questions.length || questions.some(q => !validQuestion(q.question_type,q.options,q.correct_answers))) {
      res.status(409).json({success:false,message:"This quiz needs an administrator to check its questions."});
      return;
    }
    const byId = new Map(questions.map(q => [q.id,q]));
    if (!userAnswers || typeof userAnswers !== "object" || Array.isArray(userAnswers) ||
        Object.entries(userAnswers).some(([id,value]) => {
          const q = byId.get(id);
          if (!q) return true;
          if (q.question_type === "multi_select") {
            return !Array.isArray(value) || new Set(value).size !== value.length ||
              value.some(v => !q.options.includes(v));
          }
          return typeof value !== "string" || (q.question_type !== "code" && !q.options.includes(value));
        })) {
      res.status(400).json({success:false,message:"Invalid answers. Reload the assessment and try again."});
      return;
    }
    let earnedPoints = 0;
    let totalPoints = 0;
    const review = questions.map(q => {
      totalPoints += q.points;
      const expected: string[] = q.correct_answers;
      const given = userAnswers[q.id];
      const isCorrect = q.question_type === "multi_select"
        ? Array.isArray(given) && given.length === expected.length && expected.every(v => given.includes(v))
        : typeof given === "string" && expected.some(v => v.trim() === given.trim());
      if (isCorrect) earnedPoints += q.points;
      return {questionId:q.id, prompt:q.prompt, points:q.points, given, isCorrect,
        expected, explanation:q.explanation};
    });
    const passed = earnedPoints * 100 >= totalPoints * quiz.pass_mark_percent;
    // Scores are stored as integers. Round down so the displayed score agrees with the pass threshold.
    const scorePercent = Math.floor(earnedPoints * 100 / totalPoints);
    const saved = await client.query(
      `INSERT INTO lms_quiz_attempts (quiz_id,user_id,score_percent,passed,answers)
       VALUES ($1,$2,$3,$4,$5::jsonb) RETURNING id,submitted_at AS "submittedAt"`,
      [quiz.id,req.user!.id,scorePercent,passed,JSON.stringify(userAnswers)]
    );
    await client.query("COMMIT");
    committed = true;
    return {quiz,passed,scorePercent,earnedPoints,totalPoints,attemptsUsed,review,attempt:saved.rows[0]};
  } finally {
    try {
      if (!committed) await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  }
}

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
