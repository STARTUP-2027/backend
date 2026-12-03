# Astra Academy — PostgreSQL Database Schema & Architecture Documentation

This document describes the full PostgreSQL schema defined in [schema.sql](../db/schema.sql), including **RBAC permissions**, **subscription tier limits**, **strict database-level course preview/locking**, **indexing & pagination**, and **code-driven Stripe synchronization**.

---

## 1. Entity Relationship Diagram

```mermaid
erDiagram
    roles ||--o{ role_permissions : has
    permissions ||--o{ role_permissions : granted_to
    roles ||--o{ users : assigned
    users ||--o{ refresh_tokens : owns
    users ||--o{ user_subscriptions : subscribes
    subscription_plans ||--o{ user_subscriptions : defines
    user_subscriptions ||--o{ subscription_invoices : generates
    users ||--o{ subscription_invoices : billed_to

    users ||--o{ courses : creates
    courses ||--o{ course_modules : contains
    course_modules ||--o{ course_lessons : contains
    course_lessons ||--|| lesson_contents : isolates_payload
    users ||--o{ enrollments : enrolls
    courses ||--o{ enrollments : has
    users ||--o{ lesson_progress : tracks
    course_lessons ||--o{ lesson_progress : completed

    dsa_sheets ||--o{ dsa_topics : contains
    dsa_topics ||--o{ dsa_patterns : contains
    dsa_patterns ||--o{ dsa_problems : contains
    users ||--o{ user_dsa_progress : solves

    arena_challenges ||--o{ arena_submissions : receives
    users ||--o{ arena_submissions : submits
    hackathons ||--o{ hackathon_registrations : registers
    users ||--o{ certificates : earns
    courses ||--o{ certificates : issues
```

---

## 2. User Roles, Permissions & Subscription Matrix

### 2.1 System Roles (`roles` & `permissions`)

| Role ID | Description | Key Permissions |
| :--- | :--- | :--- |
| `visitor` | Unauthenticated guest | `courses:read_public`, `courses:preview_free`, `plans:read`, `certificates:verify` |
| `student` | Registered learner | All `visitor` permissions + `courses:enroll`, `lessons:complete`, `notes:crud`, `dsa:solve`, `arena:submit`, `battles:join` |
| `instructor` | Course & Quiz creator | All `student` permissions + `courses:create`, `courses:update_own`, `courses:configure_preview`, `quizzes:crud` |
| `admin` | Platform Administrator | Full system access (`*`), user/tier management, Stripe plan/price sync, all courses/lessons unlocked |

### 2.2 Subscription Tiers & Metadata Limits (`subscription_plans`)

All limits are stored in `subscription_plans.limits` (JSONB) **and** mirrored into **Stripe Product/Price `metadata`** so Stripe and PostgreSQL remain a single source of truth:

| Plan ID | Monthly Price | Annual Monthly | Max Courses | Daily DSA Limit | Verified Certs | 1v1 Arena | AI Sandbox | Course Studio |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `free` | `$0` | `$0` | `2` | `5 / day` | No | No | No | No |
| `starter` | `$19/mo` | `$15/mo` | `10` | `10 / day` | No | No | Yes | No |
| `pro` | `$49/mo` | `$39/mo` | `unlimited` | `unlimited` | Yes | Yes | Yes | Yes |
| `enterprise` | `$99/mo` | `$79/mo` | `unlimited` | `unlimited` | Yes | Yes | Yes | Yes |

---

## 3. Strict Course Preview & Content Locking Architecture

To guarantee that **locked lesson data is never fetched from PostgreSQL or sent to the frontend** without a valid subscription:

1. **Structural Isolation (`course_lessons` vs `lesson_contents`)**:
   - `course_lessons` stores only **public outline metadata**: `id`, `title`, `duration`, `lesson_type`, `sort_order`, `is_free_preview`, and `required_tier`.
   - `lesson_contents` stores all **protected payload**: `video_url`, `transcript`, `notes`, `code_snippet`, `lab_objective`, `expected_output`, `content_blocks`, `quizzes`, `resources`, and `flashcards`.
