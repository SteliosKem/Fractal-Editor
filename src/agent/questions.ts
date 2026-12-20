/**
 * Claude's multiple-choice questions (the AskUserQuestion tool). Claude Code
 * asks to use the tool like any other (`can_use_tool`); the answer is an
 * "allow" whose input carries `answers`: each question's text → the chosen
 * label (several, comma-separated, for a multiple-choice question), or the
 * user's own words.
 */

export interface QuestionOption {
  label: string;
  description: string;
}

export interface Question {
  question: string;
  /** A short tag (e.g. "Library"). */
  header: string;
  options: QuestionOption[];
  multiSelect: boolean;
}

/** What the user picked for one question. */
export interface Choice {
  /** Labels of the chosen options. */
  chosen: string[];
  /** Their own answer ("Other"), if they typed one. */
  other: string;
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** The tool input's questions (anything malformed left out). */
export function questionsOf(input: Record<string, unknown>): Question[] {
  if (!Array.isArray(input.questions)) return [];
  return input.questions
    .filter((q): q is Record<string, unknown> => !!q && typeof q === "object" && typeof q.question === "string")
    .map((q) => ({
      question: str(q.question),
      header: str(q.header),
      options: (Array.isArray(q.options) ? q.options : [])
        .filter((o): o is Record<string, unknown> => !!o && typeof o === "object" && typeof o.label === "string")
        .map((o) => ({ label: str(o.label), description: str(o.description) })),
      multiSelect: q.multiSelect === true,
    }));
}

/** The answer to one question, or null while it has none. */
export function answerFor(question: Question, choice: Choice | undefined): string | null {
  const other = choice?.other.trim() ?? "";
  // In the options' order, whatever order they were clicked in.
  const chosen = question.options.map((o) => o.label).filter((label) => choice?.chosen.includes(label));
  if (question.multiSelect) {
    const all = other ? [...chosen, other] : chosen;
    return all.length ? all.join(", ") : null;
  }
  return other || chosen[0] || null;
}

/** Every question's answer (question text → answer), or null while one has none. */
export function answersFor(questions: Question[], choices: Choice[]): Record<string, string> | null {
  const answers: Record<string, string> = {};
  for (const [i, question] of questions.entries()) {
    const answer = answerFor(question, choices[i]);
    if (answer === null) return null;
    answers[question.question] = answer;
  }
  return answers;
}

/** Pick (or, for multiple choice, toggle) an option; a single choice drops the typed answer. */
export function choose(question: Question, choice: Choice, label: string): Choice {
  if (question.multiSelect) {
    const chosen = choice.chosen.includes(label) ? choice.chosen.filter((l) => l !== label) : [...choice.chosen, label];
    return { ...choice, chosen };
  }
  return { chosen: [label], other: "" };
}

/** Type an answer of one's own; for a single choice it replaces the option picked. */
export function typeOther(question: Question, choice: Choice, text: string): Choice {
  return question.multiSelect ? { ...choice, other: text } : { chosen: text.trim() ? [] : choice.chosen, other: text };
}

/** The answers given, from the tool input once answered (question text → answer). */
export function givenAnswers(input: Record<string, unknown>): Record<string, string> {
  const answers = input.answers;
  if (!answers || typeof answers !== "object" || Array.isArray(answers)) return {};
  return Object.fromEntries(Object.entries(answers).filter(([, v]) => typeof v === "string")) as Record<string, string>;
}
