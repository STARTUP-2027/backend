import {Router} from "express"
import {z} from "zod"
import {query,pool} from "../db/pool.js"
import {requireAuth,requireRole} from "../middleware/auth.js"

export const editor=Router()
editor.use(requireAuth,requireRole("admin"))
editor.get("/",async(_,res)=>{
 const courses=await query("select id,title,tagline,description,level,xmin::text version from courses where retired_at is null order by title")
 const plans=await query("select id,name,description,amount,xmin::text version from platform_products order by amount")
 res.json({courses:courses.rows,plans:plans.rows})
})
editor.get("/outline/:course",async(req,res)=>{
 const {rows}=await query("select l.id,l.title,m.title as module from course_lessons l join course_modules m on m.id=l.module_id where l.course_id=$1 order by m.sort_order,l.sort_order,l.id",[req.params.course])
 res.json({lessons:rows})
})
editor.get("/lesson/:id",async(req,res)=>{
 const {rows}=await query("select l.id,l.title,m.title as module,c.summary,c.notes,c.content_blocks,l.xmin::text||'.'||m.xmin::text||'.'||c.xmin::text version from course_lessons l join course_modules m on m.id=l.module_id join lesson_contents c on c.lesson_id=l.id where l.id=$1",[req.params.id])
 if(!rows.length)return res.status(404).json({message:"No lesson content has been created yet."})
 const {content_blocks,...lesson}=rows[0]
 const blocks=content_blocks.flatMap((b:any,i:number)=>typeof b.content==="string"?[{i,content:b.content,title:b.title||""}]:[])
 res.json({...lesson,blocks})
})
const title=z.string().trim().min(1).max(240),text=z.string().max(30000)
const changes=z.discriminatedUnion("kind",[
 z.object({kind:z.literal("plan"),name:title,description:text.min(1)}),
 z.object({kind:z.literal("course"),title,description:text,tagline:text,level:z.enum(["Beginner","Intermediate","Advanced","All Levels"])}),
 z.object({kind:z.literal("lesson"),title,module:title,summary:text,notes:text,blocks:z.array(z.object({i:z.number().int().nonnegative(),title:text,content:text})).max(100)})
])
editor.put("/:id",async(req,res)=>{
 const id=req.params.id, version=req.body?.version, parsed=changes.safeParse(req.body)
 if(!parsed.success||typeof version!=="string")return res.status(400).json({message:"Check the text fields and reload the editor if needed."})
 const p=parsed.data,db=await pool.connect()
 try{
  await db.query("BEGIN")
  let saved=false
  if(p.kind==="plan")saved=!!(await db.query("update platform_products set name=$1,description=$2 where id=$3 and xmin::text=$4",[p.name,p.description,id,version])).rowCount
  if(p.kind==="course")saved=!!(await db.query("update courses set title=$1,description=$2,tagline=$3,level=$4 where id=$5 and xmin::text=$6 and retired_at is null",[p.title,p.description,p.tagline,p.level,id,version])).rowCount
  if(p.kind==="lesson"){
   const {rows}=await db.query("select l.module_id,c.content_blocks from course_lessons l join course_modules m on m.id=l.module_id join lesson_contents c on c.lesson_id=l.id where l.id=$1 and (l.xmin::text||'.'||m.xmin::text||'.'||c.xmin::text)=$2 for update of l,m,c",[id,version])
   if(rows.length){
    const {module_id,content_blocks}=rows[0]
    for(const b of p.blocks){
     if(typeof content_blocks[b.i]?.content!=="string"){await db.query("ROLLBACK");return res.status(409).json({message:"Lesson structure changed. Reload first."})}
     Object.assign(content_blocks[b.i],{title:b.title,content:b.content})
    }
    await db.query("update course_modules set title=$2 where id=$1",[module_id,p.module])
    await db.query("update course_lessons set title=$2 where id=$1",[id,p.title])
    await db.query("update lesson_contents set summary=$2,notes=$3,content_blocks=$4 where lesson_id=$1",[id,p.summary,p.notes,JSON.stringify(content_blocks)])
    saved=true
   }
  }
  await db.query(saved?"COMMIT":"ROLLBACK")
  if(!saved)return res.status(409).json({message:"Another edit was saved. Reload before editing again."})
  res.json({success:true})
 }catch(e){await db.query("ROLLBACK");throw e}finally{db.release()}
})
