import type { BallMessage } from "../../server/store.ts";
import { Account, useSession } from "./Account.tsx";
import { useLiveMatch, type Status } from "./useLiveMatch.ts";

const STATUS_TEXT: Record<Status, string> = {
  loading: "Connecting",
  live: "Live",
  reconnecting: "Reconnecting",
  error: "Offline",
};

/** "12.3" means the third ball of the thirteenth over. */
const ballNumber = (b: BallMessage) => `${b.over - 1}.${b.ball}`;

/** The short symbol in the circle: W, 4, 6, wd... */
function symbol(b: BallMessage) {
  if (b.wicket) return "W";
  if (b.extraType === "wide") return "wd";
  if (b.extraType === "noball") return "nb";
  if (b.extraType) return `${b.extras}${b.extraType === "bye" ? "b" : "lb"}`;
  return String(b.batterRuns);
}

function describe(b: BallMessage) {
  if (b.wicket) return `OUT! ${b.batter}, ${b.wicket}`;
  if (b.extraType === "wide") return "Wide";
  if (b.extraType === "noball") return "No-ball";
  if (b.extraType) return `${b.extras} ${b.extraType === "bye" ? "bye" : "leg bye"}`;
  if (b.batterRuns === 4) return "FOUR!";
  if (b.batterRuns === 6) return "SIX!";
  return b.batterRuns === 0 ? "No run" : `${b.batterRuns} run${b.batterRuns > 1 ? "s" : ""}`;
}

const tone = (b: BallMessage) =>
  b.wicket ? "wicket" : b.batterRuns === 6 ? "six" : b.batterRuns === 4 ? "four" : "plain";

const Chip = ({ ball }: { ball: BallMessage }) => (
  <span className={`chip ${tone(ball)}`} aria-hidden="true">{symbol(ball)}</span>
);

function Scoreboard({ latest, thisOver }: { latest: BallMessage; thisOver: BallMessage[] }) {
  const { score } = latest;
  return (
    <section className="board" aria-label="Scoreboard">
      <h2>{score.batting}</h2>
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

export function App() {
  const { balls, status, retry } = useLiveMatch("demo");
  const account = useSession();
  const latest = balls[0];
  const thisOver = latest
    ? balls.filter((b) => b.game === latest.game && b.innings === latest.innings && b.over === latest.over).reverse()
    : [];
  const bigMoment = balls.find((b) => tone(b) !== "plain");

  return (
    <>
      <header>
        <h1>Krikbuzz Live</h1>
        <span className={`status ${status}`} role="status">{STATUS_TEXT[status]}</span>
        <Account {...account} />
      </header>
      <main>
        {status === "error" && (
          <section className="notice" role="alert">
            <p>We can't load the match right now. Check your connection.</p>
            <button onClick={retry}>Try again</button>
          </section>
        )}
        {status !== "error" && !latest && <p className="notice">Loading the match…</p>}
        {latest && (
          <>
            <Scoreboard latest={latest} thisOver={thisOver} />
            {/* Screen readers hear only wickets, fours and sixes, not every single ball. */}
            <p className="sr-only" aria-live="polite">{bigMoment && describe(bigMoment)}</p>
            <section aria-label="Ball by ball">
              <h2>Ball by ball</h2>
              <ol className="feed">
                {balls.map((b) => (
                  <li key={b.seq}>
                    <Chip ball={b} />
                    <div>
                      <strong>{describe(b)}</strong>
                      <span>{b.commentary}</span>
                    </div>
                    <span className="when">{ballNumber(b)}</span>
                  </li>
                ))}
              </ol>
            </section>
          </>
        )}
      </main>
    </>
  );
}
