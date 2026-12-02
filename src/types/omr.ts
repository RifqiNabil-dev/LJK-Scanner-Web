export type ExamId = string | number;

export type AnswerOption = "A" | "B" | "C" | "D" | "E";

export type AnswerKey = Record<string, string>;

export type QuestionStatus = "correct" | "wrong" | "ambiguous" | "blank";

export interface Workspace {
  code: string;
  name: string;
}

export interface Exam {
  id: ExamId;
  title: string;
  class_name: string;
  created_at: string;
  answer_key?: AnswerKey;
}

export interface CreateExamPayload {
  title: string;
  class_name: string;
  answer_key: AnswerKey;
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
  result_id: string | number;
  student_identifier: string;
  score: number;
  correct_count: number;
  wrong_count: number;
  ambiguous_count: number;
  details: QuestionDetail[] | Record<string, QuestionDetail>;
  preview_image_base64: string;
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
