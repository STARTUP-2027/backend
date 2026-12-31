# Practice judge

The local API uses a Docker image with Python 3, Node.js, Java with Gson and C++17 with nlohmann JSON. Start Docker Desktop in Linux container mode before running code. From the backend directory, build and check it with

```powershell
docker build -t astra-judge:1 -f Judge.Dockerfile .
npm.cmd run build
node judge.test.mjs
node catalog.test.mjs
```

The second test requires the configured database. It checks the presence of three or more unique inputs per catalog row and verifies JSON transport for each language. It does not independently derive the correct answers.

The signed-in editor sends a database problem ID, language, source and mode to POST /api/dsa-sheets/solve. Custom mode accepts JSON and shows output. Sample mode uses the first two cases. Submit runs the complete suite and only saves a solve when all outputs match. Each batch shares one process and a three-second run budget after compilation. Return JSON-compatible values and avoid stdout logging. Structural output equality is exact, including array order.

The stable ID mapping is in src/services/problemKeys.json. Suites in src/services/suites.json define the statement and ordered input/output pairs. New problem titles without a suite support custom inputs only. Add a unique key and a suite before publishing new graded content. Keep examples first. Only the first two examples are sent with the sheet. Rebuild and restart the API after changing the catalog.

## Deployment limits

These controls are intended for local practice. For a public multi-user deployment, move compilation off the API host to a dedicated, isolated runner with a bounded queue, resource monitoring and a reviewed isolation policy. Do not expose the Docker socket to submissions. The current per-process concurrency limit is three and an individual account can run one job at a time. The API process requires Docker access. Do not rely on these short practice suites for high-stakes grading.

The study panel stores visual preferences per account in browser storage. Code drafts are kept in session storage per account, problem and language. Local music files are played through a browser object URL. No audio is uploaded.
