import {pool} from "./dist/db/pool.js"
import {getSuite,examplesFor} from "./dist/services/judge.js"
import keys from "./src/services/problemKeys.json" with {type:"json"}
import refs from "./reference-solutions.json" with {type:"json"}
import ts from 'typescript'
import assert from "node:assert/strict"
import fs from 'node:fs'
const guide=fs.readFileSync('curriculum.txt','utf8').trim().split(/\r?\n/).map(row=>row.split('|'))
const old=['dsa-mastery','system-design-distributed','technical-english-communication','ai-agents-llm-systems','react-19-modern-architecture','java-core-spring-boot']
const categories=['basics','sequence','graphs','optimization','applied']
const slug=s=>s.toLowerCase().replace(/[^a-z0-9]+/g,'-')
const pretty=src=>ts.createPrinter({newLine:ts.NewLineKind.LineFeed}).printFile(ts.createSourceFile('lesson.js',src,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS))
function illustrate(source,input,answer){
 // Trace evaluated expressions of our own checked reference source only.
 const file=ts.createSourceFile('lesson.js',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS)
 const out=[]
 const spy=(code,value)=>{
 if(out.length<120&&typeof value!=='function'&&value!==undefined){
 const v=JSON.stringify(value,(k,v)=>typeof v==='bigint'?String(v)+'n':v instanceof Set||v instanceof Map?[...v]:v)
 if(v&&v.length<=220&&code.length<140&&code!=='input'&&code!==v&&code!==out.at(-1)?.code)out.push({code,value:v})
 }
 return value
 }
 const t=ts.transform(file,[ctx=>{
 const visit=node=>{
 const child=ts.visitEachChild(node,visit,ctx)
 if(ts.isCallExpression(node)||ts.isConditionalExpression(node)||ts.isBinaryExpression(node)&&node.operatorToken.kind!==ts.SyntaxKind.CommaToken||ts.isIdentifier(node)&&ts.isReturnStatement(node.parent)){
 return ts.factory.createCallExpression(ts.factory.createIdentifier('recordStep'),undefined,[ts.factory.createStringLiteral(node.getText(file)),child])}
 return child
 };return root=>ts.visitNode(root,visit)
 }])
 const compiled=ts.createPrinter().printFile(t.transformed[0]);t.dispose()
 const result=Function("recordStep","inputValue",compiled+";return solve(inputValue)")(spy,structuredClone(input))
 assert.deepEqual(result,answer)
 const frames=out.length>14?[...out.slice(0,9),...out.slice(-5)]:out
 return [{code:"input",value:JSON.stringify(input)},...frames,{code:"return",value:JSON.stringify(result)}]
}
function quiz(a,j){
 let [v,y]=a.tests[j],key=JSON.stringify(y)
 let guesses=y===null?[0,-1,[]]:typeof y==='boolean'?[!y]:typeof y==='number'?[y+1,y-1,y+2]:typeof y==='string'?[y.slice(1),y+y,'',y.split('').reverse().join(''),'0']:[y.slice(1),y.slice().reverse(),[],[...y,...y],null]
 let options=[...new Set([key,...guesses.map(x=>JSON.stringify(x)),...a.tests.slice(0,2).map(x=>JSON.stringify(x[1]))])].slice(0,4)
 const idx=(JSON.stringify(v).length+j)%options.length
 options.splice(idx,0,options.shift())
 return {question:'What should solve return for '+JSON.stringify(v)+'?',options,correctIndex:idx,explanation:a.text+' For this input the result is '+key+'.',points:1}
}
const db=await pool.connect(),sql=async(q,args)=>(await db.query(q,args)).rows
const insert=async(table,columns,rows)=>{
 const fields=columns.split(' ')
 for(let i=0;i<rows.length;i+=80){
 let values=[],groups=rows.slice(i,i+80).map(r=>'('+r.map(v=>'$'+values.push(typeof v==='object'&&v!==null?JSON.stringify(v):v)).join(',')+')')
 await sql('INSERT INTO '+table+' ('+fields.join(',')+') VALUES '+groups.join(','),values)
 }
}
try{
 await sql("begin")
 const orig=await sql("select id from courses where is_published")
 assert.deepEqual(orig.map(x=>x.id).sort(),old.sort(),'Expected exactly the six legacy courses')
 const titles=JSON.parse(fs.readFileSync('curriculum-titles.json','utf8'))
 assert.deepEqual([...titles].sort(),Object.keys(refs).sort(),'Curriculum and references disagree')
 const dbProblems=await sql("select id,title,difficulty,is_pro_only from dsa_problems order by is_pro_only,id")
 const tasks=new Map()
 for(const p of dbProblems)if(!tasks.has(keys[p.id]))tasks.set(keys[p.id],p)
 const courses=[],modules=[],lessons=[],contents=[],paths=[],links=[],quizzes=[],questions=[],used=new Set()
 for(const [index,[title,label,level,skills,principle,experiment,sequence]] of guide.entries()){
 const path=Math.floor(index/4),id='lab-'+slug(title),topic=categories[path],pathId='path-'+topic
 if(index%4===0)paths.push([pathId,pathId,label,guide.slice(index,index+4).map(r=>r[0]).join(' → '),level])
 links.push([pathId,id,index%4+1])
 const hue=(208+index*47)%360
 const about='Work through 25 guided problems and 25 implementation labs. '+principle
 courses.push([id,id,title,skills,about,topic,label,level,'12 h 30 min',50,0,0,'pro',index%4===0,'linear-gradient(130deg,hsl('+hue+' 70% 24%),hsl('+((hue+46)%360)+' 78% 48%))','/curriculum/'+(index+1)+'.svg',skills.split(', ')])
 const qid=id+'-assessment'
 quizzes.push([qid,id,title+' · Final assessment','Trace the program behavior for ten independent inputs.',25,70,5,true,true])
 const ids=sequence.split(' ').map(Number)
 assert.equal(new Set(ids).size,25)
 for(let [k,num] of ids.entries()){
 const key=titles[num],p=tasks.get(key);assert(p,key);used.add(key)
 const suite=getSuite(p.id,p.title),code=refs[key]
 const statement=suite.text
 const clean=p.title.replace(/^\d+\. /,'').trim()
 const labels=['Trace','Implement']
 for(let j=0;j<2;j++){
 const seq=k*2+j+1,mid=id+'-m'+seq,lid=id+'-l'+seq
 const name=labels[j]+' · '+clean
 const preview=seq===1
 const duration=j?'20 min':'10 min'
 const [input,answer]=suite.tests[j]
 const trace=illustrate(code,input,answer)
 const q=quiz(suite,j)
 const goal=j?'Implement solve(input) and compare your approach with the reference.':'Predict the output, then follow the evaluation step by step.'
 const blocks=[]
 function add(type,props){blocks.push({id:lid+'-'+blocks.length,type,...props})}
 add('rich_text',{title:'Problem contract',content:statement+'\n\nInput: '+JSON.stringify(input)+'\nExpected result: '+JSON.stringify(answer)})
 if(!j)add('callout',{calloutTone:'info',title:skills.split(', ')[k%3],calloutMessage:principle})
 if(j)add('exercise',{problem:{id:p.id,title:p.title,difficulty:p.difficulty,patternName:title,suite:examplesFor(p.id,p.title)}})
 add('walkthrough',{trace,example:j+1,code:pretty(code),title:clean})
 add('quiz',{quizQuestion:q.question,quizOptions:q.options,quizCorrectIndex:q.correctIndex,quizExplanation:q.explanation})
 add('checklist',{title:j?'Review your implementation':'Check your reasoning',checklistItems:[j?experiment:'Reproduce the intermediate values for '+JSON.stringify(input)+' without running the program.',j?'Test your solution with a different valid input and explain its time and memory cost.':'Describe why the result is '+JSON.stringify(answer)+' and identify a case where the result would change.'].map((text,i)=>({id:lid+'-check'+i,text}))})
 if(seq===50)add("assessment",{quiz:qid})
 modules.push([mid,id,name,duration,seq,preview,preview?'free':'pro'])
 lessons.push([lid,mid,id,name,duration,'reading',seq,preview,preview?'free':'pro'])
 contents.push([lid,goal,statement,blocks,[q],[{front:clean+' · '+q.question,back:q.explanation}],j?pretty(code):null,JSON.stringify(answer)])
 }
 if(k%5===1||k%5===4){
 const q=quiz(suite,1)
 questions.push([qid,clean+' — '+statement+' '+q.question,q.options,[q.options[q.correctIndex]],q.explanation,k])
 }
 }
 }
 assert.equal(used.size,449)
 assert.equal(courses.length,20)
 assert.equal(contents.length,1000)
 assert.equal(questions.length,200)
 await sql("alter table courses drop constraint courses_category_check")
 await sql("alter table courses add constraint courses_category_check check (category in ('ai','fullstack','security','devops','design','basics','sequence','graphs','optimization','applied'))")
 await sql("update learning_paths set is_published=false where id=any($1)",[['track-ai','track-design','track-devops','track-fullstack']])
 await sql("alter table courses add column if not exists retired_at timestamptz")
 await sql("update courses set retired_at=now(),is_published=false where id=any($1)",[old])
 await insert('courses','id slug title tagline description category category_label level duration lessons_count rating reviews_count required_tier featured banner_gradient thumbnail_url skills',courses)
 await insert('learning_paths','id slug title description level',paths)
 await insert('learning_path_courses','path_id course_id order_index',links)
 await insert('course_modules','id course_id title duration sort_order is_free_preview required_tier',modules)
 await insert('course_lessons','id module_id course_id title duration lesson_type sort_order is_free_preview required_tier',lessons)
 await insert('lesson_contents','lesson_id summary notes content_blocks quizzes flashcards code_snippet expected_output',contents)
 await insert('lms_quizzes','id course_id title description time_limit_minutes pass_mark_percent max_attempts is_published is_final_assessment',quizzes)
 await insert('lms_quiz_questions','quiz_id prompt options correct_answers explanation order_index',questions)
 const checks=await sql("select c.id,count(distinct m.id)::int modules,count(distinct lc.lesson_id)::int lessons from courses c join course_modules m on c.id=m.course_id join course_lessons l on l.module_id=m.id join lesson_contents lc on lc.lesson_id=l.id where c.is_published and jsonb_array_length(lc.content_blocks)>=5 group by c.id")
 assert.equal(checks.length,20);assert(checks.every(x=>x.modules===50&&x.lessons===50))
 const publish=process.argv.includes('--publish')
 await sql(publish?"commit":"rollback")
 console.log(publish?'Published':'Dry run rolled back',checks.length,'courses',lessons.length,'lessons',questions.length,'final questions')
}catch(e){await sql('rollback');console.error(e.message,e.stack?.split('\n').slice(1,3));process.exitCode=1}finally{db.release();await pool.end()}
