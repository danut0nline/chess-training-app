import type { RepertoireColor, RepertoireNode, RepertoireStudy } from '../shared/repertoire.ts';
import type { OpeningPriority } from '../shared/repertoireTraining.ts';
import { digest } from './repertoirePgn.ts';

export interface TrainingDecision {
  key: string;
  signature: string;
  color: RepertoireColor;
  studyId: string;
  studyRevision: string;
  chapterId: string;
  path: string;
  node: RepertoireNode;
  choices: RepertoireNode[];
}

export interface TrainingProgress {
  decisionKey: string;
  revision: string;
  dueAt: number;
  repetitions: number;
  intervalDays: number;
  ease: number;
}

export interface QueuedDecision {
  decision: TrainingDecision;
  priority: OpeningPriority;
}

/** Rebuild the transient index on every source read; no line tree is persisted. */
export function trainingDecisions(studies: RepertoireStudy[]): TrainingDecision[] {
  const grouped = new Map<string, TrainingDecision>();
  for (const study of studies) {
    for (const chapter of study.chapters) {
      const visit = (node: RepertoireNode) => {
        const turn = node.fen.split(' ')[1];
        if (node.children.length && turn === (study.color === 'white' ? 'w' : 'b')) {
          const key = `${study.color}|${node.positionKey}`;
          let decision = grouped.get(key);
          if (!decision) {
            decision = {
              key,
              signature: '',
              color: study.color,
              studyId: study.id,
              studyRevision: study.revision,
              chapterId: chapter.id,
              path: node.path,
              node,
              choices: [],
            };
            grouped.set(key, decision);
          }
          for (const child of node.children) {
            if (!child.uci) continue;
            const existing = decision.choices.find(choice => choice.uci === child.uci);
            if (existing) {
              for (const comment of child.leadingComments)
                if (!existing.leadingComments.includes(comment)) existing.leadingComments.push(comment);
              for (const comment of child.comments)
                if (!existing.comments.includes(comment)) existing.comments.push(comment);
              for (const reply of child.children)
                if (!existing.children.some(prior => prior.uci === reply.uci)) existing.children.push(reply);
            } else {
              decision.choices.push({
                ...child,
                leadingComments: [...child.leadingComments],
                comments: [...child.comments],
                children: [...child.children],
              });
            }
          }
        }
        node.children.forEach(visit);
      };
      visit(chapter.root);
    }
  }
  return [...grouped.values()].map(decision => ({
    ...decision,
    signature: digest(
      decision.choices
        .map(choice => [choice.uci, choice.leadingComments, choice.comments])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    ),
  }));
}

export function trainingQueue(
  decisions: TrainingDecision[],
  progress: TrainingProgress[],
  mistakeKeys: ReadonlySet<string>,
  now: number,
  excluded: ReadonlySet<string> = new Set(),
  gameKeys: ReadonlySet<string> = new Set(),
): QueuedDecision[] {
  const records = new Map(progress.map(record => [record.decisionKey, record]));
  return decisions
    .filter(decision => !excluded.has(decision.key))
    .flatMap(decision => {
      const record = records.get(decision.key);
      const current = record?.revision === decision.signature ? record : undefined;
      const priority: OpeningPriority | undefined = mistakeKeys.has(decision.key)
        ? 'mistake'
        : current && current.dueAt <= now
          ? 'review'
          : gameKeys.has(decision.key)
            ? 'game'
            : !current
              ? 'new'
              : undefined;
      return priority ? [{ decision, priority }] : [];
    })
    .sort((a, b) => {
      const order = { mistake: 0, review: 1, game: 2, new: 3 };
      const byPriority = order[a.priority] - order[b.priority];
      if (byPriority || a.priority !== 'review') return byPriority;
      return records.get(a.decision.key)!.dueAt - records.get(b.decision.key)!.dueAt;
    });
}
