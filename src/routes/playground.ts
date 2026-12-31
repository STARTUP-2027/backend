import {requireAuth} from "../middleware/auth.js"
import { Router } from "express"
import { executionLimiter } from "../middleware/limits.js"
import { program, runProgram } from "../services/playgroundRunner.js"

export const playground = Router()
let active = 0

playground.post("/playground/run", requireAuth, executionLimiter, async (req, res) => {
  const input = program.safeParse(req.body)
  if (!input.success) {
    res.status(400).json({ message: "Choose a supported language and enter a program. Source and stdin each allow up to 65,536 characters." })
    return
  }
  if (active >= 3) {
    res.status(503).json({ message: "All playground runners are busy. Try again shortly." })
    return
  }
  const controller = new AbortController()
  const cancel = () => controller.abort()
  res.once("close", cancel)
  active++
  try {
    const report = await runProgram(input.data, controller.signal)
    if (!res.destroyed) res.json(report)
  } catch {
    if (!res.destroyed) res.status(503).json({ message: "The isolated runner is unavailable or exceeded its resource limits." })
  } finally {
    res.off("close", cancel)
    active--
  }
})
