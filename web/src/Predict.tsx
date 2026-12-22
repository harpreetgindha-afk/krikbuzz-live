// Predict the runs in an over before it starts. Also: my results and the leaderboard.
import { useEffect, useState } from "react";
import type { BallMessage } from "../../server/store.ts";
import { LoginPrompt, type Account } from "./Account.tsx";
import type { LeaderboardRow } from "./useLiveMatch.ts";

const BUCKETS = ["0-5", "6-10", "11+"];
const LAST_OVER = 20;
const ALL_OUT = 10;

interface Prediction {
  game: number;
  innings: number;
  over: number;
  bucket: string;
  points: number | null; // null until the over has been bowled
}
const same = (a: Prediction, innings: number, over: number, game: number) =>
  a.game === game && a.innings === innings && a.over === over;

/** The next two overs that have not started, worked out from the latest ball. */
function openOvers(latest: BallMessage) {
  // A finished game: the next ball starts a new one.
  if (latest.score.result) return { game: latest.game + 1, overs: [{ innings: 1, over: 1 }, { innings: 1, over: 2 }] };
  // All out in the first innings: the second innings is next.
  if (latest.innings === 1 && latest.score.wickets === ALL_OUT) return { game: latest.game, overs: [{ innings: 2, over: 1 }, { innings: 2, over: 2 }] };
  const overs = [];
  for (const over of [latest.over + 1, latest.over + 2]) {
    if (over <= LAST_OVER) overs.push({ innings: latest.innings, over });
    else if (latest.innings === 1) overs.push({ innings: 2, over: over - LAST_OVER });
  }
  return { game: latest.game, overs };
}

export function Predict({ matchId, latest, leaderboard, refreshLeaderboard, account }: {
  matchId: string; latest: BallMessage; leaderboard: LeaderboardRow[] | null; refreshLeaderboard: () => void; account: Account;
}) {
  const { session } = account;
  const [mine, setMine] = useState<Prediction[]>([]);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const { game, overs } = openOvers(latest);

  // My predictions: loaded at login, and again whenever the leaderboard changes (an over was just scored).
  useEffect(() => {
    if (!session) return setMine([]);
    let cancelled = false;
    account.call(`/matches/${matchId}/predictions`).then((body) => !cancelled && setMine(body.predictions)).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [matchId, session?.token, leaderboard]);

  async function predict(innings: number, over: number, bucket: string) {
    setSaving(true);
    setError("");
    try {
      const { prediction } = await account.call(`/matches/${matchId}/predictions`, { innings, over, bucket });
      setMine((old) => [prediction, ...old]);
      refreshLeaderboard(); // a new fan appears on the leaderboard at once, with 0 points
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  const me = leaderboard?.find((row) => row.userId === session?.user.id);
  const top = leaderboard?.slice(0, 10) ?? [];

  return (
    <>
      <h2>Predict the next overs</h2>
      <p className="hint">Guess the runs in an over before it starts: 10 points for the right range, 3 if you are one range away.</p>
      {!session && <LoginPrompt account={account} to="to predict" />}
      {session && overs.length === 0 && <p className="notice">This is the last over of the game. Predictions open again when the next game starts.</p>}
      {session && overs.map(({ innings, over }) => {
        const picked = mine.find((p) => same(p, innings, over, game));
        // "aria-disabled", not "disabled": a disabled button drops the keyboard focus, and the fan is lost on the page.
        const closed = saving || Boolean(picked);
        return (
          <fieldset key={`${innings}-${over}`} className="card">
            <legend>Innings {innings}, over {over}</legend>
            <div className="choices">
              {BUCKETS.map((bucket) => (
                <button key={bucket} className={picked?.bucket === bucket ? "picked" : "choice"} aria-pressed={picked?.bucket === bucket}
                  aria-disabled={closed} onClick={() => !closed && predict(innings, over, bucket)}>
                  {bucket} <small>runs</small>
                </button>
              ))}
            </div>
            <p className="hint" role="status">{picked ? `Saved: ${picked.bucket} runs. Good luck!` : `Closes when over ${over} starts.`}</p>
          </fieldset>
        );
      })}
      {error && <p className="error" role="alert">{error}</p>}

      {session && mine.length > 0 && (
        <>
          <h2>My predictions</h2>
          <ul className="list">
            {mine.slice(0, 6).map((p) => (
              <li key={`${p.game}-${p.innings}-${p.over}`}>
                <span>Innings {p.innings}, over {p.over}: <strong>{p.bucket}</strong></span>
                <span className={p.points ? "points won" : "points"}>{p.points === null ? "waiting" : `${p.points} points`}</span>
              </li>
            ))}
          </ul>
        </>
      )}

      <h2>Leaderboard</h2>
      {leaderboard === null && <p className="notice">Loading the leaderboard…</p>}
      {leaderboard?.length === 0 && <p className="notice">No predictions yet. Be the first!</p>}
      {top.length > 0 && (
        <ol className="list">
          {top.map((row) => (
            <li key={row.userId} className={row.userId === me?.userId ? "me" : undefined}>
              <span><b>{row.rank}.</b> {row.name}</span>
              <span className="points">{row.points} points</span>
            </li>
          ))}
          {me && me.rank > top.length && (
            <li className="me"><span><b>{me.rank}.</b> {me.name} (you)</span><span className="points">{me.points} points</span></li>
          )}
        </ol>
      )}
    </>
  );
}
