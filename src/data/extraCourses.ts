import { Course } from "../types.js";

export const SYSTEM_DESIGN_COURSE: Course = {
  id: "system-design-distributed",
  slug: "system-design-distributed",
  title: "System Design & High-Scale Distributed Architecture",
  tagline: "Design petabyte-scale systems: Consistent Hashing, Rate Limiters, Sharding & Eventual Consistency",
  description:
    "Master real-world system design from first principles. Learn capacity estimation, L4/L7 load balancing, distributed caching, consistent hashing rings, database sharding, and fault-tolerant consensus.",
  category: "fullstack",
  categoryLabel: "System Design & Architecture",
  level: "Advanced",
  duration: "24 Hours",
  lessonsCount: 4,
  studentsCount: 4120,
  rating: 4.96,
  reviewsCount: 890,
  price: 0,
  featured: true,
  bestseller: true,
  thumbnailUrl: "https://images.unsplash.com/photo-1558494949-ef010cbdcc31?auto=format&fit=crop&w=800&q=80",
  bannerGradient: "linear-gradient(135deg, #2563eb 0%, #7c3aed 100%)",
  instructor: {
    name: "Dr. Aris Vance",
    role: "Principal Systems Architect",
    avatar: "AV",
    company: "Astra Labs",
  },
  skills: ["System Design", "Consistent Hashing", "Database Sharding", "Redis Caching", "Rate Limiting", "CAP Theorem"],
  modules: [
    {
      id: "sd-mod-1",
      title: "Module 1: Traffic Routing, Load Balancing & Rate Limiting",
      duration: "8 Hours",
      lessons: [
        {
          id: "sd-1-1",
          title: "L4 vs L7 Load Balancing & Global Anycast Routing",
          duration: "28 min",
          type: "video",
          summary:
            "Understand how modern API gateways distribute millions of RPS across regional clusters with zero single points of failure.",
          notes: `# L4 vs L7 Load Balancing\n\n- **L4 (Transport Layer):** Routes packets based on IP + TCP/UDP port using NAT/DSR with ultra-low latency.\n- **L7 (Application Layer):** Terminates TLS, inspects HTTP headers/paths/cookies, and routes to specialized microservices.`,
          codeSnippet: `// Token Bucket Rate Limiter (TypeScript)\nclass TokenBucket {\n  private tokens: number;\n  private lastRefill = Date.now();\n  constructor(private capacity: number, private refillPerSec: number) {\n    this.tokens = capacity;\n  }\n  allow(): boolean {\n    const now = Date.now();\n    this.tokens = Math.min(this.capacity, this.tokens + ((now - this.lastRefill) / 1000) * this.refillPerSec);\n    this.lastRefill = now;\n    if (this.tokens >= 1) { this.tokens -= 1; return true; }\n    return false;\n  }\n}\nconsole.log("Allowed:", new TokenBucket(5, 2).allow());`,
          blocks: [
            {
              id: "sd-blk-1",
              type: "diagram",
              title: "High-Scale Request Routing Flowchart",
              diagramType: "flowchart",
              diagramCode:
                'flowchart LR\n  Client["Client App"] --> DNS["GeoDNS / Anycast"]\n  DNS --> WAF["Edge WAF & Rate Limiter"]\n  WAF --> L7["L7 API Gateway"]\n  L7 --> Cache["Redis Cluster"]\n  L7 --> Service["Stateless Microservices"]\n  Service --> DB[("Sharded PostgreSQL")]',
            },
          ],
          quizzes: [
            {
              id: "sd-q-1",
              question: "Which load balancer layer inspects HTTP URLs and JWT headers to route traffic?",
              options: ["Layer 4 (TCP/UDP)", "Layer 7 (Application)", "Layer 2 (Data Link)", "Layer 3 (IP)"],
              correctIndex: 1,
              explanation:
                "Layer 7 load balancers terminate TLS and parse HTTP paths, headers, and cookies before choosing a backend target.",
            },
          ],
        },
        {
          id: "sd-1-2",
          title: "Distributed Rate Limiting: Token Bucket vs Sliding Window",
          duration: "32 min",
          type: "lab",
          summary: "Implement atomic Redis Lua rate limiters that protect APIs from burst floods and DDoS.",
          notes:
            "# Distributed Rate Limiting\nUse Redis atomic Lua scripts or sorted sets to enforce per-user quotas across stateless API nodes.",
          labObjective: "Implement a Token Bucket check that rejects requests once tokens drop below 1.",
          expectedOutput: "Allowed: true",
          codeSnippet: `const bucket = { tokens: 3, take() { if (this.tokens > 0) { this.tokens--; return true; } return false; } };\nconsole.log("Allowed:", bucket.take());`,
        },
      ],
    },
    {
      id: "sd-mod-2",
      title: "Module 2: Consistent Hashing, Caching & Database Sharding",
      duration: "8 Hours",
      lessons: [
        {
          id: "sd-2-1",
          title: "Consistent Hashing Rings & Virtual Nodes",
          duration: "35 min",
          type: "video",
          summary: "Minimize key remapping when cache or storage nodes join or leave a distributed cluster.",
          notes:
            "# Consistent Hashing\nBy hashing both server IDs and keys onto a 0..2^32-1 ring with virtual nodes, adding or removing a node only moves ~1/N keys.",
          blocks: [
            {
              id: "sd-blk-2",
              type: "diagram",
              title: "Consistent Hashing & Cache-Aside Flow",
              diagramType: "flowchart",
              diagramCode:
                'flowchart TD\n  Req["Read Key K"] --> Ring["Hash Ring Lookup"]\n  Ring --> Hit{"Cache Hit?"}\n  Hit -- Yes --> Return["Return Cached Value"]\n  Hit -- No --> Shard["Query Primary DB Shard"]\n  Shard --> Populate["Write Back to Cache with TTL"]\n  Populate --> Return',
            },
          ],
          quizzes: [
            {
              id: "sd-q-2",
              question: "Why do production consistent hashing rings use virtual nodes (vnodes)?",
              options: [
                "To evenly balance key distribution and prevent hotspots across heterogeneous servers",
                "To encrypt keys with AES-256",
                "To bypass TCP handshakes",
                "To disable replication",
              ],
              correctIndex: 0,
              explanation: "Virtual nodes assign multiple positions per physical server on the ring, smoothing out key variance.",
            },
          ],
        },
        {
          id: "sd-2-2",
          title: "Horizontal Sharding, Read Replicas & CAP Theorem",
          duration: "30 min",
          type: "quiz",
          summary: "Choose partition keys, avoid cross-shard joins, and balance consistency vs availability.",
          notes:
            "# Horizontal Sharding\nPick a high-cardinality shard key aligned with your primary query pattern (e.g., tenant_id or user_id).",
          quizzes: [
            {
              id: "sd-q-3",
              question:
                "According to the CAP theorem, during a network partition (P), a distributed data store must choose between:",
              options: [
                "Consistency (C) and Availability (A)",
                "Compression (C) and Authentication (A)",
                "Caching (C) and Auditing (A)",
                "Latency and Storage",
              ],
              correctIndex: 0,
              explanation:
                "When a network partition occurs, nodes must either reject writes/reads to preserve Consistency (CP) or serve potentially stale data to remain Available (AP).",
            },
          ],
        },
      ],
    },
  ],
};

