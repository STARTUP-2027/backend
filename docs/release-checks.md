# Academy release checks

## Existing database

Back up the database. Apply db/hackathon_play.sql once before deploying the server. The migration adds competition tables and registration fields and supplies five starter questions for existing events without questions. Adjust legacy event descriptions before inviting participants. New events use the questions entered by an administrator. Each round lasts up to 20 minutes or until the scheduled end, whichever comes first.

## Stripe configuration

Configure the HTTPS endpoint at /api/stripe/webhook on the API origin. Keep STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET on the server and use credentials from the same Stripe environment. The endpoint requires the original request bytes and Stripe-Signature header.

Subscribe to these events handled by the application.

- checkout.session.completed and checkout.session.async_payment_succeeded
- customer.subscription.created, customer.subscription.updated, customer.subscription.deleted, customer.subscription.paused and customer.subscription.resumed
- invoice.paid, invoice.payment_succeeded and invoice.payment_failed

Verify a checkout and a cancellation in test mode. Confirm delivery in Stripe and inspect the membership from the account that purchased it. A repeated delivery should leave a single stripe_webhook_events row for the event ID. To test recovery, use the customer's Subscriptions page and select Sync subscriptions after a missed delivery. The API reads the authenticated account's stored customer ID. Never provide a customer or subscription ID manually. Advertising purchases still need administrator approval before display.

## Test commands

Build backend with npm run build. Run the following sequentially in a disposable environment with NODE_ENV=test and port 5199 free.

- node competition-review.mjs
- node platform.test.mjs
- node course-review.mjs
- node payment-review.mjs (requires dedicated Stripe test credentials and creates temporary Stripe test objects)
- node judge.test.mjs (requires Docker with astra-judge:1)

Before external access, isolate the code runner as described in practice-judge.md. The regular quiz countdown is browser-driven. Use server-enforced deadlines before treating these quizzes as supervised exams.
