import {execute,getSuite} from './dist/services/judge.js'
import catalog from './dist/services/suites.json' with {type:'json'}
import {pool} from './dist/db/pool.js'
import assert from 'node:assert/strict'
const {rows}=await pool.query("select id,title from dsa_problems order by id")
await pool.end()
const all=[]
for(const {id,title} of rows){
 const spec=getSuite(id,title)
 assert(spec?.text&&spec.tests.length>=3,title)
 const seen=new Map()
 for(const pair of spec.tests){
 assert.equal(pair.length,2,title)
 const [input,out]=pair
 const key=JSON.stringify(input)
 assert(!seen.has(key),title)
 seen.set(key,out)
 all.push([input,out])
 }
}
console.log('DB coverage',rows.length,'problems',all.length,'cases',JSON.stringify(all).length,'bytes')
for(const [lang,solution] of Object.entries({javascript:'function solve(input){return input}',python:'def solve(input): return input',java:'static Object solve(JsonElement input){return input;}',cpp:'json solve(json input){return input;}'})){
 let done=0
 for(let i=0;i<all.length;i+=940){
 const batch=all.slice(i,i+940)
 const result=await execute(lang,solution,batch)
 for(let j=0;j<result.length;j++)assert.deepEqual(result[j],batch[j])
 done+=batch.length
 }
 console.log(lang,done,'input/output pairs serialized correctly')
}