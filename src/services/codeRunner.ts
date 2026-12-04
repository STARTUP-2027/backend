import vm from "vm";
import fs from "fs";
import os from "os";
import path from "path";
import { execFileSync } from "child_process";

export interface DsaTestCase {
  id: string;
  input: any;
  expected: any;
  displayInput: string;
  displayExpected: string;
}

export interface TestCaseResult {
  id: string;
  passed: boolean;
  displayInput: string;
  displayExpected: string;
  actualOutput: string;
  error?: string;
}

function deepEqual(a: any, b: any): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((v, i) => deepEqual(v, b[i]));
  }
  if (typeof a === "object" && typeof b === "object") {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    return ka.every((k) => deepEqual(a[k], b[k]));
  }
  return false;
}

export function runDsaTests(
  language: "javascript" | "python" | "java" | "cpp",
  code: string,
  testCases: DsaTestCase[]
): { results: TestCaseResult[]; allPassed: boolean; compileError?: string } {
  if (language === "javascript") {
    const results: TestCaseResult[] = [];
    for (const tc of testCases) {
      try {
        const sandbox: any = {
          __input: JSON.parse(JSON.stringify(tc.input)),
          __result: undefined,
        };
        const wrapped = `${code}\n;if (typeof solve !== 'function') { throw new Error('Please define function solve(input)'); }\n__result = solve(__input);`;
        vm.runInNewContext(wrapped, sandbox, { timeout: 1500 });
        const passed = deepEqual(sandbox.__result, tc.expected);
        results.push({
          id: tc.id,
          passed,
          displayInput: tc.displayInput,
          displayExpected: tc.displayExpected,
          actualOutput: JSON.stringify(sandbox.__result),
        });
      } catch (err: any) {
        results.push({
          id: tc.id,
          passed: false,
          displayInput: tc.displayInput,
          displayExpected: tc.displayExpected,
          actualOutput: "Error",
          error: err?.message || String(err),
        });
      }
    }
    return { results, allPassed: results.every((r) => r.passed) };
  }

  if (language === "python") {
    const runner = `
import json, sys
${code}

if 'solve' not in globals():
    print(json.dumps({"compileError": "Please define def solve(input):"}))
    sys.exit(0)

cases = json.loads(${JSON.stringify(JSON.stringify(testCases.map((t) => ({ id: t.id, input: t.input }))))})
out = []
for c in cases:
    try:
        res = solve(c["input"])
        out.append({"id": c["id"], "actual": res})
    except Exception as e:
        out.append({"id": c["id"], "error": str(e)})
print(json.dumps({"results": out}))
`;
    try {
      const stdout = execFileSync("python", ["-c", runner], {
        timeout: 3000,
        encoding: "utf8",
      });
      const parsed = JSON.parse(stdout.trim());
      if (parsed.compileError) {
        return { results: [], allPassed: false, compileError: parsed.compileError };
      }
      const results: TestCaseResult[] = testCases.map((tc, i) => {
        const item = parsed.results?.[i] || {};
        if (item.error) {
          return {
            id: tc.id,
            passed: false,
            displayInput: tc.displayInput,
            displayExpected: tc.displayExpected,
            actualOutput: "Error",
            error: item.error,
          };
        }
        const passed = deepEqual(item.actual, tc.expected);
        return {
          id: tc.id,
          passed,
          displayInput: tc.displayInput,
          displayExpected: tc.displayExpected,
          actualOutput: JSON.stringify(item.actual),
        };
      });
      return { results, allPassed: results.every((r) => r.passed) };
    } catch (err: any) {
      return {
        results: [],
        allPassed: false,
        compileError: err?.stderr || err?.message || "Python execution failed.",
      };
    }
  }

  if (language === "java") {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "astra-java-"));
    try {
      // Expect user to define: public class Solution { public static String solve(String jsonInput) { ... } }
      const mainSrc = `
public class Main {
  public static void main(String[] args) throws Exception {
    String[] inputs = new String[] { ${testCases
      .map((tc) => JSON.stringify(JSON.stringify(tc.input)))
      .join(", ")} };
    for (int i = 0; i < inputs.length; i++) {
      try {
        String res = String.valueOf(Solution.solve(inputs[i]));
        System.out.println("CASE_" + i + ":" + res);
      } catch (Throwable t) {
        System.out.println("ERR_" + i + ":" + t.getMessage());
      }
    }
  }
}
`;
      fs.writeFileSync(path.join(tmpDir, "Solution.java"), code, "utf8");
      fs.writeFileSync(path.join(tmpDir, "Main.java"), mainSrc, "utf8");
      execFileSync("javac", ["Solution.java", "Main.java"], { cwd: tmpDir, timeout: 6000, encoding: "utf8" });
      const stdout = execFileSync("java", ["-cp", tmpDir, "Main"], { timeout: 4000, encoding: "utf8" });
      const lines = stdout.trim().split(/\r?\n/);
      const results: TestCaseResult[] = testCases.map((tc, i) => {
        const line = lines.find((l) => l.startsWith(`CASE_${i}:`) || l.startsWith(`ERR_${i}:`)) || "";
        if (line.startsWith(`ERR_${i}:`)) {
          return {
            id: tc.id,
            passed: false,
            displayInput: tc.displayInput,
            displayExpected: tc.displayExpected,
            actualOutput: "Error",
            error: line.slice(`ERR_${i}:`.length),
          };
        }
        const rawActual = line.startsWith(`CASE_${i}:`) ? line.slice(`CASE_${i}:`.length).trim() : "";
        let parsedActual: any = rawActual;
        try {
          parsedActual = JSON.parse(rawActual);
        } catch {
          // keep string
        }
        const passed = deepEqual(parsedActual, tc.expected) || rawActual === JSON.stringify(tc.expected);
        return {
          id: tc.id,
          passed,
          displayInput: tc.displayInput,
          displayExpected: tc.displayExpected,
          actualOutput: rawActual || "(empty)",
        };
      });
      return { results, allPassed: results.every((r) => r.passed) };
    } catch (err: any) {
      return {
        results: [],
        allPassed: false,
        compileError: err?.stderr || err?.message || "Java compilation failed.",
      };
    } finally {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {}
    }
  }

  return {
    results: [],
    allPassed: false,
    compileError: "C++ compiler (g++) is not installed on this server. Please run with JavaScript, Python, or Java.",
  };
}
