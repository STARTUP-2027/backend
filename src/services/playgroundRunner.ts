import { spawn, execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import { z } from "zod"

export const program = z.object({
  language: z.enum(["javascript", "python", "cpp", "java"]),
  code: z.string().max(65536).refine(s => !!s.trim()),
  stdin: z.string().max(65536).default("")
}).strict()

const result = z.object({
  phase: z.enum(["compile", "run"]),
  exitCode: z.number().int().nullable(),
  timedOut: z.boolean(),
  truncated: z.boolean(),
  stdout: z.string().max(65536),
  stderr: z.string().max(65536),
  durationMs: z.number().nonnegative()
})

// Only this fixed launcher goes on the command line. Source and input travel over stdin.
const launcher = String.raw`
import json, sys, subprocess, tempfile, time
job = json.load(sys.stdin)
name, build, run = {
    "javascript": ("main.js", None, ["node", "main.js"]),
    "python": ("main.py", None, ["python3", "-u", "main.py"]),
    "cpp": ("main.cpp", ["g++", "-std=c++17", "main.cpp", "-o", "main"], ["./main"]),
    "java": ("Main.java", ["javac", "-J-Xmx192m", "-proc:none", "Main.java"], ["java", "-Xmx192m", "Main"])
}[job["language"]]
with open(name, "w", encoding="utf-8") as src:
    src.write(job["code"])

def execute(cmd, phase, seconds, data=b""):
    with tempfile.TemporaryFile() as out, tempfile.TemporaryFile() as err:
        start = time.monotonic()
        try:
            status = subprocess.run(cmd, input=data, stdout=out, stderr=err, timeout=seconds).returncode
        except subprocess.TimeoutExpired:
            status = None
        elapsed = round((time.monotonic() - start) * 1000)
        out.seek(0)
        err.seek(0)
        a, b = out.read(65537), err.read(65537)
        return dict(phase=phase, exitCode=status, timedOut=status is None,
                    durationMs=elapsed, truncated=max(len(a),len(b)) > 65536,
                    stdout=a[:65536].decode(errors="replace"), stderr=b[:65536].decode(errors="replace"))

report = execute(build, "compile", 18) if build else None
if report is None or report["exitCode"] == 0:
    report = execute(run, "run", 4, job["stdin"].encode())
print(json.dumps(report))
`

export function runProgram(job: z.infer<typeof program>, signal: AbortSignal) {
  return new Promise<z.infer<typeof result>>((resolve, reject) => {
    const name = "astra-play-" + randomUUID()
    const child = spawn("docker", [
      "run", "--rm", "--pull=never", "-i", "--name", name,
      "--network=none", "--read-only", "--user=65534:65534",
      "--cap-drop=ALL", "--security-opt=no-new-privileges",
      "--memory=768m", "--memory-swap=768m", "--cpus=1", "--pids-limit=64",
      "--ulimit", "fsize=16777216:16777216",
      "--tmpfs", "/tmp:rw,exec,nosuid,nodev,size=128m,mode=1777",
      "astra-judge:1", "python3", "-I", "-c", launcher
    ], { windowsHide: true })
    let output = ""
    let stopped = false
    function stop() {
      if (stopped) return
      stopped = true
      clearTimeout(timer)
      signal.removeEventListener("abort", stop)
      child.kill()
      execFile("docker", ["rm", "-f", name], { windowsHide: true, timeout: 5000 }, () => reject(Error("Runner stopped")))
    }
    const timer = setTimeout(stop, 30000)
    signal.addEventListener("abort", stop, { once: true })
    child.on("error", stop)
    child.stdin.on("error", stop)
    child.stderr.resume()
    child.stdout.setEncoding("utf8").on("data", chunk => {
      if (stopped) return
      output += chunk
      if (output.length > 800000) stop()
    })
    child.on("close", status => {
      if (stopped) return
      clearTimeout(timer)
      signal.removeEventListener("abort", stop)
      if (status !== 0) return stop()
      try { resolve(result.parse(JSON.parse(output))) }
      catch { reject(Error("Invalid runner response")) }
    })
    child.stdin.end(JSON.stringify(job))
  })
}
