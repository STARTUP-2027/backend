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
import { hackathonEvents } from "./hackathonEvents.js"
practice.use(hackathonEvents)

practice.post("/duels", requireAuth, paid, async (req, res) => {
  const input = z.object({ code: duelCode.optional() }).strict().safeParse(req.body)
  if (!input.success) {
    res.status(400).json({ message: "Enter a valid room code." })
    return
  }
  const code = input.data.code
  const user = req.user!.id
  const result = code
    ? await query(
        `update battle_rooms b set player2_id=$1, status='active'
         from arena_challenges c where c.id=b.challenge_id and ${playable}
         and b.room_code=$2 and b.player1_id<>$1 and b.player2_id is null
         and b.status='waiting' and b.created_at>now()-interval '1 hour'
         returning b.room_code`,
        [user, code],
      )
    : await query(
        `insert into battle_rooms(room_code,player1_id,challenge_id)
         select $1,$2,c.id from arena_challenges c where ${playable}
         order by random() limit 1 returning room_code`,
        [randomUUID().replace(/-/g, "").slice(-16).toUpperCase(), user],
      )
  if (!result.rowCount && code) {
    // A retry after a lost response must never claim another seat.
    const existing = await query(
      `select 1 from battle_rooms where room_code=$1 and $2 in (player1_id,player2_id)
       and created_at>now()-interval '1 hour'`,
      [code, user],
    )
    if (existing.rowCount) {
      res.json({ code })
      return
    }
  }
  if (!result.rowCount) {
    res.status(409).json({ message: code
      ? "This invite is invalid, full or expired."
      : "No published quiz is available." })
    return
  }
  res.json({ code: result.rows[0].room_code })
})

const duelCode = z.string().trim().toUpperCase().regex(/^(?:[A-F0-9]{8}|[A-F0-9]{16})$/)
const playable = `c.is_published and trim(c.question) <> ''
  and case when jsonb_typeof(c.options)='array' then
    jsonb_array_length(c.options)>1
    and c.correct_index between 0 and jsonb_array_length(c.options)-1
    and not exists (select 1 from jsonb_array_elements(c.options) as o(value)
                    where jsonb_typeof(o.value)<>'string' or trim(o.value #>> '{}')='')
  else false end`

practice.get("/duels/:code", requireAuth, paid, async (req, res) => {
  const code = duelCode.safeParse(req.params.code)
  if (!code.success) {
    res.status(400).json({ message: "Invalid room code." })
    return
  }
  const { rows } = await query(
    `select b.status,b.winner_id=$1 won,b.created_at+interval '1 hour' as "expiresAt",
       case when b.player1_id=$1 then b.player1_score else b.player2_score end score,
       case when b.player1_id=$1 then b.player2_score else b.player1_score end as "otherScore",
       case when b.player2_id is null then null when b.player1_id=$1 then 'Player 2' else 'Player 1' end opponent,
       case when b.status<>'waiting' then c.question end question,
       case when b.status<>'waiting' then c.options end options,
       case when b.status='finished' then c.correct_index end as "correctIndex",
       case when b.status='finished' then c.explanation end explanation
     from battle_rooms b join arena_challenges c on c.id=b.challenge_id
     where b.room_code=$2 and $1 in (b.player1_id,b.player2_id)
       and b.created_at>now()-interval '1 hour'
       and (b.status='waiting' or b.player2_id is not null)
       and ${playable}`,
    [req.user!.id, code.data],
  )
  if (!rows.length) {
    res.status(404).json({ message: "Room expired or unavailable." })
    return
  }
  res.set("Cache-Control", "private, no-store").json(rows[0])
})

practice.post("/duels/:code", requireAuth, paid, async (req, res) => {
  const code = duelCode.safeParse(req.params.code)
  const answer = z.object({ index: z.number().int().min(0).max(2147483647) }).strict().safeParse(req.body)
  if (!code.success || !answer.success) {
    res.status(400).json({ message: "Invalid room or answer." })
    return
  }
  // PostgreSQL rechecks the seat, score and status after concurrent row updates.
  const result = await query(
    `update battle_rooms b set
       player1_score=case when b.player1_id=$1 then case when c.correct_index=$3 then 1 else -1 end else b.player1_score end,
       player2_score=case when b.player2_id=$1 then case when c.correct_index=$3 then 1 else -1 end else b.player2_score end,
       winner_id=case when c.correct_index=$3 then $1::uuid end,
       status=case when c.correct_index=$3 or b.player1_score<>0 or b.player2_score<>0 then 'finished' else 'active' end,
       finished_at=case when c.correct_index=$3 or b.player1_score<>0 or b.player2_score<>0 then now() end
     from arena_challenges c where c.id=b.challenge_id and b.room_code=$2
       and b.status='active' and b.player2_id is not null and b.player1_id<>b.player2_id
       and b.created_at>now()-interval '1 hour' and ${playable}
       and $3::int<jsonb_array_length(c.options)
       and ((b.player1_id=$1 and b.player1_score=0) or (b.player2_id=$1 and b.player2_score=0))`,
    [req.user!.id, code.data, answer.data.index],
  )
  if (!result.rowCount) {
    res.status(409).json({ message: "Answer unavailable. Check the latest room state." })
    return
  }
  res.json({ success: true })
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
