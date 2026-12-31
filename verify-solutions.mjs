import {execute,getSuite} from './dist/services/judge.js'
import {pool} from './dist/db/pool.js'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import keys from './src/services/problemKeys.json' with {type:'json'}
const refs=JSON.parse(fs.readFileSync('reference-solutions.json'))
const {rows}=await pool.query('select id,title from dsa_problems order by id')
await pool.end()
let done=0,cases=0
for(let i=0;i<rows.length;i+=14){
 const tasks=rows.slice(i,i+14)
 const code='const solutions=['+tasks.map(t=>'(()=>{'+refs[keys[t.id]||t.title]+';return solve})()').join(',')+'];function solve([i,v]){return solutions[i](v)}'
 const all=tasks.flatMap(({id,title},j)=>getSuite(id,title).tests.map(([v,y])=>[[j,v],y]))
 const outputs=await execute('javascript',code,all.map(([x])=>x))
 for(let k=0;k<all.length;k++){assert.deepStrictEqual(outputs[k],all[k][1],tasks[all[k][0][0]].title);cases++}
 done+=tasks.length
 if(done%140===0)console.log('Passed',done)
}
console.log('PASS',done,'database entries,',cases,'test cases')
