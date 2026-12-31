import {spawn,execFile} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {z} from 'zod'
import rateLimit from 'express-rate-limit'
import {query} from '../db/pool.js'
import catalog from './suites.json' with {type:'json'}

import problemKeys from './problemKeys.json' with {type:'json'}
export function getSuite(id:string,title:string){
 const key=Object.hasOwn(problemKeys,id)?problemKeys[id]:title
 return Object.hasOwn(catalog,key)?catalog[key]:undefined
}
export function examplesFor(id:string,title:string){
 const suite=getSuite(id,title)
 return suite?{text:suite.text,tests:suite.tests.slice(0,2)}:undefined
}
export const judgeLimit=rateLimit({windowMs:60000,limit:24,message:{message:"Too many runs. Try again in a minute."}})
const input=z.object({problemId:z.string().min(1).max(120),language:z.enum(["javascript","python","cpp","java"]),mode:z.enum(["sample","custom","submit"]),code:z.string().trim().min(1).max(24000),custom:z.unknown().optional()})
const launcher=String.raw`
import json,sys,subprocess
job=json.load(sys.stdin)
open(job["name"],"w").write(job["source"])
def go(cmd,seconds,data=None):
    with open("output","wb") as out,open("errors","wb") as err:
        proc=subprocess.run(cmd,input=data,stdout=out,stderr=err,timeout=seconds)
    if proc.returncode:
        raise ValueError(open("errors",errors="replace").read(1600) or "Program exited with status "+str(proc.returncode))
try:
    if job["compile"]: go(job["compile"],18)
    go(job["run"],3,json.dumps(job["inputs"]).encode())
    print(json.dumps({"output":json.load(open("output"))},allow_nan=False))
except subprocess.TimeoutExpired: print(json.dumps({"error":"Time limit exceeded"}))
except Exception as e: print(json.dumps({"error":str(e)[:1600]}))
`
const jobs={
 javascript:(code:string)=>({name:'answer.js',compile:null,run:['node','answer.js'],source:code+'\n;process.stdout.write(JSON.stringify(JSON.parse(require("fs").readFileSync(0,"utf8")).map(v=>solve(v))))'}),
 python:(code:string)=>({name:'answer.py',compile:null,run:['python3','-I','answer.py'],source:code+'\nimport sys,json\nprint(json.dumps([solve(v) for v in json.load(sys.stdin)],allow_nan=False))'}),
 cpp:(code:string)=>({name:'answer.cpp',compile:['g++','-std=c++17','-O0','answer.cpp','-o','answer'],run:['./answer'],source:'#include <bits/stdc++.h>\n#include <nlohmann/json.hpp>\nusing namespace std; using json=nlohmann::json;\n'+code+'\nint main(){json xs,out=json::array();cin>>xs;for(auto& x:xs)out.push_back(solve(x));cout<<out.dump();}'}),
 java:(code:string)=>({name:'Main.java',compile:['javac','-J-Xmx192m','-proc:none','-cp','/usr/share/java/gson.jar','Main.java'],run:['java','-Xmx192m','-cp','.:/usr/share/java/gson.jar','Main'],source:'import java.util.*;import com.google.gson.*;\nclass Main{\n'+code+'\npublic static void main(String[] args)throws Exception{JsonArray out=new JsonArray();for(JsonElement v:JsonParser.parseReader(new java.io.InputStreamReader(System.in)).getAsJsonArray())out.add(new Gson().toJsonTree(solve(v)));System.out.print(out);}}'})
}
export function execute(language:keyof typeof jobs,code:string,inputs:any[]):Promise<any[]>{
 return new Promise((resolve,reject)=>{
 const name='astra-'+randomUUID()
 const child=spawn('docker',['run','--rm','--pull=never','-i','--name',name,'--network','none','--read-only','--user','65534:65534','--cap-drop=ALL','--security-opt=no-new-privileges','--memory=768m','--memory-swap=768m','--cpus=1','--pids-limit=64','--ulimit','fsize=16777216:16777216','--tmpfs','/tmp:rw,exec,nosuid,nodev,size=128m,mode=1777','astra-judge:1','python3','-I','-c',launcher],{windowsHide:true})
 let output='',stopped=false
 function stop(){if(stopped)return;stopped=true;child.kill();execFile('docker',['rm','-f',name],{windowsHide:true,timeout:5000},()=>{});reject(Error("Time or output limit exceeded"))}
 const timer=setTimeout(stop,30000)
 child.stdout.setEncoding('utf8')
 child.stdout.on('data',chunk=>{output+=chunk;if(output.length>128000)stop()})
 child.stderr.resume()
 child.stdin.on('error',()=>{})
 child.on('error',()=>{clearTimeout(timer);reject(Error("Isolated judge unavailable"))})
 child.on('close',status=>{
 clearTimeout(timer)
 if(stopped)return
 if(status)return reject(Error("Judge unavailable or memory limit exceeded. Check Docker and the astra-judge image."))
 try{
 const result=JSON.parse(output)
 if(result.error)return reject(Error(String(result.error).slice(0,1600)))
 if(!Array.isArray(result.output)||result.output.length!==inputs.length)throw Error()
 resolve(result.output)
 }catch{reject(Error("Invalid output. Return a JSON-compatible value without printing to stdout."))}
 })
 child.stdin.end(JSON.stringify({...jobs[language](code),inputs}))
 })
}
let active=0
const running=new Set<string>()
export async function judge(req:any,res:any,next:any){
 const parsed=input.safeParse(req.body)
 if(!parsed.success)return res.status(400).json({message:"Provide a problem, language and up to 24,000 characters of code."})
 const {problemId,mode,language,code,custom}=parsed.data
 const {rows:[problem]}=await query("select title,is_pro_only from dsa_problems where id=$1",[problemId])
 if(!problem)return res.status(404).json({message:"Unknown problem"})
 if(problem.is_pro_only&&req.user.role!=="admin"&&req.user.subscriptionTier!=="pro")return res.status(403).json({message:"Membership required."})
 const spec=getSuite(problemId,problem.title)
 if(!spec&&mode!=="custom")return res.status(400).json({message:"Test suite unavailable."})
 if(mode==="custom"&&(custom===undefined||JSON.stringify(custom).length>10000))return res.status(400).json({message:"Enter JSON up to 10,000 characters."})
 const tests:any[][]=mode==="custom"?[[custom]]:spec.tests.slice(0,mode==="sample"?2:undefined)
 if(active>=3||running.has(req.user.id))return res.status(429).json({message:"Judge busy. Retry in a moment."})
 active++;running.add(req.user.id)
 const start=Date.now()
 try{
 const out=await execute(language,code,tests.map(t=>t[0]))
 const rows=tests.map(([value,expected],i)=>({input:value,expected,actual:out[i],passed:mode!=="custom"&&isDeepStrictEqual(out[i],expected)}))
 const accepted=mode==="submit"&&rows.every(r=>r.passed)
 const report={rows,accepted,elapsed:Date.now()-start}
 if(!accepted)return res.json(report)
 res.locals.report=report
 }catch(e){return res.status(422).json({message:e.message})}
 finally{active--;running.delete(req.user.id)}
 next()
}
