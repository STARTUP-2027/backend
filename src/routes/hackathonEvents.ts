import { Router, type RequestHandler } from "express"
import { randomUUID } from "node:crypto"
import { z } from "zod"
import { pool, query } from "../db/pool.js"
import { requireAuth, requireRole } from "../middleware/auth.js"
import { paid } from "./platform.js"

export const hackathonEvents = Router()
const handle = (fn: RequestHandler): RequestHandler => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next)
}

const choice = z.number().int().min(0).max(3)
const label = z.string().trim().min(1).max(500)
const eventSchema = z.object({
  title: label,
  description: z.string().trim().min(1).max(5000),
  start: z.string().datetime(),
  end: z.string().datetime(),
  capacity: z.coerce.number().int().min(1).max(5000).default(500),
  questions: z.array(z.object({
    prompt: label,
    choices: z.array(label).length(4).refine(a => new Set(a).size === 4),
    correct: choice,
  })).min(1).max(30),
})

hackathonEvents.post("/admin/events", requireAuth, requireRole("admin"), handle(async (req, res) => {
  const parsed = eventSchema.safeParse(req.body)
  if (!parsed.success || Date.parse(parsed.data.end) <= Math.max(Date.now(), Date.parse(parsed.data.start))) {
    return res.status(400).json({ message: "Check the schedule and provide four distinct options per challenge." })
  }
  const { title, description, start, end, capacity, questions } = parsed.data
  await query(
    `with event as (
       insert into hackathons(id,title,description,starts_at,ends_at,created_by,prize_pool,max_participants)
       values($1,$2,$3,$4,$5,$6,'',$7) returning id
     )
     insert into hackathon_questions(hackathon_id,position,prompt,choices,correct)
     select id, ord, item->>'prompt', array(select jsonb_array_elements_text(item->'choices')),
            (item->>'correct')::int
     from event cross join jsonb_array_elements($8::jsonb) with ordinality as q(item,ord)`,
    [randomUUID(), title, description, start, end, req.user!.id, capacity, JSON.stringify(questions)],
  )
  res.json({ success: true })
}))

const editSchema = eventSchema.pick({ title: true, description: true }).extend({
  revision: z.string().regex(/^[0-9]+$/),
  capacity: z.coerce.number().int().min(1).max(5000),
  schedule: z.object({ start: z.string().datetime(), end: z.string().datetime() }).optional(),
}).strict()

hackathonEvents.post("/admin/events/:id", requireAuth, requireRole("admin"), handle(async (req, res) => {
  const parsed = editSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ message: "Check the event details." })
  const { title, description, capacity, schedule, revision } = parsed.data
  const db = await pool.connect()
  try {
    await db.query("begin isolation level read committed")
    // Serialize with registration before counting seats.
    await db.query("select id from hackathons where id=$1 for update", [req.params.id])
    const result = await db.query(
      `update hackathons h set title=$2, description=$3, max_participants=$4,
         starts_at=coalesce($5::timestamptz,starts_at), ends_at=coalesce($6::timestamptz,ends_at)
       where id=$1 and xmin::text=$7 and ends_at>clock_timestamp()
         and $4::int >= (select count(*) from hackathon_registrations where hackathon_id=h.id)
         and ($5 is null or (starts_at>clock_timestamp() and $5>clock_timestamp()
           and $6>$5 and not exists (select 1 from hackathon_registrations
             where hackathon_id=h.id and started_at is not null)))`,
      [req.params.id, title, description, capacity, schedule?.start ?? null, schedule?.end ?? null, revision],
    )
    await db.query("commit")
    if (!result.rowCount) return res.status(409).json({
      message: "Event changed, schedule locked or capacity too low. Refresh and review before saving.",
    })
    res.json({ success: true })
  } catch (error) {
    await db.query("rollback")
    throw error
  } finally {
    db.release()
  }
}))

hackathonEvents.get("/events", requireAuth, handle(async (req, res) => {
  const events = await query(
    `select h.id,h.xmin::text revision,title,description,starts_at,ends_at,max_participants,
            count(r.user_id)::int participants,coalesce(bool_or(r.user_id=$1),false) registered,
            max(r.started_at) filter(where r.user_id=$1) started_at,
            (select count(*)::int from hackathon_questions where hackathon_id=h.id) total,
            statement_timestamp() server_now
     from hackathons h left join hackathon_registrations r on h.id=r.hackathon_id
     group by h.id,h.xmin::text order by starts_at desc`, [req.user!.id],
  )
  res.json({ events: events.rows })
}))

