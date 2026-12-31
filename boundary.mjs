import refs from './reference-solutions.json' with {type:'json'}
import assert from 'node:assert/strict'
const names={
  "36": "Binary Search",
  "37": "Binary Search (Recursive)",
  "57": "Check kth bit is set or not",
  "75": "Contains Duplicate",
  "86": "Count Occurrences",
  "120": "Factorial of N",
  "121": "Fibonacci Number",
  "125": "Find First and Last Position of Element",
  "126": "Find First and Last Position of Element in Sorted Array",
  "234": "Maximum Subarray",
  "235": "Maximum Subarray (Kadane's)",
  "256": "Merge Sort",
  "287": "Move Zeroes",
  "297": "Number of 1 Bits / Hamming Weight",
  "328": "Power of Two",
  "333": "Product of Array Except Self",
  "334": "Quick Sort",
  "380": "Search Insert Position",
  "399": "Sort List",
  "402": "Sqrt(x)",
  "428": "Two Sum",
  "429": "Two Sum II"
}
const get=i=>Function(refs[names[i]]+';return solve')()
const f=[120,121,57,297,328,402,36,37,86,125,126,380,234,235,75,287,333,256,334,399,428,429].reduce((a,n)=>({...a,[n]:get(n)}),{})
let n=0
function check(i,x,y){assert.deepEqual(f[i](structuredClone(x)),y,names[i]+': '+JSON.stringify(x));n++}
for(let i=0;i<=18;i++){let y=1;for(let k=1;k<=i;k++)y*=k;check(120,i,y)}
for(let i=0;i<512;i++){
check(402,i,Math.floor(Math.sqrt(i)))
check(297,i,[...i.toString(2)].filter(x=>x==='1').length)
check(328,i,Number.isInteger(Math.log2(i)))
for(let k=0;k<10;k++)check(57,[i,k],Math.floor(i/2**k)%2===1)
}
for(let m=0;m<=5;m++)for(let c=0;c<3**m;c++){
const a=Array.from({length:m},(_,j)=>Math.floor(c/3**j)%3-1)
const b=[...a].sort((x,y)=>x-y)
for(const i of [256,334,399])check(i,a,b)
check(75,a,new Set(a).size!==m)
check(287,a,[...a].sort((x,y)=>Number(!x)-Number(!y)))
if(m){
 const sums=a.flatMap((_,i)=>a.slice(i).map((_,j)=>a.slice(i,i+j+1).reduce((s,x)=>s+x,0)))
 for(const i of [234,235])check(i,a,Math.max(...sums))
}
for(let t=-2;t<=2;t++){
for(const i of [125,126])check(i,[b,t],[b.indexOf(t),b.lastIndexOf(t)])
check(86,[b,t],a.filter(x=>x===t).length)
check(380,[b,t],a.filter(x=>x<t).length)
const nums=[...new Set(b)]
for(let i of [36,37])check(i,{nums,target:t},nums.indexOf(t))
const pairs=a.flatMap((x,i)=>a.flatMap((y,j)=>i<j&&x+y===t?[[i,j]]:[]))
if(pairs.length===1)check(428,{nums:a,target:t},pairs[0])
}
}
console.log('Boundary assertions passed:',n)
