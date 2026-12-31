import { Router, type RequestHandler, type Request, type Response } from "express";
import { z } from "zod";
import { query } from "../db/pool.js";
import { requireAuth, requireRole } from "../middleware/auth.js";

export const badgesRouter = Router();

export function buildBadgeSvg(opts: {
  color: string;
  shape: "shield" | "hexagon" | "circle" | "ribbon";
  symbol: string;
  label: string;
}) {
  const { color, shape } = opts;
  const escapeXml = (s:string) => s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;")
  const symbol=escapeXml(opts.symbol), label=escapeXml(opts.label);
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

const run = (handler: RequestHandler): RequestHandler => (req,res,next) => {
  Promise.resolve(handler(req,res,next)).catch(next)
}
const admin = [requireAuth, requireRole("admin")]
const fields = `b.id,b.name,b.description,b.color,b.shape,b.symbol,b.criteria,b.level,b.issuer,b.archived,
 b.image_svg as "imageSvg", b.skill_tags as "skillTags", b.validity_days as "validityDays",
 b.rule_type as "ruleType", b.rule_value as "ruleValue", b.created_at as "createdAt"`
const credential = `ic.id,ic.credential_id as "credentialId",ic.badge_id as "badgeId",
 ic.recipient_name as "recipientName",ic.issued_at as "issuedAt",ic.expires_at as "expiresAt",
 ic.evidence_summary as evidence,ic.evidence_url as "evidenceUrl",
 case when ic.status='active' and ic.expires_at<=now() then 'expired' else ic.status end as status`

// Use the same record sources for the preview and the authenticated claim.
async function catalog(uid:string) {
  const {rows:[stats]} = await query(`
    select u.xp as xp_milestone,
      case when exists(select 1 from platform_activity where user_id=u.id and day>=current_date-1)
        then u.streak else 0 end as streak_days,
      (select count(*)::int from user_dsa_progress where user_id=u.id and is_solved) as dsa_solved,
      (select jsonb_object_agg(course_id,course_title) from certificates where user_id=u.id and revoked_at is null) courses,
      (select jsonb_agg(p.title order by p.id) from learning_paths p where p.is_published
        and exists(select 1 from learning_path_courses where path_id=p.id)
        and not exists(select 1 from learning_path_courses pc where pc.path_id=p.id and not exists
          (select 1 from certificates c where c.user_id=u.id and c.course_id=pc.course_id and c.revoked_at is null))) paths,
      (select jsonb_build_object('title',q.title,'score',a.score_percent)
        from lms_quiz_attempts a join lms_quizzes q on q.id=a.quiz_id
        where a.user_id=u.id and q.is_published order by a.score_percent desc,a.submitted_at desc limit 1) quiz
    from users u where u.id=$1`,[uid])
  const {rows} = await query(`select ${fields},
    (select row_to_json(receipt) from (select ${credential} from issued_credentials ic
     where ic.user_id=$1 and ic.badge_id=b.id) receipt) earned
    from badges b order by b.created_at desc,b.id`,[uid])
  return rows.filter(b=>!b.archived || b.earned).map(b=>{
    const rule = b.ruleType
    const course = rule==="course_completion"
    const target = course ? 1 : Number(b.ruleValue)
    const title = Object.prototype.hasOwnProperty.call(stats.courses ?? {}, b.ruleValue)
      ? stats.courses[b.ruleValue] : null
    const metrics:Record<string,[number,string]> = {
      course_completion:[title ? 1 : 0, "Course certificate · "+(title || b.ruleValue)],
      path_completion:[stats.paths?.length ?? 0,"Certified paths"+(stats.paths ? " · "+stats.paths.join(", ") : "")],
      quiz_score:[stats.quiz?.score ?? 0,"Best assessment (%)"+(stats.quiz ? " · "+stats.quiz.title : "")],
      xp_milestone:[stats.xp_milestone,"Account XP"],
      dsa_solved:[stats.dsa_solved,"Solved DSA problems"],
      streak_days:[stats.streak_days,"Consecutive activity days"],
      manual:[0,"Issuer review"]
    }
    const [current,unit] = metrics[rule]
    const progressHint = rule==="manual" ? unit : unit+" · "+current+" / "+target
    return {...b, current,target,progressHint,
      eligible: !b.earned && rule!=="manual" && target>0 && current>=target,
      progressPercent: b.earned ? 100 : Math.min(100, Math.floor(current*100/Math.max(1,target)))}
  })
}

badgesRouter.get("/badges",requireAuth,run(async(req,res)=>{
  res.json({success:true,data:await catalog(req.user!.id)})
}))

async function issueBadge(id:string,recipient:string,evidence:string,url:string|null,actor:string|null) {
  const result = await query(`insert into issued_credentials
    (credential_id,badge_id,user_id,recipient_name,recipient_email,expires_at,evidence_summary,evidence_url,issued_by,course_id)
    select 'ASTRA-'||gen_random_uuid()::text,b.id,u.id,u.name,u.email,
      now()+b.validity_days*interval '1 day',$3,$4,$5,
      case when b.rule_type='course_completion' then b.rule_value end
    from badges b join users u on u.id=(select candidate.id from users candidate
      where case when $5::uuid is null then candidate.id::text=$2 else lower(candidate.email)=lower($2) end)
    where b.id=$1 and not b.archived and u.status='active' and u.role_id='student'
      and (b.rule_type='manual')=($5::uuid is not null)
    on conflict (badge_id,user_id) do nothing returning credential_id as "credentialId"`,
    [id,recipient,evidence,url,actor])
  return result.rows[0]
}

badgesRouter.post("/badges/:id/claim",requireAuth,requireRole("student"),run(async(req,res)=>{
  const badge = (await catalog(req.user!.id)).find(b=>b.id===req.params.id)
  if(!badge?.eligible) {
    res.status(409).json({message:"This badge is unavailable, already issued or incomplete."})
    return
  }
  const data = await issueBadge(badge.id,req.user!.id,badge.progressHint,null,null)
  if(!data) {res.status(409).json({message:"Badge unavailable. Refresh your collection."});return}
  res.status(201).json({success:true,data})
}))

const definition = z.object({
  name:z.string().trim().min(2).max(90), description:z.string().trim().min(2).max(1200),
  criteria:z.string().trim().min(2).max(1200),symbol:z.string().trim().min(1).max(12),
  shape:z.enum(["shield","ribbon","circle","hexagon"]),color:z.string().regex(/^#[0-9a-f]{6}$/i),
  level:z.enum(["Foundation","Intermediate","Advanced"]),
  skillTags:z.array(z.string().trim().min(1).max(50)).max(12),
  validityDays:z.number().int().positive().max(36500).nullable(),
  ruleType:z.enum(["manual","course_completion","path_completion","quiz_score","xp_milestone","streak_days","dsa_solved"]),
  ruleValue:z.string().trim().min(1).max(255)
})
badgesRouter.get("/admin/badges",...admin,run(async(_,res)=>{
  const badges=await query(`select ${fields},count(ic.id)::int issued from badges b
    left join issued_credentials ic on ic.badge_id=b.id group by b.id order by b.created_at desc`)
  const courses=await query("select id,title from courses where is_published order by title")
  res.json({data:badges.rows,courses:courses.rows})
}))
badgesRouter.post("/badges",...admin,run(async(req,res)=>{
  const result=definition.safeParse(req.body)
  if(!result.success){res.status(400).json({message:result.error.issues[0].path.join(".")+" · "+result.error.issues[0].message});return}
  const b=result.data
  if(b.ruleType==="course_completion"){
    if(!(await query("select id from courses where id=$1 and is_published",[b.ruleValue])).rowCount){
      res.status(400).json({message:"Choose a published course."});return
    }
  } else if(!/^[1-9]\d{0,8}$/.test(b.ruleValue) || (b.ruleType==="quiz_score" && Number(b.ruleValue)>100)){
    res.status(400).json({message:"Enter a positive whole target within the rule limits."});return
  }
  const svg=buildBadgeSvg({symbol:b.symbol,color:b.color,shape:b.shape,label:b.name})
  const {rows}=await query(`insert into badges as b
    (id,name,description,image_svg,color,shape,criteria,skill_tags,level,validity_days,rule_type,rule_value,symbol)
    values(gen_random_uuid()::text,$1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12) returning ${fields}`,
    [b.name,b.description,svg,b.color,b.shape,b.criteria,JSON.stringify(b.skillTags),b.level,b.validityDays,b.ruleType,b.ruleValue,b.symbol])
  res.status(201).json({success:true,data:rows[0]})
}))
badgesRouter.patch("/admin/badges/:id",...admin,run(async(req,res)=>{
  if(typeof req.body?.archived!=="boolean"){res.sendStatus(400);return}
  const result=await query("update badges set archived=$1 where id=$2",[req.body.archived,req.params.id])
  if(!result.rowCount){res.sendStatus(404);return}
  res.json({success:true})
}))
badgesRouter.post("/badges/award",...admin,run(async(req,res)=>{
  const input=z.object({badgeId:z.string(),userId:z.string().trim().email(),
    evidence:z.string().trim().min(5).max(800),
    evidenceUrl:z.string().url().max(2000).regex(/^https:\/\//).optional()}).safeParse(req.body)
  if(!input.success){res.status(400).json({message:"Provide a student email, review notes and an optional HTTPS link."});return}
  const b=input.data
  const data=await issueBadge(b.badgeId,b.userId,b.evidence,b.evidenceUrl??null,req.user!.id)
  if(!data){res.status(409).json({message:"Check the active student email, manual badge and prior issuance."});return}
  res.status(201).json({success:true,data})
}))
badgesRouter.get("/admin/credentials",...admin,run(async(_,res)=>{
  const result=await query(`select ${credential},b.name as "badgeName",ic.recipient_email as "recipientEmail"
    from issued_credentials ic join badges b on b.id=ic.badge_id order by ic.issued_at desc`)
  res.json({success:true,data:result.rows})
}))
badgesRouter.patch("/credentials/:credentialId/status",...admin,run(async(req,res)=>{
  const status=req.body?.status
  if(!["active","revoked"].includes(status)){res.sendStatus(400);return}
  const result=await query(`update issued_credentials set status=$1 where credential_id=$2
    and ($1='revoked' or expires_at is null or expires_at>now())`,[status,req.params.credentialId])
  if(!result.rowCount){res.status(409).json({message:"Missing or expired credential."});return}
  res.json({success:true})
}))


// Owner/admin access enforced by server middleware.
badgesRouter.get("/credentials/:credentialId", requireAuth, run(async (req: Request, res: Response) => {

  const credId = String(req.params.credentialId).trim();

  const icRes = await query(
    `SELECT ic.credential_id AS "credentialId", ic.recipient_name AS "recipientName",
            ic.issued_at AS "issuedAt", ic.expires_at AS "expiresAt", ic.evidence_url AS "evidenceUrl",
            case when ic.status='active' and ic.expires_at<=now() then 'expired' else ic.status end status, ic.evidence_summary as evidence, b.id AS "badgeId", b.name AS "badgeName", b.description, b.image_svg AS "imageSvg",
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
     WHERE UPPER(c.credential_id) = UPPER($1) AND c.revoked_at IS NULL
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
}));

// 7. OPEN BADGES 3.0 COMPATIBLE JSON-LD ENDPOINT
badgesRouter.get("/credentials/:credentialId/openbadge.json", requireAuth, run(async (req: Request, res: Response) => {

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
      status: row.status === "revoked" ? "Revoked" : row.expires_at && new Date(row.expires_at)<=new Date() ? "Expired" : "Active",
    },
  });
}));


