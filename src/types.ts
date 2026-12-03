export type ContentBlockType =
  | "video"
  | "rich_text"
  | "image"
  | "diagram"
  | "code"
  | "callout"
  | "quiz"
  | "checklist"
  | "animation"
  | "resources";

export interface FlowchartNode {
  id: string;
  label: string;
  subtitle?: string;
  shape: "start" | "process" | "decision" | "database" | "io";
  x: number;
  y: number;
  color?: "emerald" | "blue" | "indigo" | "amber" | "rose" | "slate";
}

export interface FlowchartEdge {
  id: string;
  from: string;
  to: string;
  label?: string;
}

export interface InlineDownloadLink {
  id: string;
  label: string;
  url: string;
  size?: string;
  format?: string;
  position?: "top" | "middle" | "bottom";
}

export interface ContentBlock {
  id: string;
  type: ContentBlockType;
  title?: string;
  cardStyle?: "default" | "bordered" | "elevated" | "minimal" | "accent";
  // video
  videoUrl?: string;
  videoDuration?: string;
  videoProvider?: "youtube" | "vimeo" | "mp4" | "stream";
  videoWidthPct?: number;
  timestamps?: Array<{ time: string; label: string; seconds?: number }>;
  transcript?: string;
  // rich_text
  content?: string;
  textAlign?: "left" | "center" | "right" | "justify";
  textLayout?: "single" | "two_column" | "split_left" | "split_right";
  fontSize?: "sm" | "base" | "lg";
  sidePanelTitle?: string;
  sidePanelBody?: string;
  inlineDownloads?: InlineDownloadLink[];
  // image
  imageUrl?: string;
  imageCaption?: string;
  imageLayout?: "full" | "contained" | "side";
  imageWidthPct?: number;
  imageMaxHeightPx?: number;
  imageAlign?: "left" | "center" | "right";
  imageFit?: "cover" | "contain";
  imageRounded?: "none" | "lg" | "2xl";
  // diagram
  diagramMode?: "visual" | "mermaid";
  diagramType?: "flowchart" | "architecture" | "sequence" | "state" | "pipeline";
  diagramCode?: string;
  flowchartNodes?: FlowchartNode[];
  flowchartEdges?: FlowchartEdge[];
  // code
  codeLanguage?: string;
  codeSnippet?: string;
  codeOutput?: string;
  // callout
  calloutTone?: "tip" | "warning" | "info" | "success" | "protip";
  calloutMessage?: string;
  // quiz
  quizQuestion?: string;
  quizOptions?: string[];
  quizCorrectIndex?: number;
  quizExplanation?: string;
  quizPoints?: number;
  quizHint?: string;
  // checklist
  checklistItems?: Array<{ id: string; text: string; done?: boolean }>;
  // animation / embed
  embedUrl?: string;
  animationType?: "lottie" | "codepen" | "figma" | "interactive";
  // resources
  resourceFiles?: Array<{ name: string; url: string; size: string; type: string }>;
}

export interface QuizQuestion {
  id: string;
  question: string;
  options: string[];
  correctIndex: number;
  explanation: string;
  points?: number;
}

export interface CourseResource {
  id: string;
  name: string;
  type: "pdf" | "code" | "cheat-sheet" | "doc" | "diagram";
  url?: string;
  size?: string;
  description?: string;
}

export interface ChapterTimestamp {
  time: string;
  seconds: number;
  label: string;
}

export interface HierarchyItem {
  id: string;
  title: string;
  type: "module" | "submodule" | "lesson" | "video" | "reading" | "lab" | "quiz" | "exercise";
  duration?: string;
  summary?: string;
  notes?: string;
  videoUrl?: string;
  transcript?: string;
  timestamps?: ChapterTimestamp[];
  codeSnippet?: string;
  labObjective?: string;
  expectedOutput?: string;
  quizzes?: QuizQuestion[];
  resources?: CourseResource[];
  flashcards?: Array<{ front: string; back: string }>;
  blocks?: ContentBlock[];
  children?: HierarchyItem[];
}

export interface Lesson {
  id: string;
  title: string;
  duration: string;
  type: "video" | "code" | "quiz" | "reading" | "lab";
  videoUrl?: string;
  transcript?: string;
  timestamps?: ChapterTimestamp[];
  summary: string;
  notes: string;
  codeSnippet?: string;
  labObjective?: string;
  expectedOutput?: string;
  blocks?: ContentBlock[];
  quiz?: {
    question: string;
    options: string[];
    correctIndex: number;
    explanation: string;
  };
  quizzes?: QuizQuestion[];
  resources?: CourseResource[];
  flashcards?: Array<{ front: string; back: string }>;
  children?: HierarchyItem[];
}

export interface Module {
  id: string;
  title: string;
  duration: string;
  lessons: Lesson[];
  submodules?: HierarchyItem[];
}

export interface Course {
  id: string;
  slug: string;
  title: string;
  tagline: string;
  description: string;
  category: "ai" | "fullstack" | "security" | "devops" | "design";
  categoryLabel: string;
  level: "Beginner" | "Intermediate" | "Advanced" | "All Levels";
  duration: string;
  lessonsCount: number;
  studentsCount: number;
  rating: number;
  reviewsCount: number;
  price: number; // 0 for free
  featured?: boolean;
  bestseller?: boolean;
  bannerGradient: string;
  thumbnailUrl?: string;
  instructor: {
    name: string;
    role: string;
    avatar: string;
    company: string;
  };
  skills: string[];
  modules: Module[];
}

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  role: "student" | "admin" | "visitor";
  avatar: string;
  title: string;
  xp: number;
  streak: number;
  enrolledCourseIds: string[];
  completedLessonIds: string[];
  subscriptionTier: "free" | "pro" | "enterprise";
  isTrialActive?: boolean;
  trialDaysLeft?: number;
  dailyProblemsSolved: number;
  lastSolvedDate?: string;
}

// Subscription & Entitlement Models
export interface SubscriptionPlan {
  id: "starter" | "pro" | "enterprise";
  name: string;
  badge?: string;
  tagline: string;
  monthlyPrice: number;
  annualMonthlyPrice: number;
  annualDiscountPct: number;
  currency: string;
  isPopular?: boolean;
  ctaText: string;
  features: string[];
  limits: {
    maxCoursesAccess: number | "unlimited";
    dailyDsaProblemLimit: number | "unlimited";
    verifiedCertificates: boolean;
    arena1v1Mode: boolean;
    aiCodeSandbox: boolean;
    courseStudioAccess: boolean;
  };
}

export interface SubscriptionModalConfig {
  upgradeModal: {
    badge: string;
    title: string;
    subtitle: string;
    priceDisplay: string;
    annualDiscountBadge: string;
    ctaPrimary: string;
    ctaSecondary: string;
    guaranteeNotice: string;
    perks: Array<{ icon: string; text: string }>;
  };
  limitReachedModal: {
    title: string;
    subtitle: string;
    ctaText: string;
    perks: Array<{ icon: string; text: string }>;
  };
}
