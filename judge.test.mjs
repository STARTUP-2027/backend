import {execute} from './dist/services/judge.js'
import assert from 'node:assert/strict'
import catalog from './dist/services/suites.json' with {type:'json'}
const cases=catalog["Factorial of N"].tests
const langs={
javascript:'function solve(x){return x?x*solve(x-1):1}',
python:'def solve(x):\n    return 1 if not x else x*solve(x-1)',
java:'static Object solve(JsonElement input){int x=input.getAsInt();long p=1;while(x>0)p*=x--;return p;}',
cpp:'json solve(json input){int x=input;long long p=1;while(x>0)p*=x--;return p;}'
}
for(const [lang,code] of Object.entries(langs)){
 try{assert.deepEqual(await execute(lang,code,cases.map(c=>c[0])),cases.map(c=>c[1]));console.log(lang,"pass")}catch(e){console.log(lang,e.message.slice(0,330));process.exitCode=1}
}
await assert.rejects(execute('javascript','function solve(x){while(true){}}',[0]),/Time limit/)
console.log('timeout pass')