hackathonEvents.post("/events/:id", requireAuth, paid, handle(async (req, res) => {
  const db = await pool.connect()
  const args = [req.params.id, req.user!.id]
  try {
    await db.query("begin isolation level read committed")
    // Acquire the lock BEFORE the count so a waiter sees the preceding commit.
    await db.query("select id from hackathons where id=$1 for update", [args[0]])
    const result = await db.query(
      `insert into hackathon_registrations(hackathon_id,user_id)
       select id,$2 from hackathons h where h.id=$1 and ends_at>clock_timestamp()
       and (select count(*) from hackathon_registrations where hackathon_id=h.id)<max_participants
       on conflict do nothing`, args,
    )
    const registered = result.rowCount || (await db.query(
      "select 1 from hackathon_registrations where hackathon_id=$1 and user_id=$2", args,
    )).rowCount
    await db.query("commit")
    if (!registered) return res.status(409).json({ message: "Registration closed or full." })
    res.json({ message: "Registered" })
  } catch (error) {
    await db.query("rollback")
    throw error
  } finally {
    db.release()
  }
}))

const deadline = "least(h.ends_at, r.started_at + interval '20 minutes')"
hackathonEvents.post("/events/:id/start", requireAuth, paid, handle(async (req, res) => {
  const result = await query(
    `update hackathon_registrations r set started_at=coalesce(r.started_at,statement_timestamp())
     from (select * from hackathons where id=$1 for share) h where r.hackathon_id=h.id and h.id=$1 and r.user_id=$2
     and h.starts_at<=statement_timestamp() and statement_timestamp()<h.ends_at`,
    [req.params.id, req.user!.id],
  )
  if (!result.rowCount) return res.status(409).json({ message: "Registration and a live event are required." })
  res.json({ success: true })
}))

hackathonEvents.post("/events/:id/answer", requireAuth, paid, handle(async (req, res) => {
  const input = z.object({ position: z.number().int().min(1).max(30), choice }).safeParse(req.body)
  if (!input.success) return res.status(400).json({ message: "Invalid answer." })
  const result = await query(
    `insert into hackathon_answers(hackathon_id,user_id,position,choice,points,submitted_at)
     select h.id,r.user_id,q.position,$4::int,case when q.correct=$4 then 100 else 0 end,statement_timestamp()
     from hackathons h join hackathon_registrations r on r.hackathon_id=h.id
     join hackathon_questions q on q.hackathon_id=h.id
     where h.id=$1 and r.user_id=$2 and q.position=$3 and r.started_at is not null
       and h.starts_at<=statement_timestamp() and statement_timestamp()<${deadline}
     on conflict do nothing returning points`,
    [req.params.id, req.user!.id, input.data.position, input.data.choice],
  )
  if (!result.rowCount) return res.status(409).json({ message: "Round closed or answer already locked." })
  res.json(result.rows[0])
}))

hackathonEvents.get("/events/:id", requireAuth, handle(async (req, res) => {
  const args = [req.params.id, req.user!.id]
  const { rows: [state] } = await query(
    `select statement_timestamp() server_now, h.starts_at, h.ends_at, r.started_at,
       ${deadline} deadline, r.user_id is not null registered,
       (select count(*)::int from hackathon_questions where hackathon_id=h.id) total
     from hackathons h left join hackathon_registrations r on r.hackathon_id=h.id and r.user_id=$2
     where h.id=$1`, args,
  )
  if (!state) return res.status(404).json({ message: "Event unavailable." })
  const board = await query(
    `with scores as (
       select 'Coder-' || left(r.alias_id::text,8) alias, r.user_id=$2 mine,
              coalesce(sum(a.points),0)::int score, count(a.position)::int answered
       from hackathon_registrations r left join hackathon_answers a using(hackathon_id,user_id)
       where r.hackathon_id=$1 group by r.alias_id,r.user_id
     ), ranked as (select *,rank() over(order by score desc)::int place from scores)
     select * from ranked where place<=20 or mine order by place,alias`, args,
  )
  const live = state.started_at && state.starts_at <= state.server_now && state.server_now < state.deadline
  const questions = live ? (await query(
    `select q.position,q.prompt,q.choices,a.choice,a.points from hackathon_questions q
     left join hackathon_answers a on a.hackathon_id=q.hackathon_id and a.position=q.position and a.user_id=$2
     where q.hackathon_id=$1 order by q.position`, args,
  )).rows : []
  res.json({ ...state, board: board.rows, questions })
}))
