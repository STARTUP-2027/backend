# Catalog verification

Run from backend with Node 24 and a configured disposable PostgreSQL database. Build the API first with npm run build. Use the local Docker judge described in practice-judge.md.

- node verify-solutions.mjs runs the JavaScript references against the stored suites for all 620 rows. The catalog contains 449 unique titles. Multiple rows share tests. A pass confirms agreement with those cases, not general correctness.
- node boundary.mjs compares selected trusted references with independent calculations on 20,490 inputs and assertions. Never load student submissions through this script.
- Set NODE_ENV=test and run node course-review.mjs to check lesson access, checkpoints and assessments in a transaction.
- Run node payment-review.mjs only in a dedicated Stripe test environment. This creates external test resources. Database rollback cannot undo Stripe operations. Check hosted checkout, authentication challenges and webhook delivery separately before release.

## Course migration

publish.mjs --publish is a one-time migration from the six original courses. Back up PostgreSQL first. Do not rerun it on the published catalog. It retires original courses to preserve enrollment history. Each new course pairs 25 interactive walkthroughs with 25 labs. The curriculum references the ordered title list in curriculum-titles.json by index. Preserve that order. Review generated explanations, traces, quiz distractors and cross-course exercise reuse before editorial sign-off.
