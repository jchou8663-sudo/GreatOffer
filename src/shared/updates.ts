import { ANSWER_LIMIT, TRANSCRIPT_LIMIT, type Snapshot, type StateUpdate } from './types';

// 每次最多追加一个转写片段或更新末条回答。窗口初次订阅、切换会话时单独获取全量快照。
export function createPublisher(send: (update: StateUpdate) => void) {
  let previous: Snapshot | undefined;
  let transcriptId: string | undefined;
  let favorites: string[] | undefined;
  let answerVersion = '';
  return (next: Snapshot) => {
    const { session, settings, profiles, history, queue, ...fields } = next;
    const transcript = session?.transcripts.at(-1);
    const answer = session?.answers.at(-1);
    const version = answer ? [answer.id, answer.text.length, answer.status].join('/') : '';
    if (!previous || session !== previous.session) {
      send(next);
    } else {
      send({
        changes: {
          ...fields,
          ...(settings === previous.settings ? {} : { settings }),
          ...(profiles === previous.profiles ? {} : { profiles }),
          ...(history === previous.history ? {} : { history }),
          ...(queue === previous.queue ? {} : { queue }),
        },
        session: session ? {
          id: session.id, title: session.title, endedAt: session.endedAt,
          ...(favorites === session.favoriteIds ? {} : { favoriteIds: session.favoriteIds ?? [] }),
          transcript: transcriptId !== transcript?.id ? transcript : undefined,
          answer: answerVersion !== version ? answer : undefined,
        } : undefined,
      });
    }
    transcriptId = transcript?.id;
    favorites = session?.favoriteIds;
    answerVersion = version;
    previous = next;
  };
}

export function applyUpdate(state: Snapshot, update: StateUpdate): Snapshot {
  if (!('changes' in update)) return update.revision < state.revision ? state : update;
  if ((update.changes.revision ?? 0) <= state.revision) return state;
  const patch = update.session;
  const next = { ...state, ...update.changes };
  if (!patch || !state.session || patch.id !== state.session.id) return next;
  const { transcript, answer } = patch;
  const { answers, transcripts } = state.session;
  next.session = {
    ...state.session, title: patch.title, endedAt: patch.endedAt,
    ...(patch.favoriteIds ? { favoriteIds: patch.favoriteIds } : {}),
    transcripts: transcript ? [...transcripts, transcript].slice(-TRANSCRIPT_LIMIT) : transcripts,
    answers: !answer ? answers : answer.id === answers.at(-1)?.id
      ? [...answers.slice(0, -1), answer] : [...answers, answer].slice(-ANSWER_LIMIT),
  };
  return next;
}
