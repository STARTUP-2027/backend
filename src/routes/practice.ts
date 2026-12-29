import { Router } from "express"
import { randomUUID } from "node:crypto"
import { z } from "zod"
import { query } from "../db/pool.js"
import { requireAuth, requireRole } from "../middleware/auth.js"
import { paid } from "./platform.js"
export const practice = Router()
practice.get(
  "/admin/records",
  requireAuth,
  requireRole("admin"),
  async (_req, res) => {
    const certificates = (
      await query(
        "select credential_id,student_name,course_title,issued_at from certificates order by issued_at desc",
      )
    ).rows
    const badges = (
      await query(
        "select a.title,count(u.user_id)::int earned,a.xp_reward from achievements a left join user_achievements u on u.achievement_id=a.id group by a.id order by a.sort_order",
      )
    ).rows
    res.json({ certificates, badges })
  },
)
practice.get(
  "/admin/problems",
  requireAuth,
  requireRole("admin"),
  async (_, res) => {
    const patterns = (
      await query("select id,name from dsa_patterns order by name")
    ).rows
    const problems = (
      await query(
        "select id,title,difficulty,pattern_id,leetcode_url,notes from dsa_problems order by title",
      )
    ).rows
    res.json({ patterns, problems })
  },
)
practice.post(
  "/admin/problems",
  requireAuth,
  requireRole("admin"),
  async (req, res) => {
    const parsed = z
      .object({
        id: z.string().optional(),
        title: z.string().trim().min(2).max(150),
        pattern: z.string(),
        link: z.union([z.literal(""), z.string().url().startsWith("https://")]),
        notes: z.string().max(5000),
        difficulty: z.enum(["EASY", "MEDIUM", "HARD"]),
      })
      .safeParse(req.body)
    if (!parsed.success) {
      res
        .status(400)
        .json({ message: "Check title, difficulty, and HTTPS address." })
      return
    }
    const { id, title, pattern, link, notes, difficulty } = parsed.data
    const result = await query(
      `insert into dsa_problems(id,title,pattern_id,leetcode_url,notes,difficulty)
 select $1,$2,id,$4,$5,$6 from dsa_patterns where id=$3 on conflict(id) do update set title=$2,pattern_id=$3,leetcode_url=$4,notes=$5,difficulty=$6 returning id`,
      [id || randomUUID(), title, pattern, link || null, notes, difficulty],
    )
    res.status(result.rowCount ? 200 : 400).json({ success: !!result.rowCount })
  },
)
practice.post(
  "/admin/events",
  requireAuth,
  requireRole("admin"),
  async (req, res) => {
    const { title, description, start, end } = req.body
    if (
      typeof title !== "string" ||
      !title.trim() ||
      typeof description !== "string" ||
      !description.trim() ||
      !(Date.parse(end) > Math.max(Date.now(), Date.parse(start)))
    ) {
      res
        .status(400)
        .json({ message: "Provide event details and a valid future end date." })
      return
    }
    await query(
      "insert into hackathons(id,title,description,starts_at,ends_at,created_by,prize_pool) values($1,$2,$3,$4,$5,$6,'')",
      [randomUUID(), title, description, start, end, req.user!.id],
    )
    res.json({ success: true })
  },
)
practice.get("/events", requireAuth, async (req, res) => {
  res.json({
    events: (
      await query(
        `select h.id,title,description,starts_at,ends_at,max_participants,count(r.user_id)::int participants,coalesce(bool_or(r.user_id=$1),false) registered from hackathons h left join hackathon_registrations r on h.id=r.hackathon_id group by h.id order by starts_at desc`,
        [req.user!.id],
      )
    ).rows,
  })
})
practice.post("/events/:id", requireAuth, paid, async (req, res) => {
  const result = await query(
    `insert into hackathon_registrations(hackathon_id,user_id)
 select id,$2 from hackathons h where h.id=$1 and ends_at>now() and (select count(*) from hackathon_registrations r where r.hackathon_id=h.id)<max_participants on conflict do nothing`,
    [req.params.id, req.user!.id],
  )
  res
    .status(result.rowCount ? 200 : 409)
    .json({
      message: result.rowCount
        ? "Registered"
        : "Registration closed or already registered.",
    })
})
practice.post("/duels", requireAuth, paid, async (req, res) => {
  const code = String(req.body.code || "")
    .trim()
    .toUpperCase()
  const result = code
    ? await query(
        "update battle_rooms set player2_id=$1,status='active' where room_code=$2 and player1_id<>$1 and status='waiting' and created_at>now()-interval '1 hour' returning room_code",
        [req.user!.id, code],
      )
    : await query(
        `insert into battle_rooms(room_code,player1_id,challenge_id) select $1,$2,id from arena_challenges where is_published and jsonb_array_length(options)>1 order by random() limit 1 returning room_code`,
        [randomUUID().slice(0, 8).toUpperCase(), req.user!.id],
      )
  if (!result.rowCount) {
    res
      .status(409)
      .json({ message: "No open room or published challenge available." })
    return
  }
  res.json({ code: result.rows[0].room_code })
})
practice.get("/duels/:code", requireAuth, paid, async (req, res) => {
  const row = (
    await query(
      `select b.status,b.winner_id=$1 won,case when b.player1_id=$1 then player1_score else player2_score end score,
 case when status='active' then c.question end question,case when status='active' then c.options end options
 from battle_rooms b join arena_challenges c on c.id=b.challenge_id where room_code=$2 and $1 in (player1_id,player2_id) and b.created_at>now()-interval '1 hour'`,
      [req.user!.id, req.params.code],
    )
  ).rows[0]
  if (!row) {
    res.status(404).json({ message: "Room expired." })
    return
  }
  res.json(row)
})
practice.post("/duels/:code", requireAuth, paid, async (req, res) => {
  const idx = req.body.index
  if (!Number.isInteger(idx) || idx < 0) {
    res.sendStatus(400)
    return
  }
  const row = await query(
    `update battle_rooms b set player1_score=case when player1_id=$1 then case when correct_index=$3 then 1 else -1 end else player1_score end,
 player2_score=case when player2_id=$1 then case when correct_index=$3 then 1 else -1 end else player2_score end,
 winner_id=case when correct_index=$3 then $1 else null end,
 status=case when correct_index=$3 or player1_score<>0 or player2_score<>0 then 'finished' else 'active' end
 from arena_challenges c where c.id=b.challenge_id and room_code=$2 and b.status='active' and b.created_at>now()-interval '1 hour' and $3<jsonb_array_length(c.options)
 and ((player1_id=$1 and player1_score=0) or (player2_id=$1 and player2_score=0))`,
    [req.user!.id, req.params.code, idx],
  )
  res.json({ success: !!row.rowCount })
})
