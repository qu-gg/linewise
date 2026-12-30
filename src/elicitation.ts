import type {
  CreateElicitationRequest,
  CreateElicitationResponse,
  ElicitationContentValue,
} from '@agentclientprotocol/sdk';
import type { QuestionRequest } from './question-policy.js';
import type { RequestQuestions } from './questions.js';

export interface ElicitationPlan {
  question: QuestionRequest;
  property: string;
  kind: 'string' | 'boolean' | 'number' | 'integer';
  choices?: Map<string, string>;
  minimum?: number;
  maximum?: number;
}
interface Choice {
  label: string;
  value: string;
}
interface AnswerValue {
  selected?: unknown;
  freeText?: unknown;
}

function clean(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function object(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function rawChoices(raw: Record<string, unknown>): unknown[] | undefined {
  if (Array.isArray(raw.enum)) return raw.enum;
  if (Array.isArray(raw.oneOf)) return raw.oneOf;
  if (Array.isArray(raw.anyOf)) return raw.anyOf;
  return undefined;
}

function titledChoice(value: unknown, title: unknown): Choice | undefined {
  if (typeof value !== 'string' || !value) return undefined;
  const label = clean(title ?? value, 100);
  return label && label !== 'Other...' ? { label, value } : undefined;
}

function choiceEntry(item: unknown): Choice | undefined {
  if (typeof item === 'string') return titledChoice(item, item);
  const entry = object(item);
  return entry ? titledChoice(entry.const ?? entry.value, entry.title ?? entry.label) : undefined;
}

function choices(raw: Record<string, unknown>): Choice[] | undefined {
  const list = rawChoices(raw);
  if (!list || !list.length || list.length > 8) return undefined;
  const labels = new Set<string>();
  const entries: Choice[] = [];
  for (const item of list) {
    const entry = choiceEntry(item);
    if (!entry || labels.has(entry.label)) return undefined;
    labels.add(entry.label);
    entries.push(entry);
  }
  return entries;
}

function baseQuestion(definition: Record<string, unknown>, message: string): QuestionRequest {
  return {
    questions: [
      {
        header: clean(definition.title, 50) || 'Confirmation',
        question: clean(message, 200) || 'Respond to OMP.',
        multiSelect: false,
        allowFreeformInput: false,
        options: null,
      },
    ],
  };
}

function planString(
  property: string,
  definition: Record<string, unknown>,
  message: string,
): ElicitationPlan | undefined {
  const question = baseQuestion(definition, message);
  const item = question.questions[0]!;
  const hasChoices =
    definition.enum !== undefined ||
    definition.oneOf !== undefined ||
    definition.anyOf !== undefined;
  if (!hasChoices) {
    item.allowFreeformInput = true;
    return { question, property, kind: 'string' };
  }
  const entries = choices(definition);
  if (!entries) return undefined;
  item.options = entries.map((entry) => ({ label: entry.label }));
  return {
    question,
    property,
    kind: 'string',
    choices: new Map(entries.map((entry) => [entry.label, entry.value])),
  };
}

function planBoolean(
  property: string,
  definition: Record<string, unknown>,
  message: string,
): ElicitationPlan {
  const question = baseQuestion(definition, message);
  question.questions[0]!.options = [{ label: 'Yes' }, { label: 'No' }];
  return {
    question,
    property,
    kind: 'boolean',
    choices: new Map([
      ['Yes', 'true'],
      ['No', 'false'],
    ]),
  };
}

function bound(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function planNumber(
  property: string,
  definition: Record<string, unknown>,
  message: string,
  kind: 'number' | 'integer',
): ElicitationPlan {
  const question = baseQuestion(definition, message);
  question.questions[0]!.allowFreeformInput = true;
  const minimum = bound(definition.minimum);
  const maximum = bound(definition.maximum);
  return {
    question,
    property,
    kind,
    ...(minimum === undefined ? {} : { minimum }),
    ...(maximum === undefined ? {} : { maximum }),
  };
}

function singleProperty(
  request: CreateElicitationRequest,
): { property: string; definition: Record<string, unknown> } | undefined {
  if (request.mode !== 'form' || !('requestedSchema' in request)) return undefined;
  const schema = object(request.requestedSchema);
  if (!schema) return undefined;
  const properties = object(schema.properties);
  if (!properties) return undefined;
  const entries = Object.entries(properties);
  if (entries.length !== 1) return undefined;
  const [property, raw] = entries[0]!;
  const definition = object(raw);
  if (!definition) return undefined;
  return { property, definition };
}

export function planElicitation(request: CreateElicitationRequest): ElicitationPlan | undefined {
  const single = singleProperty(request);
  if (!single) return undefined;
  const { property, definition } = single;
  if (definition.type === 'string') return planString(property, definition, request.message);
  if (definition.type === 'boolean') return planBoolean(property, definition, request.message);
  if (definition.type === 'number' || definition.type === 'integer')
    return planNumber(property, definition, request.message, definition.type);
  return undefined;
}

function answerValue(plan: ElicitationPlan, answer: string): AnswerValue | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(answer);
  } catch {
    return undefined;
  }
  const result = object(parsed);
  if (!result || result.status !== 'answered') return undefined;
  const answers = object(result.answers);
  if (!answers) return undefined;
  return object(answers[plan.question.questions[0]!.header]) as AnswerValue | undefined;
}

function selected(value: AnswerValue | undefined): string | undefined {
  if (!value || !Array.isArray(value.selected)) return undefined;
  return typeof value.selected[0] === 'string' ? value.selected[0] : undefined;
}

function numeric(plan: ElicitationPlan, value: AnswerValue): number | undefined {
  const raw = typeof value.freeText === 'string' ? value.freeText.trim() : selected(value);
  if (!raw) return undefined;
  const number = Number(raw);
  if (!Number.isFinite(number)) return undefined;
  if (plan.kind === 'integer' && !Number.isInteger(number)) return undefined;
  if (plan.minimum !== undefined && number < plan.minimum) return undefined;
  if (plan.maximum !== undefined && number > plan.maximum) return undefined;
  return number;
}

function booleanAnswer(plan: ElicitationPlan, value: AnswerValue): boolean | undefined {
  const key = selected(value);
  const result = key ? plan.choices?.get(key) : undefined;
  return result === 'true' ? true : result === 'false' ? false : undefined;
}

function stringAnswer(plan: ElicitationPlan, value: AnswerValue): string | undefined {
  if (plan.choices) {
    const key = selected(value);
    return key ? plan.choices.get(key) : undefined;
  }
  if (typeof value.freeText === 'string' && value.freeText.trim()) return value.freeText.trim();
  return selected(value);
}

function coerce(plan: ElicitationPlan, value: AnswerValue): ElicitationContentValue | undefined {
  if (plan.kind === 'boolean') return booleanAnswer(plan, value);
  if (plan.kind !== 'string') return numeric(plan, value);
  return stringAnswer(plan, value);
}

export function answerElicitation(
  plan: ElicitationPlan,
  answer: string,
): CreateElicitationResponse {
  const value = answerValue(plan, answer);
  const content = value ? coerce(plan, value) : undefined;
  return content === undefined
    ? { action: 'cancel' }
    : { action: 'accept', content: { [plan.property]: content } };
}

export async function elicitFromHost<Scope extends { sessionId: string; signal: AbortSignal }>(
  current: (sessionId: string) => Scope,
  questions: RequestQuestions,
  request: CreateElicitationRequest,
): Promise<CreateElicitationResponse> {
  const sessionId =
    'sessionId' in request && typeof request.sessionId === 'string' ? request.sessionId : '';
  const scope = current(sessionId);
  const plan = planElicitation(request);
  if (!plan) return { action: 'cancel' };
  const toolCallId =
    'toolCallId' in request && typeof request.toolCallId === 'string'
      ? request.toolCallId
      : undefined;
  const answer = await questions(
    plan.question,
    scope.signal,
    () => current(scope.sessionId) === scope,
    toolCallId,
  );
  return answerElicitation(plan, answer);
}
