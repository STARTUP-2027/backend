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
const {stripe}=await import("./dist/services/stripeSync.js");
const {reconcile}=await import("./dist/routes/platform.js");
const cust="qa_"+randomUUID();
await sql("update users set stripe_customer_id=$1 where id=$2",[cust,b.id]);
let phase="active";
stripe.subscriptions.retrieve=async id=>({id,customer:cust,status:phase,cancel_at_period_end:false,metadata:{academyUser:b.id,product:"learn"},items:{data:[{quantity:1,current_period_end:Math.floor(Date.now()/1000)+10000,price:{currency:"inr",unit_amount:10000,recurring:{interval:"month",interval_count:1}}}]}});
const sub="qa_"+randomUUID();
await reconcile(sub);
await reconcile(sub);
assert.equal((await api(1,"user/profile")).user.subscriptionTier,"pro");
phase="canceled";await reconcile(sub);
assert.equal((await api(1,"user/profile")).user.subscriptionTier,"free");
console.log("PASS: simulated Stripe activation, repeat event and cancellation");
const account=await fetch("http://localhost:5199/api/auth/register",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({name:"Test Record",email:randomUUID()+"@example.invalid",password:randomUUID()})});
const cookie=account.headers.getSetCookie().map(c=>c.split(";")[0]).join("; ");
assert.ok(account.headers.getSetCookie().every(c=>c.includes("HttpOnly")));
assert.equal((await fetch("http://localhost:5199/api/user/profile",{headers:{cookie}})).status,200);
assert.equal((await fetch("http://localhost:5199/api/auth/refresh",{method:"POST",headers:{cookie}})).status,200);
console.log("PASS: registration cookies, profile and session renewal");
const mail=randomUUID()+"@example.invalid";
const signup=await api(0,"auth/register",{email:mail,name:"Test Record",password:randomUUID(),role:"admin"},201);
assert.equal(signup.user.role_id,"student");
await api(1,"catalog/summary");
const [l]=await sql("select l.course_id,l.id from course_lessons l join courses c on c.id=l.course_id where c.is_published limit 1");
const courseId=l.course_id;
await api(0,"admin/platform",null,403);
await api(2,"admin/platform");
await api(2,"admin/students");
await api(0,"enroll",{courseId},402);
await api(0,"me/ad",{headline:"Demo",copy:"Demo ad",target:"https://example.org"},403);
await sql("insert into platform_memberships(user_id,product,status,until_at) values($1,'learn','active',now()+interval '1 day'),($2,'ad','active',now()+interval '1 day')",[a.id,b.id]);
await api(1,"enroll",{courseId},402);
await api(1,"me/ad",{headline:"Demo",copy:"Demo ad",target:"https://example.org"});
assert.equal((await api(1,"me/billing")).ad.state,"pending");
const ad=(await api(2,"admin/platform")).ads.find(x=>x.user_id===b.id);
const approve=async i=>fetch("http://localhost:5199/api/admin/ad",{method:"PATCH",headers:{"Content-Type":"application/json",Authorization:"Bearer "+users[i].token},body:JSON.stringify({id:ad.user_id,state:"approved",updated:ad.updated_at})});
assert.equal((await approve(1)).status,403);
assert.equal((await approve(2)).status,200);
assert.equal((await api(1,"me/billing")).ad.state,"approved");
await api(1,"me/ad",{headline:"Demo",copy:"Changed ad",target:"https://example.org"});
assert.equal((await api(1,"me/billing")).ad.state,"pending");
console.log("PASS: ad review permissions, approval and resubmission")
assert.equal((await api(0,"me/billing")).ad,undefined);
assert.equal((await api(0,"me/learning")).courses.length,0);
await api(0,"enroll",{courseId});
await api(0,"certificates/claim",{courseId},403);
await api(0,"lms/progress/"+courseId+"/complete",{lessonId:l.id});
const first=await api(0,"me/learning");
await api(0,"courses/"+courseId+"/lessons/"+l.id+"/complete",{});
const second=await api(0,"me/learning");
assert.equal(first.stats.xp,second.stats.xp);
assert.equal(second.courses[0].done,1);
assert.ok(second.rewards.filter(r=>r.unlocked_at).length>=2);
assert.equal((await api(1,"me/learning")).courses.length,0);
assert.equal((await api(1,"lms/progress/"+courseId)).data.completedLessons,0);
await sql("insert into lesson_progress(user_id,course_id,lesson_id) select $1,course_id,id from course_lessons where course_id=$2 on conflict do nothing",[a.id,courseId]);
await sql("insert into lms_quiz_attempts(quiz_id,user_id,score_percent,passed,answers) select id,$1,100,true,'{}' from lms_quizzes where course_id=$2 and is_final_assessment and is_published",[a.id,courseId]);
const cert=(await api(0,"certificates/claim",{courseId})).data;
await api(0,"credentials/"+cert.credential_id);
await api(1,"credentials/"+cert.credential_id,null,404);
const verify="public/certificates/"+cert.credential_id
assert.equal((await api(0,verify)).data.status,"active")
await api(0,"admin/certificates/"+cert.credential_id+"/revoke",{reason:"Test"},403)
await api(2,"admin/certificates/"+cert.credential_id+"/revoke",{reason:"Test"})
assert.equal((await api(0,verify)).data.status,"revoked")
console.log("PASS: public verification and admin revocation")
await api(0,"sponsor");
await api(2,"admin/records");await api(2,"admin/problems");await api(0,"events");await api(0,"courses/"+courseId+"/lessons/"+l.id);
await api(0,"user/profile");await api(1,"admin/records",null,403);
const ch=(await api(0,"contests")).data[0];
if(ch){
const room=await api(0,"duels",{});
await api(2,"duels",{code:room.code});
const challenge=await api(0,"duels/"+room.code);
assert.ok(challenge.question);
await api(0,"duels/"+room.code,{index:0});await api(1,"duels/"+room.code,null,402);
await api(0,"contests/"+ch.id+"/submit",{selectedIndex:0})
}
assert.equal((await api(0,"subscription/plans")).data.length,2);
await api(0,"auth/register",{accountType:"team",email:"unregistered@example.invalid",name:"QA Team",password:randomUUID()},400);
await api(0,"lms/learning-paths");
const quizzes=(await api(0,"lms/quizzes")).data;
if(quizzes.length){const quiz=await api(0,"lms/quizzes/"+quizzes[0].id);assert.ok(quiz.data.questions.length);await api(1,"lms/quizzes/"+quizzes[0].id,null,402);}
console.log("PASS: roles, billing separation, enrollment, rewards, duplicate completion, certificates, cross-account isolation");
}catch(e){console.log(e.message);process.exitCode=1}finally{await client.query("rollback");client.release();await pool.end();process.exit(process.exitCode||0)}
