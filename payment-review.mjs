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
 return r.ok?r.json():r.text()
}
const [a,b]=users;
const {stripe}=await import("./dist/services/stripeSync.js")
if(!process.env.STRIPE_SECRET_KEY.startsWith("sk_test_")||(await stripe.balance.retrieve()).livemode!==false)throw Error("Test mode required")
let customer;const cleanup=[]
try{
await api(2,"subscription/checkout",{planId:"learn"},403)
await api(0,"subscription/checkout",{planId:"unknown"},400)
for(const [planId,amount] of [["learn",10000],["ad",100000]]){
const s=await api(0,"subscription/checkout",{planId})
const session=await stripe.checkout.sessions.retrieve(s.sessionId,{expand:["line_items"]})
assert.equal(session.livemode,false)
customer=session.customer
assert.equal(session.amount_total,amount)
assert.equal(session.currency,"inr")
assert.equal(session.line_items.data[0].price.recurring.interval,"month")
assert.equal((await api(0,"subscription/checkout",{planId})).sessionId,s.sessionId)
await api(1,"me/confirm",{session:s.sessionId},404)
await api(0,"me/confirm",{session:s.sessionId},409)
await stripe.checkout.sessions.expire(session.id)
console.log(planId,"checkout, amount, duplicate, pending, ownership and expiration passed")
if(planId==="learn"){
 await stripe.paymentMethods.attach("pm_card_visa",{customer}).then(async p=>stripe.customers.update(customer,{invoice_settings:{default_payment_method:p.id}}))
}
const price=await stripe.prices.create({currency:"inr",unit_amount:amount,recurring:{interval:"month"},product_data:{name:"Test only "+planId}});cleanup.push(price);const sub=await stripe.subscriptions.create({customer,items:[{price:price.id}],metadata:{academyUser:a.id,product:planId},payment_behavior:"error_if_incomplete"})
assert.equal(sub.status,"active")
await api(1,"me/sync",{customer,subscription:sub.id})
assert.equal((await api(1,"me/billing")).memberships.length,0)
for(let i=0;i<2;i++)await api(0,"me/sync",{})
const memberships=(await api(0,"me/billing")).memberships.filter(m=>m.product===planId)
assert.equal(memberships.length,1)
assert.equal(memberships[0].active,true)
const eventId="evt_"+randomUUID().replaceAll("-","")
const payload=JSON.stringify({id:eventId,livemode:false,type:"customer.subscription.updated",data:{object:sub}})
const header=stripe.webhooks.generateTestHeaderString({payload,secret:process.env.STRIPE_WEBHOOK_SECRET})
const invalid=await fetch("http://localhost:5199/api/stripe/webhook",{method:"POST",body:payload+" ",headers:{"Content-Type":"application/json","Stripe-Signature":header}})
assert.equal(invalid.status,400)
assert.equal((await sql("select event_id from stripe_webhook_events where event_id=$1",[eventId])).length,0)
for(let i=0;i<2;i++){
const r=await fetch("http://localhost:5199/api/stripe/webhook",{method:"POST",body:payload,headers:{"Content-Type":"application/json","Stripe-Signature":header}})
assert.equal(r.status,200)}
assert.equal((await sql("select event_id from stripe_webhook_events where event_id=$1",[eventId])).length,1)
await api(0,"subscription/checkout",{planId},409)
for(const cancel of [true,false]){
 await api(0,"me/renewal",{product:planId,cancel})
 assert.equal((await stripe.subscriptions.retrieve(sub.id)).cancel_at_period_end,cancel)
}
await stripe.subscriptions.cancel(sub.id)
if(planId==="learn"){
 const invoice=JSON.stringify({id:"evt_"+randomUUID().replaceAll("-",""),livemode:false,type:"invoice.payment_failed",data:{object:{parent:{subscription_details:{subscription:sub.id}}}}})
 const signature=stripe.webhooks.generateTestHeaderString({payload:invoice,secret:process.env.STRIPE_WEBHOOK_SECRET})
 const result=await fetch("http://localhost:5199/api/stripe/webhook",{method:"POST",body:invoice,headers:{"Content-Type":"application/json","Stripe-Signature":signature}})
 assert.equal(result.status,200)
}else await api(0,"me/sync",{})
assert.equal((await api(0,"me/billing")).memberships.find(m=>m.product===planId).active,false)
console.log(planId,"subscription, signed webhook replay, renewal pause, resume and cancellation passed")
}
}finally{
for(const p of cleanup){await stripe.products.update(p.product,{active:false})};customer??=(await sql("select stripe_customer_id from users where id=$1",[a.id]))[0].stripe_customer_id
if(customer){const entry=await stripe.customers.retrieve(customer);if(entry.metadata?.astra_user_id===a.id&&!entry.livemode)await stripe.customers.del(customer)}
}
}catch(e){console.log(e.type,e.code,e.message?.replace(/(sk|cs|cus|pm|price|sub)_[\w]+/g,"[redacted]").slice(0,240));process.exitCode=1}finally{await client.query("rollback");client.release();await pool.end();process.exit(process.exitCode||0)}
