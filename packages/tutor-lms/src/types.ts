// Shared result types for the tutor-lms package.
// These live here (not in analyze.ts) so that report.ts can consume them
// without importing the analysis orchestration layer.

/** Classification of a lesson's video source / outcome. */
export type LessonType = "bunny" | "drmx" | "mp4" | "none" | "unknown" | "error";

/** Result of analysing a single lesson. */
export interface LessonResult {
  url: string;
  title: string;
  /** Duration in seconds, or null when unknown / errored. */
  seconds: number | null;
  type: LessonType;
  /** Error message (truncated) when type === 'error'. */
  error?: string;
  /** Probe strategy used by video-probe (e.g. 'head', 'moov-range'). */
  via?: string;
  /** Bytes read by the probe, when available. */
  bytesRead?: number;
}

/** Result of analysing a single course section. */
export interface SectionResult {
  idx: number;
  title: string;
  lessons: LessonResult[];
  /** Sum of durations of the countable video lessons in this section. */
  seconds: number;
  /** Count of countable video lessons in this section. */
  videos: number;
}

/** Full analysed-course result. */
export interface CourseResult {
  courseUrl: string;
  slug: string;
  title: string | null;
  sections: SectionResult[];
  totals: {
    sections: number;
    lessons: number;
    videos: number;
    seconds: number;
  };
  /** URLs still failing after retries (type === 'error'). */
  failed: string[];
  /** URLs with an unreadable player (type === 'unknown'). */
  unknown: string[];
  startedAt: string;
  finishedAt: string;
}
