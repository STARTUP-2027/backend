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
for(let i=0;i<90;i++)await api(0,"events")
assert.ok((await api(0,"events",null,429)).retryAfter>0)
await api(1,"events")
await api(0,"health")
console.log("PASS: separate live, page and account limits")
await api(0,"admin/editor",null,403)
const editor=await api(2,"admin/editor")
const id=editor.courses[0].id
const outline=await api(2,"admin/editor/outline/"+id)
const lesson=await api(2,"admin/editor/lesson/"+outline.lessons[0].id)
assert.ok(lesson.blocks.length>=5)
const save=async record=>{const r=await fetch("http://localhost:5199/api/admin/editor/"+record.id,{method:"PUT",headers:{"Content-Type":"application/json",Authorization:"Bearer "+users[2].token},body:JSON.stringify(record)});assert.equal(r.status,200)}
await save({...lesson,kind:"lesson",title:"Edited lesson"})
await save({...editor.plans[0],kind:"plan"})
await save({...editor.courses[0],kind:"course"})
assert.equal((await api(2,"admin/editor/lesson/"+lesson.id)).title,"Edited lesson")
console.log("PASS: lesson theory blocks, admin access and update")
await api(2,"admin/badges")
const badge=(await api(2,"badges",{name:"Test skill",description:"Test award",criteria:"Earn a point",symbol:"JS",shape:"shield",color:"#2863cc",level:"Foundation",skillTags:["Testing"],validityDays:null,ruleType:"xp_milestone",ruleValue:"1"},201)).data
await sql("update users set xp=25 where id=$1",[users[0].id])
const earned=(await api(0,"badges/"+badge.id+"/claim",{},201)).data
await api(0,"badges/"+badge.id+"/claim",{},409)
await api(0,"credentials/"+earned.credentialId)
await api(1,"credentials/"+earned.credentialId,null,404)
console.log("PASS: badges, claims and isolation")
const programs={
 javascript:"console.log(Number(require('fs').readFileSync(0,'utf8'))*2)",
 python:"print(int(input())*2)",
 cpp:"#include <iostream>\nint main(){int n;std::cin>>n;std::cout<<2*n;}",
 java:"public class Main{public static void main(String[] args){System.out.print(2*new java.util.Scanner(System.in).nextInt());}}"
}
for(const [language,code] of Object.entries(programs)){
 const r=await api(0,"playground/run",{language,code,stdin:"37\n"})
 assert.equal(r.stdout.trim(),"74",language+" "+r.stderr.slice(0,160))
 console.log(language,"stdin passed")
}
}catch(e){console.log(e.message);process.exitCode=1}finally{await client.query("rollback");client.release();await pool.end();process.exit(process.exitCode||0)}