2. **Admin Preview Configuration**:
   - Admins/Instructors toggle `is_free_preview` and `required_tier` on any module (`course_modules`) or lesson (`course_lessons`) via `PATCH /api/admin/courses/:courseId/preview-config`.
3. **Zero-Leak DB Queries**:
   - `GET /api/courses/:id` queries **only** `courses`, `course_modules`, and `course_lessons`. It **never joins `lesson_contents`**, returning `isLocked: true/false` per lesson.
   - `GET /api/courses/:id/lessons/:lessonId` verifies authorization *before* querying `lesson_contents`:
     - Allowed if `lesson.is_free_preview = true` OR `module.is_free_preview = true`
     - Allowed if `user.role_id = 'admin'`
     - Allowed if `user` has an active subscription whose tier rank satisfies `lesson.required_tier` (or `course.price_cents = 0` and user is enrolled)
     - Otherwise, returns `HTTP 403 Forbidden` with `{ locked: true, reason: "subscription_required", upgradeModal }` — **`lesson_contents` is never queried**.

---

## 4. Stripe Integration & Code-Driven Sync

You only need to configure **API keys** and **one Webhook URL** (`POST /api/stripe/webhook`) in the Stripe Dashboard:

1. **Plans, Prices & Metadata Sync (`backend/src/services/stripeSync.ts`)**:
   - `syncPlansToStripe()`: Automatically creates Stripe Products (`stripe_product_id`), creates Monthly & Annual Prices (`stripe_monthly_price_id`, `stripe_annual_price_id`), archives old prices when prices change in code/DB, and pushes `limits` into Stripe `metadata`.
   - `PATCH /api/admin/plans/:id`: Updates price or limits in PostgreSQL and immediately syncs to Stripe.
2. **Automatic Customer Creation**:
   - On checkout (`POST /api/subscription/checkout`), if `users.stripe_customer_id` is `NULL`, the backend creates a Stripe Customer, stores `stripe_customer_id` in `users`, and opens a Stripe Checkout Session.
3. **Webhook Event Synchronization (`POST /api/stripe/webhook`)**:
   - Verifies `stripe-signature` using `STRIPE_WEBHOOK_SECRET` on the raw request body.
   - Deduplicates events via `stripe_webhook_events(event_id PK)`.
   - Syncs `customer.subscription.*` -> `user_subscriptions` + `users.subscription_tier` + `synced_limits`.
   - Syncs `invoice.paid` / `invoice.payment_failed` -> `subscription_invoices` (`stripe_invoice_id`, `hosted_invoice_url`, `invoice_pdf_url`, `amount_paid_cents`).
   - Syncs `product.updated` / `price.updated` -> `subscription_plans`.

---

## 5. Indexing & Pagination Strategy

- **Pagination**: All list endpoints (`GET /api/courses`, `GET /api/contests`, `GET /api/dsa-sheets/:slug`, `GET /api/admin/students`, `GET /api/notes`) support `page`, `limit` (capped at 50), `total`, and `totalPages` using `LIMIT / OFFSET` with `COUNT(*) OVER()` or indexed count queries.
- **Key Indexes**:
  - `idx_courses_published_cat_level`, `idx_courses_popularity`, `idx_courses_skills_gin` (GIN index for fast skill tag filtering)
  - `idx_modules_course_sort`, `idx_lessons_module_sort`
  - `idx_users_email`, `idx_users_stripe_customer`, `idx_users_xp_desc`
  - `idx_user_subs_user_status`, `idx_invoices_user_created`
  - `idx_dsa_topics_sheet_sort`, `idx_dsa_patterns_topic_sort`, `idx_dsa_problems_pattern_sort`
  - `idx_arena_cat_diff`, `idx_user_notes_user_folder`
