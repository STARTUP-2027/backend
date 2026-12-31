import {pool} from "./dist/db/pool.js";
import {signAccessToken} from "./dist/middleware/auth.js";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
if(process.env.NODE_ENV!=="test")throw Error("Set NODE_ENV=test to run rollback tests.");
const client=await pool.connect();
await client.query("begin");
pool.query=client.query.bind(client);
pool.connect=async()=>({query:(q,v)=>client.query(({"BEGIN ISOLATION LEVEL READ COMMITTED":"SAVEPOINT membership",BEGIN:"SAVEPOINT membership",COMMIT:"RELEASE SAVEPOINT membership",ROLLBACK:"ROLLBACK TO SAVEPOINT membership"})[q.toUpperCase()]||q,v),release(){}});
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

await sql("insert into platform_memberships(user_id,product,status,until_at) select unnest($1::uuid[]),'learn','active',now()+interval '1 day'",[users.slice(0,2).map(u=>u.id)])
const title=randomUUID()
await api(2,"admin/events",{title,description:"Integration",start:new Date(Date.now()-10000).toISOString(),end:new Date(Date.now()+3600000).toISOString(),capacity:2,questions:[{prompt:"Sum of 2 and 2?",choices:["2","3","4","5"],correct:2}]})
const [{id}]=await sql("select id from hackathons where title=$1",[title])
const path="events/"+id
for(const i of [0,1]){
 await api(i,path,{})
 assert.equal((await api(i,path)).questions.length,0)
 await api(i,path+"/start",{})
 const {questions}=await api(i,path)
 assert.equal(questions.length,1)
 assert.equal(questions[0].correct,undefined)
 await api(i,path+"/answer",{position:1,choice:i?1:2})
 await api(i,path+"/answer",{position:1,choice:2},409)
}
const {board}=await api(1,path)
assert.deepEqual(board.map(x=>x.score),[100,0])
assert.ok(board.every(x=>x.alias.startsWith("Coder-")))
await sql("update hackathon_registrations set started_at=now()-interval '21 minutes' where hackathon_id=$1",[id])
assert.equal((await api(0,path)).questions.length,0)
console.log("Hackathon registration, starts, scoring, repeats, leaderboard and deadline passed")
const {code}=await api(0,"duels",{})
const room="duels/"+code
await api(2,room,null,404)
await api(1,"duels",{code})
await api(2,"duels",{code},409)
await api(0,room,{index:999},409)
const [{correct_index}]=await sql("select c.correct_index from battle_rooms b join arena_challenges c on b.challenge_id=c.id where b.room_code=$1",[code])
await api(0,room,{index:correct_index===0?1:0})
await api(0,room,{index:0},409)
await api(1,room,{index:correct_index})
assert.equal((await api(1,room)).won,true)
const result=await api(0,room)
assert.equal(result.status,"finished")
assert.equal(result.score,(await api(1,room)).otherScore)
console.log("Two-player battle, participant limits, answer locking and result passed")
}catch(err){console.error(err.message,err.stack?.split("\n")[1]);process.exitCode=1}finally{await client.query("rollback");client.release();process.exitCode??=0;setTimeout(()=>process.exit(process.exitCode),500).unref()}
