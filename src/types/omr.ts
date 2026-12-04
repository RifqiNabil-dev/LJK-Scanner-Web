export type ExamId = string | number;

export type ExamType = "omr" | "ai_vision";

export type AnswerOption = "A" | "B" | "C" | "D" | "E";

export type AnswerKey = Record<string, string>;

export type QuestionStatus = "correct" | "wrong" | "ambiguous" | "blank";

export type QuestionKind =
  | "pg"
  | "pg_kompleks"
  | "isian"
  | "menjodohkan"
  | "uraian";

export type AiGradedStatus =
  | "CORRECT"
  | "PARTIAL"
  | "WRONG"
  | "BLANK"
  | "AMBIGUOUS";

export type ScannerEngine = "gemini_web" | "ai_studio";

export interface ScannerStatus {
  status: string;
  active_engine: ScannerEngine;
  is_fallback: boolean;
  message: string;
}

export interface Workspace {
  code: string;
  name: string;
}

export interface RubricItem {
  number: string;
  section: QuestionKind;
  expected_answer: string;
  max_points: number;
}

export interface ExtractedKeyResponse {
  detected_subject: string;
  items: RubricItem[];
  engine_used?: ScannerEngine;
  is_fallback?: boolean;
}

export interface Exam {
  id: ExamId;
  title: string;
  class_name: string;
  exam_type?: ExamType;
  created_at: string;
  answer_key?: AnswerKey;
}

export interface CreateExamPayload {
  title: string;
  class_name: string;
  exam_type?: ExamType;
  answer_key?: AnswerKey;
  rubric?: RubricItem[];
}

export interface QuestionDetail {
  question_number: number;
  detected_answer: string | null;
  correct_answer: string;
  is_correct: boolean;
  is_ambiguous?: boolean;
  status?: QuestionStatus;
}

export interface ScanResult {
  draft_id?: string;
  result_id: string | number;
  student_identifier: string;
  score: number;
  correct_count: number;
  wrong_count: number;
  ambiguous_count: number;
  details: QuestionDetail[] | Record<string, QuestionDetail>;
  preview_image_base64: string;
}

export interface AiGradedItem {
  number: string;
  section: QuestionKind;
  expected_answer: string;
  student_answer: string;
  points_awarded: number;
  max_points: number;
  status: AiGradedStatus;
  reason: string;
}

export interface AiScanDraft {
  draft_id?: string;
  exam_id: ExamId;
  detected_student_name: string;
  detected_student_number: string;
  student_identifier: string;
  score: number;
  total_points: number;
  max_total_points: number;
  correct_count: number;
  wrong_count: number;
  ambiguous_count: number;
  items: AiGradedItem[];
  preview_image_base64: string;
  engine_used?: ScannerEngine;
  is_fallback?: boolean;
}

export interface ConfirmAiResultPayload {
  student_identifier: string;
  items: AiGradedItem[];
  draft_id?: string;
}

export interface ConfirmedAiResult {
  result_id: string | number;
  student_identifier: string;
  score: number;
  total_points: number;
  max_total_points: number;
  correct_count: number;
  wrong_count: number;
  ambiguous_count: number;
}

export interface ExamResultSummary {
  id: string | number;
  student_identifier: string;
  score: number;
  correct_count: number;
  wrong_count: number;
  ambiguous_count: number;
  created_at: string;
}

export type LiveSyncEvent =
  | { type: "connected" }
  | {
      type: "snapshot" | "scan_updated";
      draft_id: string;
      kind: "ai_draft";
      payload: AiScanDraft;
    }
  | {
      type: "snapshot" | "scan_updated";
      draft_id: string;
      kind: "omr_result";
      payload: ScanResult;
    }
  | {
      type: "draft_cleared";
      draft_id: string;
      reason: "saved" | "discarded";
      student_identifier?: string;
    };