export function buildFullCoursesCatalog(baseCourses: Course[]): Course[] {
  const all: Course[] = [
    ...baseCourses.map((c) => ({ ...c, modules: c.modules.map((m) => ({ ...m, lessons: [...m.lessons] })) })),
    SYSTEM_DESIGN_COURSE,
  ];

  for (const course of all) {
    for (const mod of course.modules) {
      for (const lesson of mod.lessons) {
        if (!lesson.blocks || lesson.blocks.length === 0) {
          lesson.blocks = [
            {
              id: `${lesson.id}-diag`,
              type: "diagram",
              title: `${lesson.title} — Architecture Flow`,
              diagramType: "flowchart",
              diagramCode: `flowchart LR\n  Input["Input / Request"] --> Core["${course.categoryLabel} Engine"]\n  Core --> Validate["Validation & Guardrails"]\n  Validate --> Output["Production Output"]`,
            },
          ];
        }
        if ((!lesson.quizzes || lesson.quizzes.length === 0) && !lesson.quiz) {
          lesson.quizzes = [
            {
              id: `${lesson.id}-q1`,
              question: `What is the primary engineering goal of "${lesson.title}"?`,
              options: [
                lesson.summary || "Build reliable, production-grade systems with clear invariants",
                "Skip validation and hardcode secrets in client bundles",
                "Avoid observability and automated testing",
                "Store unbounded state in memory without limits",
              ],
              correctIndex: 0,
              explanation: lesson.summary || "Production systems rely on clear invariants, validation, and observability.",
            },
          ];
        }
      }
    }

    if (course.modules.length < 2) {
      course.modules.push({
        id: `${course.id}-mod-2`,
        title: `Module 2: Production Architecture, Flowcharts & Assessment`,
        duration: "4.5 Hours",
        lessons: [
          {
            id: `${course.id}-2-1`,
            title: `${course.skills[0] || course.categoryLabel} Production Pipeline & Flowchart`,
            duration: "26 min",
            type: "reading",
            summary: `End-to-end architectural blueprint and failure-mode checklist for ${course.title}.`,
            notes: `# Production Blueprint\n\n- **Observability:** Emit structured logs, latency histograms, and trace IDs.\n- **Resilience:** Apply timeouts, bounded retries with jitter, and circuit breakers.\n- **Security:** Enforce least-privilege RBAC and strict input validation at every boundary.`,
            blocks: [
              {
                id: `${course.id}-2-1-flow`,
                type: "diagram",
                title: "Production Execution Pipeline",
                diagramType: "flowchart",
                diagramCode: `flowchart TD\n  Req["Incoming Request"] --> Auth["Auth & RBAC Check"]\n  Auth --> Exec["${course.skills[0] || "Core"} Worker"]\n  Exec --> Telemetry["Metrics & Tracing"]\n  Telemetry --> Done["Verified Response"]`,
              },
            ],
            codeSnippet: `// ${course.title} — Production Health & Verification\nconst pipeline = { module: "${course.slug}", status: "verified", checks: ["auth", "rate-limit", "telemetry"] };\nconsole.log(JSON.stringify(pipeline));`,
          },
          {
            id: `${course.id}-2-2`,
            title: `Module Assessment: ${course.skills[0] || course.categoryLabel} Mastery Test`,
            duration: "20 min",
            type: "quiz",
            summary: `Verify your mastery of ${course.title} concepts before claiming your certificate.`,
            notes: "# Module Mastery Assessment\nComplete the test below to unlock your module milestone badge.",
            quizzes: [
              {
                id: `${course.id}-2-2-q1`,
                question: `Which practice is essential when deploying ${course.skills[0] || course.categoryLabel} workloads to production?`,
                options: [
                  "Enforcing strict validation, observability, and least-privilege access",
                  "Disabling error handling and timeouts",
                  "Exposing admin credentials in frontend code",
                  "Skipping database constraints and indexes",
                ],
                correctIndex: 0,
                explanation: "Strict validation, observability, and least-privilege access prevent outages and security breaches.",
              },
            ],
          },
        ],
      });
    }

    course.lessonsCount = course.modules.reduce((acc, m) => acc + m.lessons.length, 0);
  }

  return all;
}
