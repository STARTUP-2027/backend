import rateLimit,{ipKeyGenerator} from "express-rate-limit"
import type {Request,RequestHandler} from "express"
import jwt from "jsonwebtoken"

function principal(req:Request) {
  if(req.user) return "user:"+req.user.id
  const auth=req.headers.authorization
  const token=auth?.startsWith("Bearer ")?auth.slice(7).trim():req.cookies?.astra_access_token
  if(token && process.env.JWT_ACCESS_SECRET){
    try{
      const decoded=jwt.verify(token,process.env.JWT_ACCESS_SECRET,{algorithms:["HS256"]})
      if(typeof decoded==="object" && typeof decoded.userId==="string")return "user:"+decoded.userId
    }catch{ /* Invalid sessions share the public address budget. */ }
  }
  return "ip:"+ipKeyGenerator(req.ip||req.socket.remoteAddress||"unknown")
}
function budget(label:string,limit:number,windowMs=60000,perIp=false,ignoreSuccess=false){
  return rateLimit({
    windowMs,limit,standardHeaders:"draft-7",legacyHeaders:false,
    skipSuccessfulRequests:ignoreSuccess,
    ...(perIp?{}:{keyGenerator:principal}),
    handler:(req,res)=>{
      const retryAfter=Math.max(1,Number(res.getHeader("Retry-After"))||Math.ceil(windowMs/1000))
      res.set("Retry-After",String(retryAfter)).status(429).json({
        success:false,retryAfter,message:label+" limit reached. Try again in "+retryAfter+" seconds."
      })
    }
  })
}
export const authLimiter=budget("Sign-in attempt",25,900000,true,true)
export const recoveryLimiter=budget("Account recovery",10,900000,true)
export const webhookLimiter=budget("Webhook",360,60000,true)
export const executionLimiter=budget("Code run",24)
const reads=budget("Page request",180)
const writes=budget("Update",90)
const live=budget("Live update",90)
const billing=budget("Billing action",12)
export const traffic:RequestHandler=(req,res,next)=>{
 const read=req.method==="GET"||req.method==="HEAD"
 const gate=read?(/^\/(events|duels)(\/|$)/i.test(req.path)?live:reads)
   :/^\/(me\/(sync|confirm|renewal)|subscription\/checkout)\/?$/i.test(req.path)?billing:writes
 gate(req,res,next)
}
