import { once } from 'node:events';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { text } from 'node:stream/consumers';

export const quizQuestions: readonly { question: string; choices: readonly string[]; answer: string }[] = [
  { question: 'What is 7 times 8?', choices: ['54', '56', '63', '64'], answer: '56' },
  { question: 'Which planet is closest to the Sun?', choices: ['Venus', 'Earth', 'Mercury', 'Mars'], answer: 'Mercury' },
  { question: 'What is the chemical symbol for gold?', choices: ['Au', 'Ag', 'Fe', 'Pb'], answer: 'Au' },
  { question: 'How many sides does a hexagon have?', choices: ['Five', 'Seven', 'Eight', 'Six'], answer: 'Six' },
  { question: 'What is the capital of Japan?', choices: ['Kyoto', 'Tokyo', 'Osaka', 'Nagoya'], answer: 'Tokyo' },
  { question: 'Which gas do plants take in to make sugar?', choices: ['Oxygen', 'Helium', 'Carbon dioxide', 'Neon'], answer: 'Carbon dioxide' },
  { question: 'Who wrote Hamlet?', choices: ['Shakespeare', 'Dickens', 'Tolstoy', 'Homer'], answer: 'Shakespeare' },
  { question: 'What is the largest ocean?', choices: ['Atlantic', 'Indian', 'Arctic', 'Pacific'], answer: 'Pacific' },
  { question: 'At sea level, at how many degrees Celsius does water boil?', choices: ['90', '100', '110', '120'], answer: '100' },
  { question: 'How many minutes are in three hours?', choices: ['120', '150', '180', '200'], answer: '180' },
];

/** How long the page takes to show something that a wait looks for. */
const revealMs = 40;

/** Rounds are answered in order, once each. A right answer reaches that round's checkpoint. */
export function createCheckpointRecord(answers: readonly string[]) {
  const reached: number[] = [];
  let round = 1;
  return {
    /** The open round; one more than the number of rounds when the quiz is finished. */
    get round() { return round; },
    get finished() { return round > answers.length; },
    get reached(): readonly number[] { return [...reached]; },
    /** The first answer to the open round stands. Any other answer is ignored. */
    answer(answered: number, choice: string) {
      if (answered !== round || round > answers.length) return 'ignored';
      const right = choice === answers[round - 1];
      if (right) reached.push(round);
      round += 1;
      return right ? 'reached' : 'missed';
    },
  };
}

function layout(title: string, content: string) {
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} | Quiz</title>
<style>
  body { max-width: 40rem; margin: 3rem auto; padding: 0 1rem; font: 1.1rem/1.5 system-ui, sans-serif; }
  label { display: block; margin-block: .6rem; }
  input { width: 1.2rem; height: 1.2rem; }
  input[name=player] { display: block; width: 20rem; height: 2.4rem; font: inherit; }
  button { font: inherit; padding: .5rem 1.2rem; }
</style>
<h1>${title}</h1>
${content}
</html>`;
}

const startPage = layout('Welcome', `<p>${quizQuestions.length} questions. Each question can be answered once.</p>
<p><a href="round/1">Start the quiz</a></p>`);

function roundPage(round: number) {
  const { question, choices } = quizQuestions[round - 1];
  return layout(`Round ${round} of ${quizQuestions.length}`, `<form method="post">
  <p>${question}</p>
  ${choices.map((choice) => `<label><input type="radio" name="choice" value="${choice}"> ${choice}</label>`).join('\n  ')}
  <div id="chosen" hidden><p>Answer noted.</p><button id="next">Next</button></div>
</form>
<script>
  document.querySelector('form').addEventListener('change', () => {
    setTimeout(() => { document.querySelector('#chosen').hidden = false; }, ${revealMs});
  });
</script>`);
}

const practicePage = layout('Practice', `<label>Player name <input name="player"></label>
<p id="ready" hidden>Ready to play</p>
<script>
  function getReady() {
    document.querySelector('#ready').hidden = true;
    setTimeout(() => { document.querySelector('#ready').hidden = false; }, ${revealMs});
  }
</script>`);

/** A local quiz of ten rounds. Each run has its own address and its own record, kept only on the server. */
export async function startQuizSite() {
  const records: ReturnType<typeof createCheckpointRecord>[] = [];

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const html = (page: string) => {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(page);
    };
    const path = request.url ?? '';
    if (path === '/practice') return html(practicePage);
    const [, run, page, roundText] = /^\/(\d+)\/(|result|round\/([1-9]\d*))$/.exec(path) ?? [];
    const record = records[Number(run) - 1];
    const round = Number(roundText);
    if (!record || round > quizQuestions.length) return void response.writeHead(404).end();
    if (page === '') return html(startPage);
    if (page === 'result') {
      return html(layout('Result', `<p>${record.finished ? 'The quiz is finished' : 'The quiz is not finished'}:
        ${record.reached.length} of ${quizQuestions.length} checkpoints reached.</p>`));
    }
    if (request.method !== 'POST') return html(roundPage(round));
    const choice = new URLSearchParams(await text(request)).get('choice');
    const { choices } = quizQuestions[round - 1];
    if (choice === null || !choices.includes(choice)) return void response.writeHead(400).end();
    record.answer(round, choice);
    response.writeHead(303, { Location: record.finished ? '../result' : String(record.round) }).end();
  }

  const server = createServer((request, response) => {
    handle(request, response).catch(() => response.destroy());
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP address for the quiz site');
  const origin = `http://127.0.0.1:${address.port}`;
  return {
    practiceUrl: `${origin}/practice`,
    newRun() {
      const record = createCheckpointRecord(quizQuestions.map(({ answer }) => answer));
      return { url: `${origin}/${records.push(record)}/`, record };
    },
    stop: () => new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    }),
  };
}
