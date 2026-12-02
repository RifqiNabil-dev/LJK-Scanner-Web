import type { QuestionKind } from "@/types/omr";

export const QUESTION_SECTIONS: ReadonlyArray<{
  id: QuestionKind;
  label: string;
  shortLabel: string;
  defaultPoints: number;
}> = [
  {
    id: "pg",
    label: "A. Pilihan Ganda",
    shortLabel: "Pilihan Ganda",
    defaultPoints: 1,
  },
  {
    id: "pg_kompleks",
    label: "B. Pilihan Ganda Kompleks",
    shortLabel: "Pilihan Ganda Kompleks",
    defaultPoints: 2,
  },
  {
    id: "isian",
    label: "C. Jawaban Singkat",
    shortLabel: "Jawaban Singkat",
    defaultPoints: 2,
  },
  {
    id: "menjodohkan",
    label: "D. Menjodohkan",
    shortLabel: "Menjodohkan",
    defaultPoints: 4,
  },
  {
    id: "uraian",
    label: "E. Uraian",
    shortLabel: "Uraian",
    defaultPoints: 5,
  },
];

export const SECTION_LABEL_MAP: Record<QuestionKind, string> = {
  pg: "Pilihan Ganda",
  pg_kompleks: "Pilihan Ganda Kompleks",
  isian: "Jawaban Singkat",
  menjodohkan: "Menjodohkan",
  uraian: "Uraian",
};

export function createDefaultSectionWeights(): Record<QuestionKind, number> {
  return {
    pg: 1,
    pg_kompleks: 2,
    isian: 2,
    menjodohkan: 4,
    uraian: 5,
  };
}
