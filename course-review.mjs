import {pool} from "./dist/db/pool.js";
import {signAccessToken} from "./dist/middleware/auth.js";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
if(process.env.NODE_ENV!=="test")throw Error("Set NODE_ENV=test to run rollback tests.");
const client=await pool.connect();
await client.query("begin");
pool.query=client.query.bind(client);
pool.connect=async()=>({query:(q,v)=>client.query(({BEGIN:"SAVEPOINT membership",COMMIT:"RELEASE SAVEPOINT membership",ROLLBACK:"ROLLBACK TO SAVEPOINT membership"})[q]||q,v),release(){}});
process.env.PORT="5199";
const sql=async(q,v)=>(await client.query(q,v)).rows;
try{
await import("./dist/server.js");
const users=[];
for(const role of ["student","student","admin"]){
 const [{id}]=await sql("insert into users(email,password_hash,name,role_id) values($1,'invalid','QA record',$2) returning id",[randomUUID()+"@example.invalid",role]);
 users.push({id,token:signAccessToken({userId:id,role})});
}
async function api(i,path,body,status=200){
 const r=await fetch("http://localhost:5199/api/"+path,{method:body?"POST":"GET",headers:{"Content-Type":"application/json",Authorization:"Bearer "+users[i].token},body:body?JSON.stringify(body):undefined});
 if(r.status!==status)throw Error(path+" got "+r.status+" expected "+status);
 return r.json()
}
const [a,b]=users;
const {execute,getSuite}=await import("./dist/services/judge.js")
const tasks=await sql("select id,title from dsa_problems")
const courses=await sql("select id from courses where is_published order by id")
assert.equal(courses.length,20)
const old=await sql("select c.id,e.user_id from courses c join enrollments e on c.id=e.course_id where retired_at is not null")
for(const row of old){
 await api(1,"courses/"+row.id,null,404)
}
await sql("insert into platform_memberships(user_id,product,status,until_at) values($1,'learn','active',now()+interval '1 day')",[a.id])
const content=await sql("select l.id,l.course_id,lc.content_blocks from lesson_contents lc join course_lessons l on lc.lesson_id=l.id join courses c on c.id=l.course_id where c.is_published")
assert.equal(content.length,1000)
for(const row of content){
 const blocks=row.content_blocks,w=blocks.find(b=>b.type==="walkthrough"),quiz=blocks.find(b=>b.type==="quiz"),lab=blocks.find(b=>b.type==="exercise")
 assert.ok(w.trace.length>1)
 assert.ok(quiz.quizOptions.length>=2)
 assert.equal(quiz.quizOptions[quiz.quizCorrectIndex],w.trace.at(-1).value)
 if(lab)assert.ok(tasks.some(t=>t.id===lab.problem.id))
}
console.log("All 1000 check answers and trace endpoints agree")
for(const {id} of courses){
 const outline=await api(0,"courses/"+id)
 const lessons=content.filter(c=>c.course_id===id)
 assert.equal(lessons.length,50)
 await api(1,"courses/"+id+"/lessons/"+id+"-l1")
 await api(1,"courses/"+id+"/lessons/"+id+"-l2",null,403)
 const lab=await api(0,"courses/"+id+"/lessons/"+id+"-l2")
 assert(lab.lesson.blocks.some(b=>b.type==="exercise"))
 const rows=await sql("select id,correct_answers from lms_quiz_questions where quiz_id=$1",[id+"-assessment"])
 assert.equal(rows.length,10)
 const answers=Object.fromEntries(rows.map(q=>[q.id,q.correct_answers[0]]))
 const result=await api(0,"lms/quizzes/"+id+"-assessment/submit",{answers})
 assert.equal(result.data.passed,true)
}
console.log("PASS 20 outlines, 20 previews, 20 locked lessons, 20 paid labs and 20 final assessment submissions")
}catch(e){console.log(e.message,e.stack?.split("\n").slice(1,3));process.exitCode=1}finally{await client.query("rollback");client.release();await pool.end();process.exit(process.exitCode||0)}
