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

practice.get("/admin/arenas",requireAuth,requireRole("admin"),async(_req,res)=>{
 const {rows}=await query("select id,title,category_label,difficulty,points,question,options,is_published,solved_count from arena_challenges order by created_at desc,title")
 res.json({items:rows})
})
practice.post("/admin/arenas",requireAuth,requireRole("admin"),async(req,res)=>{
 const parsed=z.union([
 z.object({id:z.string().min(1),published:z.boolean()}),
 z.object({title:z.string().trim().min(3).max(160),question:z.string().trim().min(5).max(3000),options:z.array(z.string().trim().min(1).max(500)).length(4).refine(a=>new Set(a).size===4),correct:z.number().int().min(0).max(3),explanation:z.string().trim().min(3).max(2000),category:z.enum(["ai","fullstack","rust","devops","security","database"]),difficulty:z.enum(["Beginner","Intermediate","Advanced","Architect"]),points:z.number().int().min(1).max(1000)})
 ]).safeParse(req.body)
 if(!parsed.success){res.status(400).json({message:"Check the challenge fields and enter four distinct choices."});return}
 const d=parsed.data
 if("id" in d){
 const r=await query("update arena_challenges set is_published=$2 where id=$1 returning id",[d.id,d.published])
 if(!r.rowCount){res.status(404).json({message:"Challenge no longer exists."});return}
 }else{
 const labels={ai:"AI",fullstack:"Full stack",rust:"Rust",devops:"DevOps",security:"Security",database:"Database"}
 await query("insert into arena_challenges (id,title,category,category_label,difficulty,points,question,options,correct_index,explanation,is_published,created_by) values ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,false,$11)",[randomUUID(),d.title,d.category,labels[d.category],d.difficulty,d.points,d.question,JSON.stringify(d.options),d.correct,d.explanation,req.user!.id])
 }
 res.json({success:true})
})

practice.put("/flashcards/:id",requireAuth,async(req,res)=>{
 const body=z.object({front:z.string().trim().min(1),back:z.string().trim().min(1),category:z.string().trim().min(1)}).safeParse(req.body)
 if(!body.success){res.status(400).json({message:"Enter a question, answer and folder."});return}
 const {front,back,category}=body.data
 const {rows}=await query("update user_flashcards set front=$1,back=$2,category=$3,updated_at=now() where id=$4 and user_id=$5 returning id,front,back,category,mastered",[front,back,category,req.params.id,req.user!.id])
 if(!rows.length){res.status(404).json({message:"Card unavailable."});return}
 res.json({data:rows[0]})
})
practice.delete("/flashcards/:id",requireAuth,async(req,res)=>{
 await query("delete from user_flashcards where id=$1 and user_id=$2",[req.params.id,req.user!.id])
 res.json({success:true})
})
