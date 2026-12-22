// The scoreboard at the top of the page, and the ball-by-ball feed.
import type { BallMessage } from "../../server/store.ts";
import type { Summary } from "../../server/summary.ts";

/** The short symbol in the circle: W, 4, 6, wd... */
function symbol(b: BallMessage) {
  if (b.wicket) return "W";
  if (b.extraType === "wide") return "wd";
  if (b.extraType === "noball") return "nb";
  if (b.extraType) return `${b.extras}${b.extraType === "bye" ? "b" : "lb"}`;
  return String(b.batterRuns);
}

export function describe(b: BallMessage) {
  if (b.wicket) return `OUT! ${b.batter}, ${b.wicket}`;
  if (b.extraType === "wide") return "Wide";
  if (b.extraType === "noball") return "No-ball";
  if (b.extraType) return `${b.extras} ${b.extraType === "bye" ? "bye" : "leg bye"}`;
  if (b.batterRuns === 4) return "FOUR!";
  if (b.batterRuns === 6) return "SIX!";
  return b.batterRuns === 0 ? "No run" : `${b.batterRuns} run${b.batterRuns > 1 ? "s" : ""}`;
}

export const tone = (b: BallMessage) =>
  b.wicket ? "wicket" : b.batterRuns === 6 ? "six" : b.batterRuns === 4 ? "four" : "plain";

const Chip = ({ ball }: { ball: BallMessage }) => (
  <span className={`chip ${tone(ball)}`} aria-hidden="true">{symbol(ball)}</span>
);

export function Scoreboard({ balls }: { balls: BallMessage[] }) {
  const latest = balls[0];
  const { score } = latest;
  const thisOver = balls.filter((b) => b.game === latest.game && b.innings === latest.innings && b.over === latest.over).reverse();
  return (
    <section className="board" aria-label="Scoreboard">
      <h2>{score.batting} <span>· innings {latest.innings}</span></h2>
      <p className="score">{score.runs}/{score.wickets}</p>
      <dl>
        <div><dt>Overs</dt><dd>{score.overs}</dd></div>
        <div><dt>Run rate</dt><dd>{score.runRate.toFixed(2)}</dd></div>
        {score.target && <div><dt>Target</dt><dd>{score.target}</dd></div>}
      </dl>
      <div className="over">
        <span>Over {latest.over}</span>
        {thisOver.map((b) => <Chip key={b.seq} ball={b} />)}
      </div>
      {score.result && <p className="result">{score.result}</p>}
    </section>
  );
}

export function SummaryCard({ summary }: { summary: Summary }) {
  return (
    <section className="card" aria-label="Innings summary">
      <h2>{summary.headline}</h2>
      <ul>{summary.highlights.map((line) => <li key={line}>{line}</li>)}</ul>
    </section>
  );
}

export function Live({ balls, summary }: { balls: BallMessage[]; summary: Summary | null }) {
  return (
    <>
      {summary && summary.game === balls[0].game && <SummaryCard summary={summary} />}
      <h2>Ball by ball</h2>
      <ol className="feed">
        {balls.map((b) => (
          <li key={b.seq}>
            <Chip ball={b} />
            <div>
              <strong>{describe(b)}</strong>
              <span>{b.commentary}</span>
            </div>
            <span className="when">{b.over - 1}.{b.ball}</span>
          </li>
        ))}
      </ol>
    </>
  );
}
